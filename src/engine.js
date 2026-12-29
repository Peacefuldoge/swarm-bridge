import { EventEmitter } from 'node:events';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { checkPlan, childResults, combine, replySchema } from './plan.js';
import { gitBase, checkout, verifyWorktree } from './workspace.js';
import { scrub } from './process.js';
import { runCodex } from './codex.js';
import { memberLabel } from './members.js';
import { runAcp } from './acp.js';

const id = () => randomBytes(6).toString('hex');
export const terminal = (s) => ['succeeded', 'failed', 'cancelled', 'blocked'].includes(s);
const attention = (s) => ['approval', 'review'].includes(s);
const maxOutput = 64000;
const important = new Set(['start', 'approval', 'handoff', 'done', 'failed', 'stop', 'resume']);

async function simulate(ctx) {
  ctx.event('progress', '本机演示，不调用模型');
  await delay(900, undefined, { signal: ctx.signal });
  ctx.event('tool', '检查输入样例');
  await delay(ctx.provider.id === 'codex' ? 2100 : 3300, undefined, { signal: ctx.signal });
  ctx.write('离线模拟 · ' + (ctx.demoText || '已完成演示步骤，无文件改动。'));
  if (ctx.swarm) {
    while (await ctx.review()) ctx.write('\n模拟协调器已收到追问。');
  }
}

export async function dispatch(ctx) {
  if (ctx.provider.kind === 'demo') return simulate(ctx);
  if (ctx.provider.kind === 'codex') return runCodex(ctx);
  return runAcp(ctx);
}

export class Engine extends EventEmitter {
  constructor(config, run = dispatch) {
    super();
    this.config = config;
    this.run = run;
    this.tasks = new Map();
    this.active = new Map();
    this.version = 0;
    this.stopping = false;
    this.setMaxListeners(64);
  }

  get(id) {
    const t = this.tasks.get(id);
    if (!t) throw new Error('任务不存在');
    return t;
  }
  children(t) {
    return t.children.map((id) => this.get(id));
  }
  tree(t) {
    return [t, ...this.children(t).flatMap((c) => this.tree(c))];
  }
  changed() {
    this.version++;
    this.emit('change');
  }
  record(t, kind, text) {
    t.events.push({ at: Date.now(), seq: this.version + 1, kind, text: scrub(text, 450) });
    if (t.events.length > 180) {
      const i = t.events.findIndex((e) => !important.has(e.kind));
      t.events.splice(i < 0 ? 0 : i, 1);
    }
    this.changed();
  }

  async start(input, samples = {}) {
    const plan = checkPlan(input, this.config.providers);
    const { project, demo } = this.config;
    const base = demo ? null : await gitBase(project);
    if (this.stopping) throw new Error('服务正在关闭');
    const batch = [];
    const build = (p, parentId = null, parallel = false) => {
      let workspace = p.workspace || 'auto';
      if (workspace === 'auto')
        workspace = parallel && base && p.provider && p.provider !== 'codex' ? 'worktree' : 'project';
      if (workspace === 'worktree' && !base && !demo)
        throw new Error('需要从已有提交的 Git 仓库根目录创建独立工作树');
      const t = {
        id: id(),
        parentId,
        title: p.title,
        provider: p.provider || null,
        prompt: p.prompt || '',
        model: p.model,
        effort: p.effort,
        swarm: !!p.swarm,
        workspace,
        permission: p.permission || 'default',
        createdAt: Date.now(),
        events: [],
        approvals: [],
        children: [],
        status: p.children?.length ? 'waiting' : 'queued',
        output: '',
        attempt: 0,
        base,
        demoText: demo ? samples[p.title] : undefined,
      };
      batch.push(t);
      t.children = (p.children || []).map(
        (child) => build(child, t.id, parallel || p.children.length > 1).id
      );
      return t;
    };
    const root = build(plan);
    if (this.tasks.size + batch.length > 256)
      throw new Error('本次会话最多 256 个任务节点，请先结束现有任务并重新启动服务');
    for (const t of batch) this.tasks.set(t.id, t);
    for (const t of batch)
      if (t.children.length) {
        t.startedAt = t.createdAt;
        this.record(t, 'start', '已派发 ' + t.children.length + ' 个子任务');
      }
    this.changed();
    this.pump();
    return root.id;
  }

