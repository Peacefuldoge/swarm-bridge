import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPanel, panelState } from '../src/panel.js';
import { Engine } from '../src/engine.js';

const entry = (kind, at = 2) => ({ kind, at, text: 'private event' });
const parent = { id: 'main', title: '资料复核', parentId: null, status: 'waiting', createdAt: 1, events: [] };
const child = {
  id: 'child',
  title: '复核格式',
  parentId: 'main',
  provider: 'codex',
  status: 'running',
  createdAt: 1,
  startedAt: 2,
  events: [entry('start')],
};

test('only a recorded child handoff creates an edge, ordered before same-tick parent synthesis', () => {
  const [run] = panelState({
    tasks: [
      {
        ...parent,
        provider: 'antigravity',
        status: 'succeeded',
        endedAt: 3,
        events: [entry('start'), entry('start'), entry('done', 3)],
      },
      {
        ...child,
        status: 'succeeded',
        endedAt: 2,
        events: [entry('start'), entry('failed'), entry('start'), entry('done'), entry('handoff')],
      },
    ],
  }).runs;
  assert.deepEqual(
    run.events.map((e) => e.kind),
    ['progress', 'start', 'start', 'failed', 'resume', 'done', 'message', 'progress', 'done']
  );
  const [msg] = run.events.filter((e) => e.kind === 'message');
  assert.equal(run.agents[msg.who].role, child.title);
  assert.equal(msg.to, '/root');
  assert.equal(run.status, 'done');
  assert.equal(run.end, 3);
  assert.equal(
    panelState({ tasks: [parent, child] }).runs[0].events.some((e) => e.kind === 'message'),
    false
  );
});

test('engine retries re-open a failed group and show a pending approval without exposing the request', async (t) => {
  const providers = new Map([['codex', { id: 'codex', name: 'Codex', available: true }]]);
  let rejectFirst = true;
  const engine = new Engine(
    { providers, demo: true, project: tmpdir(), limit: 1, timeoutMs: 5000 },
    async (ctx) => {
      if (rejectFirst) throw Error('private failure');
      assert.ok(await ctx.approve({ title: 'private', detail: 'private', canAllow: true }));
      ctx.write('private delivery');
    }
  );
  t.after(() => engine.stop());
  const rootId = await engine.start({
    title: '批次',
    children: [{ title: '格式复查', provider: 'codex', prompt: 'private prompt' }],
  });
  await engine.wait(rootId, 1000);
  const state = () => panelState(engine.snapshot()).runs[0];
  assert.equal(state().status, 'blocked');
  rejectFirst = false;
  engine.retry(rootId);
  await engine.wait(rootId, 1000);
  const task = engine.get(engine.get(rootId).children[0]);
  assert.equal(state().status, 'running');
  assert.equal(state().end, null);
  assert.equal(state().events.filter((e) => e.kind === 'resume').length, 2);
  assert.equal(state().events.filter((e) => e.kind === 'resume')[0].who, '/root');
  assert.match(state().events.find((e) => e.text.includes('【阻塞】')).text, /审批/);
  assert.doesNotMatch(JSON.stringify(state()), /private/);
  engine.approve(task.id, task.approvals[0].id, true);
  await engine.wait(rootId, 1000);
  assert.equal(state().status, 'done');
  assert.equal(state().events.filter((e) => e.kind === 'message').length, 1);
  assert.doesNotMatch(JSON.stringify(state()), /private/);
});

test('nested handoffs preserve the real parent; blocked roots are not labelled successful', () => {
  const [run] = panelState({
    demo: true,
    tasks: [
      {
        ...child,
        id: 'sub',
        parentId: 'child',
        provider: 'antigravity',
        swarm: true,
        status: 'succeeded',
        endedAt: 3,
        events: [entry('start'), entry('done', 3), entry('handoff', 3)],
      },
      { ...child, status: 'failed', endedAt: 5, events: [entry('start', 3), entry('failed', 5)] },
      { ...parent, status: 'blocked', endedAt: 5 },
    ],
  }).runs;
  const msg = run.events.find((e) => e.kind === 'message');
  assert.equal(run.agents[msg.who].name, 'Antigravity · Swarm');
  assert.equal(run.agents[msg.to].name, 'Codex');
  assert.match(run.title, /^模拟/);
  assert.equal(run.status, 'blocked');
  assert.match(run.events.at(-1).text, /^【阻塞】/);
});

