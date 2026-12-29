import { ClientApp, ndJsonStream, PROTOCOL_VERSION } from '@agentclientprotocol/sdk';
import { Readable, Writable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import { launch, scrub } from './process.js';
import { observeMember } from './members.js';
import { version } from './config.js';

const cancelled = { outcome: { outcome: 'cancelled' } };
const TITLE_PREVIEW_LIMIT = 300;
const DETAIL_PREVIEW_LIMIT = 2000;
const TITLE_TRUNCATED = '…[已截断，禁止批准]';
const DETAIL_TRUNCATED = '\n[预览已截断，存在不可见内容，禁止批准]';

function preview(value, limit, marker) {
  const clean = scrub(value, limit + 1);
  if (value.length <= limit && clean.length <= limit) return { text: clean, truncated: false };
  let keep = Math.max(0, limit - marker.length);
  if (keep > 0) {
    const code = clean.charCodeAt(keep - 1);
    if (code >= 0xd800 && code <= 0xdbff) keep--;
  }
  return { text: clean.slice(0, keep) + marker, truncated: true };
}

export async function permission(ctx, { params, signal }) {
  if (ctx.signal?.aborted || signal?.aborted) return cancelled;
  const { options, toolCall } = params;
  const yes = options.find((o) => o.kind === 'allow_once');
  const no = options.find((o) => o.kind === 'reject_once');
  const details = [toolCall.kind, ...(toolCall.locations || []).map((l) => l.path)];
  // Only expose the relevant command or path, not arbitrary tool arguments, environment or content.
  const input = toolCall.rawInput;
  if (input && typeof input === 'object') {
    for (const k of ['command', 'cmd', 'path', 'filePath', 'CommandLine', 'TargetFile']) {
      if (typeof input[k] === 'string') details.push(input[k]);
    }
  }
  const title = preview(toolCall.title || '工具请求', TITLE_PREVIEW_LIMIT, TITLE_TRUNCATED);
  const detail = preview(details.filter(Boolean).join('\n'), DETAIL_PREVIEW_LIMIT, DETAIL_TRUNCATED);
  const canAllow = !!yes && !title.truncated && !detail.truncated;
  const allowed = await ctx.approve(
    {
      title: title.text,
      detail: detail.text,
      truncated: title.truncated || detail.truncated,
      canAllow,
    },
    signal
  );
  if (ctx.signal?.aborted || signal?.aborted) return cancelled;
  const option = canAllow && allowed ? yes : no;
  return option ? { outcome: { outcome: 'selected', optionId: option.optionId } } : cancelled;
}

function observe(ctx, state, u) {
  switch (u.sessionUpdate) {
    case 'available_commands_update':
      state.commands = u.availableCommands.map((c) => c.name.replace(/^\//, ''));
      state.ready();
      break;
    case 'agent_message_chunk':
      if (state.receiving && u.content.type === 'text') ctx.write(u.content.text);
      break;
    case 'tool_call':
    case 'tool_call_update': {
      observeMember(ctx, state, u);
      const name = u.title || u.name || state.tools.get(u.toolCallId) || u.kind || '工具';
      if (state.tools.size < 256) state.tools.set(u.toolCallId, scrub(name, 140));
      const label =
        { pending: '等待', in_progress: '执行', completed: '完成', failed: '失败' }[u.status] || '工具';
      if (u.status || u.title) ctx.event('tool', label + ' · ' + scrub(name, 140));
      break;
    }
    case 'plan':
      ctx.event(
        'progress',
        '计划进度 ' + u.entries.filter((e) => e.status === 'completed').length + '/' + u.entries.length
      );
      break;
    // No reasoning, raw tool results or hidden provider metadata in the dashboard.
  }
}

async function select(agent, sessionId, option, value) {
  if (!option || option.type !== 'select') throw new Error('当前 ACP 运行时不支持此配置项');
  if (option.currentValue === value) return;
  const values = option.options.flatMap((o) => o.options || [o]).map((o) => o.value);
  if (!values.includes(value)) throw new Error('不支持的选项 ' + value + '，可选 ' + values.join(', '));
  const answer = await agent.request('session/set_config_option', { sessionId, configId: option.id, value });
  if (!answer.configOptions.some((o) => o.id === option.id && o.currentValue === value))
    throw new Error('智能体未确认配置 ' + option.id);
  return answer.configOptions;
}

// A fresh stdio process for each leaf prevents session IDs and cancellation crossing jobs.
export async function runAcp(ctx, { probe = false } = {}) {
  const { provider, signal, cwd } = ctx;
  signal.throwIfAborted();
  const child = launch(provider.command, provider.args, cwd, { electronNode:provider.electronNode });
  const { proc } = child;
  let sid,
    canClose = false,
    cancelSent;
  const state = { tools: new Map(), receiving: false, commands: [] };
  const commandsReady = new Promise((resolve) => {
    state.ready = resolve;
  });
  const conn = new ClientApp()
    .onRequest('session/request_permission', (req) =>
      !sid || req.params.sessionId !== sid || signal.aborted || probe ? cancelled : permission(ctx, req)
    )
    .onNotification('session/update', ({ params }) => {
      if (!signal.aborted && (!sid || params.sessionId === sid)) observe(ctx, state, params.update);
    })
    .connect(
      ndJsonStream(Writable.toWeb(proc.stdin), Readable.toWeb(proc.stdout), {
        maxMessageBytes: 8 * 1024 * 1024,
      })
    );
  const agent = conn.agent;
  const cancel = () => {
    cancelSent = (async () => {
      if (sid) {
        await Promise.race([agent.notify('session/cancel', { sessionId: sid }).catch(() => {}), sleep(150)]);
        await sleep(200);
      }
      conn.close();
      await child.dispose();
    })();
  };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const hello = await agent.request('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: {},
      clientInfo: { name: 'swarm-bridge', version },
    });
    if (hello.protocolVersion !== PROTOCOL_VERSION)
      throw new Error('不兼容的 ACP 版本 ' + hello.protocolVersion);
    canClose = !!hello.agentCapabilities?.sessionCapabilities?.close;
    ctx.event('progress', 'ACP 已连接 · ' + (hello.agentInfo?.name || provider.name));
    signal.throwIfAborted();
    const session = await agent.request('session/new', { cwd, mcpServers: ctx.mcpServers ?? [] });
    sid = session.sessionId;
    const options = session.configOptions || [];
    const model = options.find((o) => o.category === 'model' || o.id === 'model');
    const mode = options.find((o) => o.category === 'mode' || o.id === 'mode');
    if (ctx.swarm || probe)
      await Promise.race([commandsReady, sleep(3000, undefined, { signal, ref: false })]);
    if (!probe && provider.id === 'antigravity') {
      // Use the vendor's sandbox and decision policy. Any remaining ACP
      // requests still require a human decision on the dashboard.
      const requested = { 'accept-edits': 'accept-edits', 'edit-test': 'auto' }[ctx.permission];
      if (requested) {
        if (ctx.workspace !== 'worktree') throw new Error('自动编辑需要独立工作树');
        await select(agent, sid, mode, requested);
        ctx.event('progress', 'Antigravity 已确认工作树权限 · ' + requested);
      } else if (mode && !['default', 'plan'].includes(mode.currentValue)) {
        await select(agent, sid, mode, 'default');
      }
    }
    // Effort is model-dependent. Re-read the advertised options after selection.
    const selected = ctx.model ? await select(agent, sid, model, ctx.model) : undefined;
    const effort = (selected || options).find((o) =>
      o.type === 'select' && (o.category === 'thought_level' || o.id === 'reasoning_effort')
    );
    if (ctx.effort) await select(agent, sid, effort, ctx.effort);
    if (probe)
      return {
        agent: hello.agentInfo,
        protocol: hello.protocolVersion,
        swarm: state.commands.includes('swarm'),
        model: ctx.model || model?.currentValue,
        efforts: effort?.options.flatMap((o) => o.options || [o]).map((o) => o.value).filter(Boolean) || [],
        models: model?.options?.flatMap((o) => o.options || [o]).map((o) => o.value),
        mode: mode?.currentValue,
        modes: mode?.options?.flatMap((o) => o.options || [o]).map((o) => o.value),
      };
    ctx.session(sid, ctx.model || model?.currentValue);
    if (ctx.swarm && !state.commands.includes('swarm'))
      throw new Error('当前 Antigravity 会话没有公布 /swarm。请检查版本、账户和组织设置。');
    let text = ctx.swarm ? '/swarm ' + ctx.prompt : ctx.prompt;
    state.receiving = true;
    do {
      signal.throwIfAborted();
      const res = await agent.request('session/prompt', { sessionId: sid, prompt: [{ type: 'text', text }] });
      if (res.stopReason !== 'end_turn') throw new Error('ACP 回合未完成 · ' + res.stopReason);
      if (ctx.next && !ctx.swarm) {
        state.receiving = false;
        text = await ctx.next();
        state.receiving = true;
        continue;
      }
      if (!ctx.swarm) break;
      // A coordinator can end its turn while workers are still working. Keep the session alive.
      ctx.event('progress', '协调器已回复，需核对原生蜂群结果');
      text = await Promise.race([
        ctx.review(),
        conn.closed.then(() => {
          throw new Error('蜂群会话已断开');
        }),
      ]);
      if (text) ctx.write('\n\n');
    } while (text);
  } catch (err) {
    if (signal.aborted) throw signal.reason;
    if (err.code === -32000 || /authentication required/i.test(err.message))
      throw new Error(
        provider.id === 'antigravity'
          ? 'Antigravity 需要登录，请在本机执行 agy login 后重试'
          : 'ACP 智能体需要登录'
      );
    if (!proc.pid) throw new Error('无法启动 ' + provider.name + '，请检查可执行文件及访问权限');
    throw err;
  } finally {
    if (cancelSent) await cancelSent;
    if (sid && canClose && !signal.aborted && !conn.signal.aborted) {
      await Promise.race([
        agent.request('session/close', { sessionId: sid }).catch(() => {}),
        sleep(1200, undefined, { ref: false }),
      ]);
    }
    signal.removeEventListener('abort', cancel);
    conn.close();
    await child.dispose();
  }
}