  // Parents own no execution slots while waiting. A depth-four plan works even with limit=1.
  pump() {
    for (const t of [...this.tasks.values()].reverse()) {
      if (t.status !== 'waiting') continue;
      const kids = this.children(t);
      if (!kids.every((c) => terminal(c.status))) continue;
      if (t.cancelRequested) this.end(t, 'cancelled', '已停止整个分支');
      else if (kids.some((c) => c.status !== 'succeeded'))
        this.end(t, 'blocked', '存在失败或取消的子任务，已暂停汇总');
      else if (!t.provider) {
        for (const c of kids) this.record(c, 'handoff', '结果已汇入父任务');
        const reports = childResults(kids, (c) => this.children(c));
        t.output = JSON.stringify(reports);
        t.truncated = reports.some((c) => c.truncated);
        this.end(t, 'succeeded', '子任务已全部完成');
      } else {
        t.status = 'queued';
        this.record(t, 'progress', '全部子项就绪，等待汇总');
      }
    }
    if (this.stopping) return;
    for (const t of this.tasks.values()) {
      if (this.active.size >= this.config.limit) break;
      if (t.status !== 'queued' || !this.canRun(t)) continue;
      const ctrl = new AbortController();
      const slot = { ctrl, pending: new Map(), task: t };
      this.active.set(t.id, slot);
      t.status = 'running';
      t.startedAt ??= Date.now();
      t.attempt++;
      this.record(t, t.attempt > 1 ? 'resume' : 'start', t.children.length ? '开始汇总' : '开始执行');
      slot.finished = this.execute(t, slot);
    }
  }
  canRun(t) {
    if (this.config.demo || t.workspace !== 'project') return true;
    // Only Codex read-only sessions may share a checkout. Generic ACP tools can write.
    for (const { task } of this.active.values()) {
      if (task.workspace === 'project' && !(t.provider === 'codex' && task.provider === 'codex'))
        return false;
    }
    return true;
  }
  end(t, status, note) {
    t.endedAt = Date.now();
    t.status = status;
    t.approvals = [];
    if (status === 'failed' || status === 'blocked') t.error = scrub(note);
    this.record(t, status === 'succeeded' ? 'done' : status === 'cancelled' ? 'stop' : 'failed', note);
  }
  async execute(t, slot) {
    const { signal } = slot.ctrl;
    const timeout = setTimeout(() => slot.ctrl.abort(new Error('任务超时')), this.config.timeoutMs);
    const alive = () => this.active.get(t.id) === slot && !signal.aborted;
    const openMembers = new Map();
    let problem;
    try {
      if (t.workspace === 'worktree' && !this.config.demo && !t.branch) {
        Object.assign(t, await checkout(this.config.project, t.id, t.base));
        this.record(t, 'progress', '已创建独立工作树 · ' + t.branch);
      }
      if (t.workspace === 'worktree' && !this.config.demo) {
        signal.throwIfAborted();
        await verifyWorktree(this.config.project, t);
      }
      if (t.workspace === 'scratch' && !this.config.demo && !t.cwd) {
        t.cwd = await mkdtemp(join(tmpdir(), 'swarm-' + t.id + '-'));
        this.record(t, 'progress', '已创建空白临时目录');
      }
      t.cwd ??= this.config.project;
      signal.throwIfAborted();
      const kids = this.children(t);
      const prompt = combine(t.prompt, kids, (c) => this.children(c));
      for (const c of kids) this.record(c, 'handoff', '已将结果交给父任务');
      const ctx = {
        signal,
        prompt,
        cwd: t.cwd,
        model: t.model,
        effort: t.effort,
        workspace: t.workspace,
        permission: t.permission,
        swarm: t.swarm,
        provider: this.config.providers.get(t.provider),
        demoText: t.demoText,
        member: (action, name) => {
          if (!alive() || !t.swarm || t.provider !== 'antigravity') return;
          const members = (t.members ??= []);
          const current = openMembers.get(name);
          if (action === 'add' && !current && members.length < 64) {
            const member = { label: memberLabel(name, members.length), joinedAt: Date.now(), joinSeq: this.version + 1 };
            openMembers.set(name, member);
            members.push(member);
            this.record(t, 'progress', '原生成员加入 · ' + member.label);
          } else if (action === 'kill' && current) {
            current.closedAt = Date.now();
            current.closeSeq = this.version + 1;
            openMembers.delete(name);
            this.record(t, 'progress', '原生成员关闭 · ' + current.label);
          }
        },
        event: (kind, text) => {
          if (alive()) this.record(t, kind, text);
        },
        session: (sessionId, model) => {
          if (alive()) {
            t.sessionId = sessionId;
            t.activeModel = model;
            this.changed();
          }
        },
        write: (chunk) => {
          if (!alive() || !chunk || t.truncated) return;
          t.output += chunk;
          if (t.output.length > maxOutput) {
            t.truncated = true;
            t.output = t.output.slice(0, maxOutput) + '\n[结果过长，已截断]';
          }
          this.changed();
        },
        approve: (details, abort) => this.permission(t, slot, details, abort),
        review: () => this.review(t, slot),
      };
      await this.run(ctx);
    } catch (e) {
      problem = e?.message || String(e) || '执行失败';
    } finally {
      clearTimeout(timeout);
      for (const member of openMembers.values()) {
        member.sessionEndedAt = Date.now();
        member.closeSeq = this.version + 1;
      }
      this.active.delete(t.id);
      for (const pending of slot.pending.values()) pending(false, '会话结束，取消审批');
      slot.respond?.(null);
      if (t.cancelRequested) this.end(t, 'cancelled', '已取消');
      else if (signal.aborted || problem) this.end(t, 'failed', signal.reason?.message || problem);
      else this.end(t, 'succeeded', t.swarm ? '蜂群结果已确认' : '回合结束');
      this.pump();
    }
  }

