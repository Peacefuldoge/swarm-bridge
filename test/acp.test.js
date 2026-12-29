import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { Engine } from '../src/engine.js';
import { panelState } from '../src/panel.js';
import { permission, runAcp } from '../src/acp.js';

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
  assert.ok(row.events.some((ev) => /取消审批/.test(ev.text)));
  assert.ok(!row.events.some((ev) => /已拒绝/.test(ev.text)));
});

test('only completed native lifecycle calls create scoped, redacted, replayable members', async (t) => {
  const e = setup(t, 'members');
  const id = await e.start({ ...plan, swarm: true });
  await read(e, id, 'review');
  const snapshot = e.snapshot();
  assert.equal(snapshot.tasks.length, 1);
  const members = snapshot.tasks[0].members;
  assert.deepEqual(members.map((m) => m.label), ['preview', '成员 2']);
  assert.ok(members[0].closedAt >= members[0].joinedAt);
  assert.equal(members[1].closedAt, undefined);
  const [run] = panelState(snapshot).runs;
  const nodes = Object.entries(run.agents).filter(([, n]) => n.native);
  assert.equal(nodes.length, 2);
  assert.equal(nodes[0][1].parent, '/root');
  assert.deepEqual(run.events.filter((x) => x.who === nodes[0][0]).map((x) => x.kind), ['start', 'stop']);
  assert.doesNotMatch(JSON.stringify(snapshot), /PRIVATE_BRIEF|api_key_demo/);
  assert.doesNotMatch(JSON.stringify(run), /PRIVATE_BRIEF|api_key_demo|fixture-01/);
  e.reply(id, null);
  await read(e, id, 'succeeded');
  assert.ok(e.get(id).members[1].sessionEndedAt);
  const regular = await read(e, await e.start(plan), 'succeeded');
  assert.equal(regular.members, undefined);
});

test('exact 2000-char permission preview remains approvable without truncation', async (t) => {
  const e = setup(t, 'permission');
  const id = await e.start({ ...plan, prompt: 'exact-preview' });
  const row = await read(e, id, 'approval');
  const req = row.approvals[0];
  assert.equal(req.canAllow, true);
  assert.equal(req.detail.length, 2000);
  assert.equal(req.detail, 'a'.repeat(2000));
  assert.doesNotMatch(req.detail, /已截断/);
  e.approve(id, req.id, true);
  await read(e, id, 'succeeded');
  assert.equal(row.output, 'selected yes');
});
test('truncated permission preview marks truncation and disables approval', async (t) => {
  const e = setup(t, 'permission');
  const detailMarker = '\n[预览已截断，存在不可见内容，禁止批准]';
  const titleMarker = '…[已截断，禁止批准]';
  for (const [prompt, check] of [
    [
      'long-preview',
      (req) => {
        assert.ok(req.detail.length <= 2000);
        assert.ok(req.detail.endsWith(detailMarker));
        assert.doesNotMatch(req.detail, /HIDDEN_TAIL/);
      },
    ],
    [
      'expanded-preview',
      (req) => {
        assert.ok(req.detail.length <= 2000);
        assert.ok(req.detail.endsWith(detailMarker));
        assert.match(req.detail, /token=\[hidden\]/);
      },
    ],
    [
      'long-title',
      (req) => {
        assert.ok(req.title.length <= 300);
        assert.ok(req.title.endsWith(titleMarker));
      },
    ],
  ]) {
    const id = await e.start({ ...plan, prompt });
    const row = await read(e, id, 'approval');
    const req = row.approvals[0];
    assert.equal(req.canAllow, false);
    assert.equal(req.truncated, true);
    check(req);
    assert.doesNotMatch(JSON.stringify(e.snapshot()), /HIDDEN_RAW/);
    assert.throws(() => e.approve(id, req.id, true));
    e.approve(id, req.id, false);
    await read(e, id, 'succeeded');
    assert.equal(row.output, 'selected no');
  }
});

