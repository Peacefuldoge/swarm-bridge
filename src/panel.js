// The optional viewer runs on a separate origin. It never sees the control URL,
// agent transcripts, command arguments, approval handles or Codex session files.
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const digest = (value) => createHash('sha256').update(String(value)).digest('hex').slice(0, 24);
const terminal = new Map([
  ['succeeded', 'done'],
  ['failed', 'failed'],
  ['cancelled', 'stop'],
  ['blocked', 'blocked'],
]);
const summaries = new Map([
  ['start', ['start', '开始执行任务']],
  ['approval', ['progress', '请求一次授权']],
  ['tool', ['progress', '使用工具']],
  ['handoff', ['message', '向父任务交接结果']],
  ['done', ['done', '任务已完成']],
  ['failed', ['failed', '执行失败，请在主控制台查看详情']],
  ['stop', ['stop', '任务已取消']],
]);

function publicTitle(task) {
  const title = String(task.title || '')
    .replace(/[\p{C}\s]+/gu, ' ')
    .trim();
  // Titles are the one public, user-provided field. Withhold likely auto-titles,
  // path-like strings, identifiers, URL parameters and common credentials.
  if (
    !title ||
    task.prompt?.trim().startsWith(title.replace(/…$/, '')) ||
    /[\\/@=<>]|(?:bearer|token|password|secret|api[-_ ]?key|密钥|密码|口令)|[A-Za-z0-9_-]{22,}/i.test(title)
  )
    return '任务 ' + digest(task.id).slice(0, 5);
  return [...title].slice(0, 56).join('');
}