  permission(t, slot, details, remoteSignal) {
    if (
      this.active.get(t.id) !== slot ||
      slot.ctrl.signal.aborted ||
      remoteSignal?.aborted ||
      slot.pending.size >= 12
    )
      return Promise.resolve(false);
    const requestId = id();
    return new Promise((resolve) => {
      const deny = () => finish(false, remoteSignal?.aborted ? '智能体已撤回请求' : '任务已中止，取消审批');
      const finish = (value, reason) => {
        if (!slot.pending.delete(requestId)) return;
        remoteSignal?.removeEventListener('abort', deny);
        slot.ctrl.signal.removeEventListener('abort', deny);
        clearTimeout(timer);
        t.approvals = t.approvals.filter((a) => a.id !== requestId);
        if (!slot.pending.size && t.status === 'approval') t.status = slot.respond ? 'review' : 'running';
        this.record(t, 'progress', reason || (value ? '已允许一次' : '已拒绝本次请求'));
        resolve(value);
      };
      const timer = setTimeout(() => finish(false, '审批超时，已自动拒绝'), 120000);
      remoteSignal?.addEventListener('abort', deny, { once: true });
      slot.ctrl.signal.addEventListener('abort', deny, { once: true });
      slot.pending.set(requestId, finish);
      t.approvals.push({ ...details, id: requestId });
      t.status = 'approval';
      this.record(t, 'approval', '等待一次性授权，2 分钟后自动拒绝');
    });
  }
  approve(taskId, requestId, allow) {
    const t = this.get(taskId);
    const req = t.approvals.find((a) => a.id === requestId);
    if (!req || t.status !== 'approval') throw new Error('审批已过期');
    if (allow && req.truncated) throw new Error('预览不完整，无法批准');
    if (allow && !req.canAllow) throw new Error('智能体没有提供一次性授权选项');
    this.active.get(t.id).pending.get(requestId)(allow === true);
  }
  review(t, slot) {
    slot.ctrl.signal.throwIfAborted();
    return new Promise((resolve) => {
      const stop = () => slot.respond?.(null);
      slot.respond = (message) => {
        slot.ctrl.signal.removeEventListener('abort', stop);
        slot.respond = undefined;
        if (t.status === 'review') t.status = 'running';
        resolve(message);
      };
      slot.ctrl.signal.addEventListener('abort', stop, { once: true });
      if (!slot.pending.size) t.status = 'review';
      this.changed();
    });
  }
  reply(taskId, message) {
    const t = this.get(taskId);
    const slot = this.active.get(taskId);
    if (t.status !== 'review' || !slot?.respond) throw new Error('当前没有等待确认的蜂群任务');
    slot.respond(message === null ? null : replySchema.parse(message));
    this.record(t, 'progress', message === null ? '用户确认结束原生蜂群会话' : '向协调器追加指令');
  }

