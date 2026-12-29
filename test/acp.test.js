import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { Engine } from '../src/engine.js';
import { runAcp } from '../src/acp.js';

const fixture = fileURLToPath(new URL('./fixtures/agent.mjs', import.meta.url));
const plan = { title: '中文', provider: 'antigravity', prompt: '算术 & echo fake' };
function setup(t, mode, timeoutMs = 6000) {
  const p = {
    id: 'antigravity',
    name: 'Fixture',
    kind: 'acp',
    command: process.execPath,
    args: [fixture, mode],
    available: true,
  };
  const engine = new Engine({
    limit: 2,
    project: process.cwd(),
    providers: new Map([[p.id, p]]),
    demo: true,
    timeoutMs,
  });
  t.after(() => engine.stop());
  return engine;
}
async function read(engine, id, status) {
  await engine.wait(id, 8500);
  const row = engine.get(id);
  assert.equal(row.status, status, row.error);
  return row;
}
test('real SDK over stdio: negotiation, model selection, public chunks only', async (t) => {
  const e = setup(t, 'simple');
  const row = await read(e, await e.start({ ...plan, model: 'm2' }), 'succeeded');
  assert.equal(row.output, 'reply m2 算术 & echo fake');
  const data = JSON.stringify(e.snapshot());
  assert.match(data, /Inspect fixture/);
  assert.doesNotMatch(data, /NEVER_FORWARD_THOUGHT|HIDDEN_RAW|OTHER_SESSION|fixture-01/);
  const probe = await runAcp(
    {
      provider: e.config.providers.get(plan.provider),
      cwd: process.cwd(),
      signal: AbortSignal.timeout(7000),
      event() {},
    },
    { probe: true }
  );
  assert.equal(probe.swarm, true);
  assert.deepEqual(probe.models, ['m1', 'm2']);
});
test('native swarm stays live after end_turn and accepts a follow-up', async (t) => {
  const e = setup(t, 'simple');
  const id = await e.start({ ...plan, swarm: true });
  const row = await read(e, id, 'review');
  assert.equal(row.output, 'reply m1 /swarm ' + plan.prompt);
  e.reply(id, 'status?');
  await read(e, id, 'review');
  assert.ok(row.output.endsWith('reply m1 status?'));
  e.reply(id, null);
  await read(e, id, 'succeeded');
});
test('one-time decisions exclude permanent permissions, deny missing allow_once', async (t) => {
  const e = setup(t, 'permission');
  for (const allow of [true, false]) {
    const id = await e.start({ ...plan, prompt: allow ? 'ask' : 'permanent' });
    const row = await read(e, id, 'approval');
    const req = row.approvals[0];
    assert.equal(req.canAllow, allow);
    assert.equal(req.detail, 'demo');
    assert.doesNotMatch(JSON.stringify(e.snapshot()), /HIDDEN_RAW/);
    if (!allow) assert.throws(() => e.approve(id, req.id, true));
    e.approve(id, req.id, allow);
    await read(e, id, 'succeeded');
    assert.equal(row.output, allow ? 'selected yes' : 'selected no');
    assert.throws(() => e.approve(id, req.id, true));
  }
});
for (const [mode, props, pattern] of [
  ['auth', {}, /登录/],
  ['noswarm', { swarm: true }, /没有公布/],
  ['refusal', {}, /refusal/],
  ['simple', { model: 'm3' }, /不支持/],
  ['shutdown', {}, /./],
  ['hang', {}, /超时/],
])
  test('ACP fails closed: ' + mode, async (t) => {
    const e = setup(t, mode, mode === 'hang' ? 700 : 6000);
    const row = await read(e, await e.start({ ...plan, ...props }), 'failed');
    assert.match(row.error, pattern);
  });
test('cancelling an ACP permission resolves the process without granting the request', async (t) => {
  const e = setup(t, 'permission');
  const id = await e.start(plan);
  const row = await read(e, id, 'approval');
  e.cancel(id);
  await read(e, id, 'cancelled');
  assert.equal(row.approvals.length, 0);
  assert.doesNotMatch(row.output, /selected yes/);
});