// Swarm Workstation v0.1 expects /root, non-empty, chronological event streams
// and the oldest run first. Only logged handoffs can create a message edge.
export function panelState({ tasks, demo, recent = 12 }) {
  const children = new Map();
  for (const task of tasks) {
    const parent = task.parentId ?? null;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(task);
  }
  const roots = (children.get(null) || []).sort((a, b) => a.createdAt - b.createdAt);
  const runs = roots
    .filter((task, i) => i >= roots.length - recent || !terminal.has(task.status))
    .map((root) => {
      const agents = {};
      const events = [];
      const stages = [];
      const ordered = (list) =>
        list.sort((a, b) => a.t - b.t || a.seq - b.seq).map(({ seq, ...item }) => item);
      function visit(task, parent) {
        const who = parent ? '/root/' + digest(task.id) : '/root';
        const role = publicTitle(task);
        const name =
          task.provider === 'codex'
            ? 'Codex'
            : task.provider === 'antigravity'
              ? 'Antigravity'
              : task.provider
                ? 'ACP'
                : '任务组';
        agents[who] = {
          role,
          name: name + (task.swarm ? ' · Swarm' : ''),
          parent,
          duty: parent ? '上级任务 · ' + agents[parent].role : '本批次的根任务',
        };
        let seq = task.events[0]?.seq ?? 0;
        function emit(t, kind, text, to = '') {
          events.push({ t, seq, kind, text, who, to, source: 'summary' });
          if (kind !== 'progress' || text.startsWith('【阻塞】'))
            stages.push({ t, seq, label: text, detail: role });
        }
        const kids = children.get(task.id) || [];
        // Engine logs a parent's initial dispatch as a first start. Its second
        // start is synthesis, not another worker. Visit children between the two
        // so the stable sort still orders these correctly in one millisecond.
        const dispatched = kids.length > 0 && task.events[0]?.kind === 'start';
        if (dispatched) emit(task.events[0].at, 'start', '派发子任务');
        for (const child of kids) visit(child, who);
        let started = dispatched,
          last = null;
        for (const { at, kind, seq: order } of task.events.slice(dispatched ? 1 : 0)) {
          seq = order ?? 0;
          if (kind === 'progress' && (last === 'failed' || last === 'stop')) {
            // The scheduler reuses parent IDs on retry, including pure groups
            // that never launch a process or log an additional start.
            if (kids.length) emit(at, 'resume', '重新等待子任务');
            else if (task.status === 'queued') emit(at, 'progress', '【阻塞】等待重新调度');
            last = 'retry';
            continue;
          }
          if (kind === 'resume') {
            emit(
              at,
              kids.length && last === 'retry' ? 'progress' : 'resume',
              kids.length ? '重新汇总' : '重新执行'
            );
            started = true;
            last = 'resume';
            continue;
          }
          if (!summaries.has(kind) || (kind === 'handoff' && !parent)) continue;
          if (kind === 'start') {
            if (started && kids.length) emit(at, 'progress', '正在汇总子任务结果');
            else emit(at, started ? 'resume' : 'start', started ? '重新执行' : '开始执行任务');
            started = true;
          } else if (kind !== 'tool' || last !== 'tool') {
            emit(at, ...summaries.get(kind), kind === 'handoff' ? parent : '');
          }
          if (kind !== 'handoff') last = kind;
        }
        if (task.swarm && task.provider === 'antigravity') {
          for (const [i, member] of (task.members || []).entries()) {
            const key = who + '/member-' + i;
            agents[key] = {
              role: member.label, name: '原生成员', native: true, parent: who,
              detached: member.sessionEndedAt != null,
              duty: '所属协调器 · ' + role + '。仅显示 ACP 确认的加入与关闭事件。',
            };
            const lifecycle = (t, kind, text, seq) => {
              events.push({ t, seq: seq ?? 0, kind, text, who: key, to: '', source: 'summary' });
              stages.push({ t, seq: seq ?? 0, label: text, detail: member.label });
            };
            lifecycle(member.joinedAt, 'start', '原生成员已加入', member.joinSeq);
            if (member.closedAt != null) lifecycle(member.closedAt, 'stop', '原生成员已关闭', member.closeSeq);
            else if (member.sessionEndedAt != null)
              lifecycle(member.sessionEndedAt, 'stop', '协调会话结束，停止跟踪', member.closeSeq);
          }
        }
        seq = 0;
        if (!started && task.startedAt != null) emit(task.startedAt, 'start', '开始执行任务');
        seq = Number.MAX_SAFE_INTEGER;
        const at = task.endedAt ?? task.events.at(-1)?.at ?? task.startedAt ?? task.createdAt;
        const endKind = terminal.get(task.status);
        if (task.status === 'blocked') emit(at, 'progress', '【阻塞】子任务未通过，未执行汇总');
        else if (endKind && endKind !== last) emit(at, ...summaries.get(endKind));
        else if (task.status === 'approval') emit(at, 'progress', '【阻塞】请在主控制台审批');
        else if (task.status === 'review') emit(at, 'progress', '【阻塞】等待确认蜂群交付');
        else if (task.status === 'cancelling') emit(at, 'progress', '正在取消任务');
      }
      events.push({
        t: root.createdAt,
        seq: 0,
        who: '/root',
        to: '',
        kind: 'progress',
        source: 'summary',
        text: root.status === 'queued' ? '【阻塞】等待调度' : '任务已建立',
      });
      visit(root, '');
      const status = terminal.get(root.status);
      return {
        id: digest(root.id),
        title: (demo ? '模拟 · ' : '') + agents['/root'].role,
        start: root.createdAt,
        end: status ? root.endedAt : null,
        status: status || 'running',
        agents,
        events: ordered(events),
        stages: ordered(stages),
      };
    });
  return { runs, waiting: !runs.length, missing: 0, skipped: 0 };
}