  cancel(taskId) {
    const selected = this.get(taskId);
    if (terminal(selected.status)) return;
    for (const t of this.tree(selected)) {
      if (terminal(t.status)) continue;
      t.cancelRequested = true;
      const slot = this.active.get(t.id);
      if (slot) {
        t.status = 'cancelling';
        slot.ctrl.abort(new Error('已取消'));
        this.record(t, 'progress', '正在停止');
      } else if (t.status === 'queued') this.end(t, 'cancelled', '排队任务已取消');
    }
    this.pump();
  }
  retry(taskId) {
    const t = this.get(taskId);
    if (!terminal(t.status) || t.status === 'succeeded' || this.stopping)
      throw new Error('此任务当前不能重试');
    const reset = (item) => {
      item.cancelRequested = false;
      item.status = item.children.length ? 'waiting' : 'queued';
      item.error = item.endedAt = item.sessionId = item.activeModel = undefined;
      item.output = '';
      item.truncated = false;
      this.record(item, 'progress', '已重新安排未成功的任务');
    };
    const parents = [];
    for (let p = t.parentId; p; p = this.get(p).parentId) {
      const ancestor = this.get(p);
      if (!terminal(ancestor.status) && ancestor.cancelRequested) throw new Error('请等待父任务停止');
      parents.push(ancestor);
    }
    for (const item of parents) if (terminal(item.status)) reset(item);
    for (const item of this.tree(t)) if (item.status !== 'succeeded') reset(item);
    this.pump();
  }

  async wait(taskId, ms, signal) {
    const t = this.get(taskId);
    const ready = () => terminal(t.status) || this.tree(t).some((c) => attention(c.status));
    if (ready() || !ms || signal?.aborted) return;
    await new Promise((resolve) => {
      const check = () => {
        if (ready()) finish();
      };
      const finish = () => {
        this.off('change', check);
        signal?.removeEventListener('abort', finish);
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(finish, ms);
      signal?.addEventListener('abort', finish, { once: true });
      this.on('change', check);
    });
  }
  snapshot() {
    const { project, limit, demo, providers } = this.config;
    return {
      project,
      limit,
      demo,
      version: this.version,
      providers: [...providers.values()].map(({ id, name, available, kind }) => ({
        id,
        name,
        available,
        kind,
      })),
      tasks: [...this.tasks.values()].map(({ base, demoText, sessionId, cancelRequested, ...item }) => ({
        ...item,
        model: item.activeModel || item.model,
        // Pure groups already contain field-redacted, serialized JSON.
        output: item.provider ? scrub(item.output, maxOutput + 40) : item.output,
        prompt: scrub(item.prompt, 12000),
        title: scrub(item.title, 80),
      })),
    };
  }
  async stop() {
    this.stopping = true;
    for (const t of this.tasks.values()) if (!t.parentId && !terminal(t.status)) this.cancel(t.id);
    await Promise.allSettled([...this.active.values()].map((s) => s.finished));
  }
}
