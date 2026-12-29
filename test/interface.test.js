import test from 'node:test';
import { strict as assert } from 'node:assert';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, realpathSync, writeFileSync, rmSync } from 'node:fs';
import { Engine } from '../src/engine.js';
import { settings, home } from '../src/config.js';
import { web } from '../src/web.js';

const headers = { 'X-Bridge': '1', 'Content-Type': 'application/json' };
const fixture = fileURLToPath(new URL('./fixtures/agent.mjs', import.meta.url));
const sample = { title: '计算', provider: 'codex', prompt: '2 + 3' };
async function board(t) {
  const e = new Engine(settings({ demo: true }), async (ctx) => {
    ctx.write('5');
    if (ctx.prompt === 'approve') {
      const result = await ctx.approve({ title: 'Demo', detail: 'Test', canAllow: true });
      ctx.write(result ? ' approved' : ' refused');
    }
  });
  const b = await web(e);
  t.after(async () => {
    await e.stop();
    await b.close();
  });
  const { url } = b,
    origin = new URL(url).origin;
  const post = (body, more = {}) =>
    fetch(url + 'action', {
      method: 'POST',
      headers: { ...headers, origin, ...more },
      body: JSON.stringify(body),
    });
  return { url, origin, post, e };
}
test('dashboard restricts credential, origin, media type, frame and local controls', async (t) => {
  const { url, origin, post, e } = await board(t);
  const r = await fetch(url);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.match(await r.text(), /Swarm Bridge/);
  assert.equal((await fetch(origin + '/state', { headers })).status, 404);
  assert.equal((await fetch(url + 'state')).status, 404);
  assert.equal(
    (await fetch(url + 'state', { headers: { ...headers, origin: 'https://example.org' } })).status,
    404
  );
  assert.equal((await fetch(url + 'state', { headers })).status, 200);
  for (const h of [
    { origin: 'http://localhost:4444' },
    { 'X-Bridge': '0' },
    { 'content-type': 'text/plain' },
  ]) {
    const r = await post({ action: 'start', plan: sample }, h);
    assert.equal(r.status, 404);
  }
  assert.equal((await post({ action: 'start', plan: { ...sample, command: 'fake' } })).status, 400);
  assert.equal(e.tasks.size, 0);
});
test('dashboard streams a version, runs an approval and rejects replay', async (t) => {
  const { url, post, e } = await board(t);
  const stream = await fetch(url + 'events');
  const reader = stream.body.getReader();
  assert.match(new TextDecoder().decode((await reader.read()).value), /data: 0/);
  const { id } = await (await post({ action: 'start', plan: { ...sample, prompt: 'approve' } })).json();
  await e.wait(id, 2000);
  const state = await (await fetch(url + 'state', { headers })).json();
  const requestId = state.tasks[0].approvals[0].id;
  const answer = { action: 'approve', id, requestId, allow: true };
  assert.equal((await post(answer)).status, 200);
  assert.equal((await post(answer)).status, 400);
  assert.match(new TextDecoder().decode((await reader.read()).value), /data: [1-9]/);
  assert.equal(e.get(id).output, '5 approved');
  await reader.cancel();
});

test(
  'MCP 2025 stdio: discover, launch an external ACP peer, read and close',
  { timeout: 15000 },
  async (t) => {
    const project = mkdtempSync(join(tmpdir(), 'swarm-mcp-'));
    for (const name of ['index.html', 'panel.js', 'panel.css']) writeFileSync(join(project, name), 'test');
    const file = join(project, 'providers.json');
    writeFileSync(
      file,
      JSON.stringify({
        panelDirectory: project,
        agents: { other: { name: 'Other', command: process.execPath, args: [fixture, 'simple'] } },
      })
    );
    const p = spawn(process.execPath, [join(home, 'bin', 'bridge.js'), 'mcp', '--config', file], {
      cwd: project,
      windowsHide: true,
      stdio: 'pipe',
    });
    const exit = once(p, 'exit');
    t.after(() => {
      if (p.exitCode === null) p.kill();
      rmSync(project, { recursive: true, force: true });
    });
    let stderr = '';
    p.stderr.on('data', (chunk) => (stderr += chunk));
    const lines = createInterface({ input: p.stdout })[Symbol.asyncIterator]();
    let lastId = 0;
    const send = (msg) => p.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
    async function call(method, params) {
      const id = ++lastId;
      send({ method, params, id });
      const { value, done } = await lines.next();
      assert.equal(done, false, stderr);
      const reply = JSON.parse(value);
      assert.equal(reply.id, id);
      assert.equal(reply.error, undefined, JSON.stringify(reply.error));
      return reply.result;
    }
    const hello = await call('initialize', {
      protocolVersion: '2025-06-18',
      clientInfo: { name: 'local-test', version: '1' },
      capabilities: {},
    });
    assert.equal(hello.protocolVersion, '2025-06-18');
    send({ method: 'notifications/initialized' });
    const { tools } = await call('tools/list', {});
    const plan = tools.find((t) => t.name === 'bridge_start').inputSchema.properties.plan;
    assert.ok(plan.properties.permission.enum.includes('edit-test'));
    assert.ok(plan.properties.children.items.properties.permission.enum.includes('read-only'));
    const invalid = await call('tools/call', {
      name: 'bridge_start',
      arguments: { plan: { ...sample, provider: 'other', workspace: 'worktree', permission: 'edit-test' } },
    });
    assert.equal(invalid.isError, true);
    assert.match(invalid.content[0].text, /工作树/);
    assert.ok(!tools.some((t) => /approve|finish/.test(t.name)));
    const invoke = async (name, args) => {
      const r = await call('tools/call', { name, arguments: args });
      assert.ok(!r.isError, r.content[0].text);
      return JSON.parse(r.content[0].text);
    };
    const status = await invoke('bridge_status', {});
    assert.equal(status.project, realpathSync.native(resolve(project)));
    assert.equal(status.providers.find((p) => p.id === 'other').available, true);
    assert.equal(status.panelAvailable, true);
    const { url } = await invoke('bridge_panel', {});
    assert.notEqual(new URL(url).origin, new URL(status.dashboard).origin);
    assert.equal((await invoke('bridge_panel', {})).url, url);
    const view = async () => (await fetch(url + 'state', { headers: { 'X-Swarm-View': '1' } })).json();
    assert.equal((await view()).waiting, true);
    assert.deepEqual((await invoke('bridge_status', {})).roots, []);
    const { id } = await invoke('bridge_start', { plan: { ...sample, provider: 'other' } });
    const item = await invoke('bridge_read', { id, waitMs: 4500 });
    assert.equal(item.status, 'succeeded', JSON.stringify(item));
    const { runs } = await view();
    assert.equal(runs.length, 1);
    assert.equal(runs[0].status, 'done');
    assert.equal(item.nodes[0].permission, 'default');
    assert.equal(item.output, 'reply m1 2 + 3');
    assert.equal((await fetch(status.dashboard + 'state', { headers })).status, 200);
    const bad = await call('tools/call', {
      name: 'bridge_start',
      arguments: { plan: { ...sample, provider: 'unconfigured' } },
    });
    assert.equal(bad.isError, true);
    p.stdin.end();
    const [code] = await exit;
    assert.equal(code, 0, stderr);
  }
);