test('single task, permission, swarm review and empty states have safe viewer data', () => {
  assert.deepEqual(panelState({ tasks: [] }), { runs: [], waiting: true, missing: 0, skipped: 0 });
  for (const status of ['approval', 'review', 'queued']) {
    const [run] = panelState({ tasks: [{ ...parent, status }] }).runs;
    assert.equal(run.end, null);
    assert.match(run.events.at(-1).text, /^【阻塞】/);
  }
  const tasks = Array.from({ length: 14 }, (_, createdAt) => ({
    ...parent,
    id: String(createdAt),
    createdAt,
    status: createdAt ? 'cancelled' : 'waiting',
  }));
  const runs = panelState({ tasks }).runs;
  assert.equal(runs.length, 13);
  assert.equal(runs[0].start, 0);
  assert.equal(runs.at(-1).status, 'stop');
});

test('the read model has no model output, raw events, ids, credentials, auto-titles or paths', () => {
  for (const title of [
    'C:\\private\\here',
    'private@example.com',
    'password: private',
    'https://example.com/private',
    'private prompt',
    'sk-proj-abcdefghijklmnopqrstuvwxyz',
    '<script>private</script>',
  ]) {
    const state = panelState({
      tasks: [
        {
          ...child,
          title,
          parentId: null,
          id: '"><img src=private>',
          provider: 'private',
          model: 'private',
          prompt: 'private prompt with extras',
          cwd: 'private',
          output: 'private',
          error: 'private',
          approvals: [{ detail: 'private' }],
        },
      ],
    });
    assert.doesNotMatch(JSON.stringify(state), /private|sk-proj-|<img/i);
    assert.match(state.runs[0].id, /^[a-f0-9]+$/);
  }
});

function assets(t) {
  const root = mkdtempSync(join(tmpdir(), 'panel-'));
  const names = ['index.html', 'panel.js', 'panel.css'];
  for (const file of names)
    writeFileSync(
      join(root, file),
      file === 'index.html' ? '<title>Test</title><h1>Sample</h1>' : '/* test */'
    );
  t.after(() => {
    for (const name of names) unlinkSync(join(root, name));
    rmdirSync(root);
  });
  return root;
}

test('an explicitly missing installation disables only this optional integration', async (t) => {
  const panel = createPanel({ directory: join(assets(t), 'absent'), snapshot: () => ({ tasks: [] }) });
  assert.equal(panel.available, false);
  await assert.rejects(panel.open(), /panelDirectory/);
  await panel.close();
});

test('viewer uses a separate loopback capability, validators, and an origin-checked stop', async (t) => {
  let tasks = [parent, child];
  const panel = createPanel({ directory: assets(t), snapshot: () => ({ tasks }) });
  t.after(() => panel.close());
  assert.ok(panel.available);
  const [url, second] = await Promise.all([panel.open(), panel.open()]);
  assert.equal(url, second);
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/[\w-]{32}\/$/);
  const origin = new URL(url).origin;
  const headers = { 'X-Swarm-View': '1' };
  async function get(path, opts) {
    return fetch(url + path, opts);
  }
  const html = await get('');
  assert.match(html.headers.get('Content-Security-Policy'), /frame-ancestors 'none'/);
  assert.match(await html.text(), /Swarm Bridge/);
  assert.equal((await get('panel.js')).status, 200);
  assert.equal((await get('panel.css')).status, 200);
  for (const path of ['../state', 'state?q=1', 'action', 'stop', 'panel.js/extra', '.git/config'])
    assert.equal((await get(path, { headers })).status, 404);
  assert.equal((await get('state')).status, 404);
  const cross = { ...headers, Origin: 'http://outside.invalid' };
  assert.equal((await get('state', { headers: cross })).status, 404);
  const invalidHost = await new Promise((resolve, reject) => {
    request(url + 'state', { headers: { ...headers, Host: 'outside.invalid' } }, (res) => {
      res.resume();
      resolve(res.statusCode);
    })
      .on('error', reject)
      .end();
  });
  assert.equal(invalidHost, 404);
  const res = await get('state', { headers });
  assert.equal((await res.json()).runs.length, 1);
  const conditional = { headers: { ...headers, 'If-None-Match': res.headers.get('ETag') } };
  assert.equal((await get('state', conditional)).status, 304);
  tasks = [];
  assert.deepEqual((await (await get('state', conditional)).json()).runs, []);
  for (const h of [headers, cross, { Origin: origin }])
    assert.equal((await get('stop', { method: 'POST', headers: h })).status, 404);
  assert.equal((await get('stop', { method: 'POST', headers: { ...headers, Origin: origin } })).status, 204);
  const fresh = await panel.open();
  assert.notEqual(fresh, url);
  assert.equal((await fetch(fresh + 'state', { headers })).status, 200);
});