test('permission replies cancelled on task or remote abort, selected reject_once on explicit deny', async (t) => {
  const params = {
    options: [
      { optionId: 'yes', kind: 'allow_once', name: 'Once' },
      { optionId: 'no', kind: 'reject_once', name: 'No' },
    ],
    toolCall: { toolCallId: 'x', title: 'Confirm', rawInput: { command: 'demo' } },
  };
  let remote, outcome;
  const p = { id: 'antigravity', name: 'Direct', kind: 'acp', available: true };
  const e = new Engine(
    { limit: 1, project: process.cwd(), providers: new Map([[p.id, p]]), demo: true, timeoutMs: 6000 },
    async (ctx) => {
      outcome = await permission(ctx, { params, signal: remote.signal });
    }
  );
  t.after(() => e.stop());

  remote = new AbortController();
  outcome = undefined;
  const taskCancelId = await e.start(plan);
  await read(e, taskCancelId, 'approval');
  e.cancel(taskCancelId);
  await read(e, taskCancelId, 'cancelled');
  assert.deepEqual(outcome, { outcome: { outcome: 'cancelled' } });

  remote = new AbortController();
  outcome = undefined;
  const remoteCancelId = await e.start(plan);
  const remoteRow = await read(e, remoteCancelId, 'approval');
  remote.abort();
  await read(e, remoteCancelId, 'succeeded');
  assert.equal(remoteRow.approvals.length, 0);
  assert.deepEqual(outcome, { outcome: { outcome: 'cancelled' } });

  remote = new AbortController();
  outcome = undefined;
  const denyId = await e.start(plan);
  const denyRow = await read(e, denyId, 'approval');
  e.approve(denyId, denyRow.approvals[0].id, false);
  await read(e, denyId, 'succeeded');
  assert.deepEqual(outcome, { outcome: { outcome: 'selected', optionId: 'no' } });

  let called = false;
  const aborted = AbortSignal.abort();
  assert.deepEqual(
    await permission(
      { signal: aborted, approve: async () => ((called = true), false) },
      { params, signal: new AbortController().signal }
    ),
    { outcome: { outcome: 'cancelled' } }
  );
  assert.deepEqual(
    await permission(
      { signal: new AbortController().signal, approve: async () => ((called = true), false) },
      { params, signal: aborted }
    ),
    { outcome: { outcome: 'cancelled' } }
  );
  assert.equal(called, false);
});

test('worktree edit policies switch only the Antigravity session and preserve model selection', async (t) => {
  const e = setup(t, 'modes');
  for (const [permission, expected] of [
    ['default', 'default'], ['accept-edits', 'accept-edits'], ['edit-test', 'auto'],
  ]) {
    const id = await e.start({ ...plan, workspace: 'worktree', permission, model: 'm2' });
    const row = await read(e, id, 'succeeded');
    assert.equal(row.output, expected + ' reply m2 ' + plan.prompt);
    assert.equal(row.permission, permission);
  }
});
test('unavailable or unconfirmed ACP modes fail before sending the task', async (t) => {
  for (const mode of ['simple', 'unchanged-mode']) {
    const e = setup(t, mode);
    const id = await e.start({ ...plan, workspace: 'worktree', permission: 'edit-test' });
    const row = await read(e, id, 'failed');
    assert.equal(row.output, '');
    assert.match(row.error, /配置/);
  }
});

test('ACP effort options follow the chosen model and are validated at execution', async t => {
  const engine = setup(t, 'efforts');
  const provider = engine.config.providers.get('antigravity');
  const probe = await runAcp({provider, model:'m2', cwd:process.cwd(),
    signal:AbortSignal.timeout(7000), event(){}}, {probe:true});
  assert.deepEqual(probe.efforts, ['low','high']);
  await read(engine, await engine.start({...plan,model:'m2',effort:'high'}), 'succeeded');
  const bad = await read(engine, await engine.start({...plan,model:'m1',effort:'high'}), 'failed');
  assert.match(bad.error, /high/);
});