function readAssets(directory) {
  const candidates =
    directory === undefined
      ? [
          join(homedir(), 'Work', 'swarm-workstation'),
          join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'skills', 'native-swarm'),
          fileURLToPath(new URL('../.runtime/workstation/', import.meta.url)),
        ]
      : [directory];
  for (const root of candidates) {
    if (!root) continue;
    for (const suffix of ['native-swarm/assets/panel', 'assets/panel', '']) {
      try {
        const base = realpathSync(join(root, suffix));
        function read(file) {
          const path = realpathSync(join(base, file));
          const stat = statSync(path);
          if (dirname(path) !== base || !stat.isFile() || stat.size > 1024 * 1024)
            throw Error('Invalid asset');
          return readFileSync(path, 'utf8');
        }
        const html = read('index.html')
          .replace(/<title>.*?<\/title>/, '<title>蜂群工作台 · Swarm Bridge</title>')
          .replace(/<h1>.*?<\/h1>/, '<h1>蜂群工作台 · Bridge</h1>')
          .replace(
            /(<section id="about"[^>]*>[\s\S]*?)<p>[\s\S]*?<\/p>\s*<p>[\s\S]*?<\/p>/,
            '$1<p>只读展示 Swarm Bridge 任务树，每 2 秒刷新。原生成员按 ACP 的加入和关闭事件挂在协调器下，关闭不代表已交付。</p>' +
              '<p>仅显示任务标题、状态及父子交接摘要。不读取 Codex 会话，原文和审批请在主控制台查看。</p>'
          )
          .replaceAll('同伴直达', '子层交接')
          .replaceAll('主线程', '根任务');
        // Adapt only the copy served here. Leave the installed workstation untouched.
        const extension = (file) => readFileSync(new URL('../public/' + file, import.meta.url), 'utf8');
        let script = read('panel.js');
        // v0.1 adapter. Other workstations still receive members in the standard
        // agent/event format. Never install only half of the renderer.
        if (script.includes('function draw(){') && script.includes('const peers=links.filter')) {
          script = script
            .replace("$('status').innerHTML=stateBadge(status[ROOT]);", (original) =>
              "updateMemberCount(children);\n    " + original)
            .replace("kindName[e.kind]||''", "elements[e.who]?.native ? '成员动态' : kindName[e.kind]||''")
            .replaceAll('stateBadge(snap.status[k])', 'memberBadge(k)')
            .replace('function draw(){', () => extension('member-tree.js') + '\n  function draw(){')
            .replace('const peers=links.filter',
              'if (keys.some(k=>elements[k].native)) return drawMemberTree(graph,keys,links);\n    const peers=links.filter');
        }
        script = script
          .replaceAll('等待本对话启动蜂群', '等待 Swarm Bridge 派发任务')
          .replaceAll('条直接通信', '条子层交接')
          .replaceAll('名子成员', '个子任务')
          .replaceAll('名成员', '个节点');
        return new Map([
          ['', ['text/html', html]],
          ['panel.js', ['text/javascript', script]],
          ['panel.css', ['text/css', read('panel.css') + '\n' + extension('member-tree.css')]],
        ]);
      } catch {
        /* A missing or incomplete installation must not prevent startup. */
      }
    }
  }
}

const headers = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
    "connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
};

export function createPanel({ directory, snapshot }) {
  const files = readAssets(directory);
  let active;
  async function close() {
    const entry = active;
    active = undefined;
    if (!entry) return;
    await entry.ready;
    clearTimeout(entry.timer);
    await new Promise((resolve) => {
      entry.server.close(resolve);
      entry.server.closeAllConnections();
    });
  }
  function open() {
    if (!files) return Promise.reject(Error('找不到蜂群工作台，请检查 panelDirectory'));
    if (active) {
      active.touch();
      return active.ready;
    }
    const prefix = '/' + randomBytes(24).toString('base64url') + '/';
    const entry = (active = {});
    const stop = () => {
      if (entry === active) void close();
    };
    entry.touch = () => {
      clearTimeout(entry.timer);
      entry.timer = setTimeout(stop, 600_000);
      entry.timer.unref();
    };
    let host, origin;
    const server = (entry.server = createServer((req, res) => {
      const send = (status, mime = 'text/plain', body = '') => {
        res.writeHead(status, { ...headers, 'Content-Type': mime + '; charset=utf-8' });
        res.end(body);
      };
      const h = req.headers;
      if (h.host !== host || (h.origin !== undefined && h.origin !== origin) || !req.url.startsWith(prefix))
        return send(404);
      const route = req.url.slice(prefix.length);
      if (req.method === 'GET' && files.has(route)) {
        entry.touch();
        return send(200, ...files.get(route));
      }
      if (h['x-swarm-view'] !== '1') return send(404);
      if (route === 'stop' && req.method === 'POST' && h.origin === origin) {
        res.once('finish', stop);
        return send(204);
      }
      if (route !== 'state' || req.method !== 'GET') return send(404);
      entry.touch();
      try {
        const body = JSON.stringify(panelState(snapshot()));
        const tag = '"' + digest(body) + '"';
        res.setHeader('ETag', tag);
        return h['if-none-match'] === tag ? send(304) : send(200, 'application/json', body);
      } catch {
        return send(503);
      }
    }));
    server.setTimeout(5000);
    entry.ready = new Promise((resolve, reject) => {
      server.once('error', (err) => {
        if (entry === active) active = undefined;
        clearTimeout(entry.timer);
        reject(err);
      });
      server.listen(0, '127.0.0.1', () => {
        host = '127.0.0.1:' + server.address().port;
        origin = 'http://' + host;
        entry.touch();
        resolve(origin + prefix);
      });
    });
    return entry.ready;
  }
  return { available: !!files, open, close };
}
