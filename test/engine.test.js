import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { execFileSync } from 'node:child_process';
import { basename, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { Engine } from '../src/engine.js';
import { locate } from '../src/config.js';

const job = (title, provider = 'codex') => ({ title, provider, prompt: title });
const group = (title, ...children) => ({ title, children });

// No account lookup, subprocess agents, or SDK network transport in these tests.
function engine(t, run, config = {}) {
  const providers = new Map(
    ['codex', 'antigravity', 'external'].map((id) => [
      id,
      { id, name: id, kind: id === 'codex' ? 'codex' : 'acp', available: true },
    ])
  );
  const e = new Engine(
    { project: tmpdir(), providers, demo: true, limit: 3, timeoutMs: 10000, ...config },
    run
  );
  t.after(() => e.stop());
  return e;
}

async function expectStatus(e, id, expected, timeout = 4000) {
  await e.wait(id, timeout);
  const task = e.get(id);
  assert.equal(
    task.status,
    expected,
    e
      .tree(task)
      .map((x) => x.error)
      .filter(Boolean)
      .join('\n')
  );
  return task;
}

test('the shared limit permits overlap and a parent only runs after its last child', async (t) => {
  const gates = new Map(['A', 'B', 'C'].map((title) => [title, Promise.withResolvers()]));
  const calls = [];
  let count = 0,
    peak = 0;
  const e = engine(
    t,
    async ({ prompt, provider, signal, write }) => {
      calls.push([provider.id, prompt]);
      peak = Math.max(peak, ++count);
      const gate = gates.get(prompt);
      if (gate) {
        signal.addEventListener('abort', () => gate.resolve(), { once: true });
        await gate.promise;
      }
      write(gate ? 'result ' + prompt : 'summary');
      count--;
    },
    { limit: 2 }
  );
  const root = await e.start({
    ...job('join', 'antigravity'),
    children: [job('A'), job('B', 'external'), job('C', 'antigravity')],
  });
  const [a, b, c] = e.children(e.get(root));
  assert.deepEqual(calls, [
    ['codex', 'A'],
    ['external', 'B'],
  ]);
  assert.equal(c.status, 'queued');
  gates.get('B').resolve();
  await expectStatus(e, b.id, 'succeeded');
  assert.deepEqual(calls[2], ['antigravity', 'C']);
  gates.get('C').resolve();
  await expectStatus(e, c.id, 'succeeded');
  assert.equal(e.get(root).status, 'waiting');
  assert.equal(a.status, 'running');
  gates.get('A').resolve();
  const result = await expectStatus(e, root, 'succeeded');
  assert.equal(peak, 2);
  assert.equal(calls.length, 4);
  assert.equal(calls[3][0], 'antigravity');
  const data = JSON.parse(calls[3][1].split('\n').at(-1));
  assert.deepEqual(
    data.map((x) => [x.id, x.result]),
    [
      [a.id, 'result A'],
      [b.id, 'result B'],
      [c.id, 'result C'],
    ]
  );
  assert.equal(result.output, 'summary');
  for (const child of [a, b, c]) {
    assert.equal(child.parentId, root);
    assert.equal(child.events.filter((ev) => ev.kind === 'handoff').length, 1);
  }
  assert.equal(e.active.size, 0);
});

test('a failed descendant blocks synthesis, retry reuses the successful sibling at limit one', async (t) => {
  const calls = [];
  let firstAttempt;
  const e = engine(
    t,
    async (ctx) => {
      const name = ctx.prompt.split('\n')[0];
      calls.push(name);
      if (name === 'flaky' && !firstAttempt) {
        firstAttempt = ctx;
        ctx.write('incomplete');
        ctx.session('old-session', 'old-model');
        throw new Error('temporary failure');
      }
      ctx.write(name + ' completed');
    },
    { limit: 1 }
  );
  const root = await e.start({
    ...job('join'),
    children: [group('stage', group('pair', job('stable'), job('flaky', 'external')))],
  });
  const result = await expectStatus(e, root, 'blocked');
  const [, stage, pair, stable, flaky] = e.tree(result);
  assert.deepEqual([stage.status, pair.status, flaky.status], ['blocked', 'blocked', 'failed']);
  assert.deepEqual(calls, ['stable', 'flaky']);
  assert.throws(() => e.retry(stable.id));
  assert.ok(!stable.events.some((x) => x.kind === 'handoff'));
  e.retry(flaky.id);
  firstAttempt.write('late data');
  firstAttempt.session('late-session', 'late-model');
  assert.equal(await firstAttempt.approve({ canAllow: true }), false);
  await expectStatus(e, root, 'succeeded');
  assert.deepEqual(calls, ['stable', 'flaky', 'flaky', 'join']);
  assert.deepEqual([stable.attempt, flaky.attempt, result.attempt], [1, 2, 1]);
  assert.equal(flaky.output, 'flaky completed');
  assert.equal(flaky.sessionId, undefined);
  assert.equal(flaky.activeModel, undefined);
  assert.ok(e.tree(result).every((n) => n.status === 'succeeded' && !n.error));
});

test('group JSON stays parseable when all twelve child results require escaping and truncation', async (t) => {
  const e = engine(t, async (ctx) => ctx.write('x"\n'.repeat(2000)));
  const leaves = Array.from({ length: 12 }, (_, i) => job('worker ' + i));
  const root = await e.start(group('batch', ...leaves));
  const result = await expectStatus(e, root, 'succeeded');
  assert.ok(result.output.length <= 64000);
  assert.equal(result.truncated, true);
  for (const output of [result.output, e.snapshot().tasks.find((n) => n.id === root).output]) {
    const records = JSON.parse(output);
    assert.deepEqual(
      records.map((x) => x.title),
      leaves.map((x) => x.title)
    );
    assert.ok(records.every((x) => x.result.startsWith('x"\n') && x.result.includes('截断')));
  }
});

test('handoff redaction protects the parent prompt as well as the UI snapshot', async (t) => {
  let parentInput;
  const e = engine(t, async (ctx) => {
    if (ctx.provider.id === 'codex') {
      ctx.session('internal-id', 'example-model');
      ctx.write('report token=fake_data_for_test');
    } else parentInput = ctx.prompt;
  });
  const root = await e.start({ ...job('synthesize', 'antigravity'), children: [job('check')] });
  await expectStatus(e, root, 'succeeded');
  assert.match(parentInput, /report/);
  assert.doesNotMatch(JSON.stringify(e.snapshot()), /fake_data_for_test|internal-id/);
  assert.doesNotMatch(parentInput, /fake_data_for_test|internal-id/);
});

test('cancelling a branch stops its queued and running children, then retry leaves the sibling intact', async (t) => {
  const calls = [];
  const e = engine(
    t,
    async (ctx) => {
      calls.push(ctx.prompt);
      if (calls.length === 1) {
        await once(ctx.signal, 'abort');
        ctx.write('late');
      } else ctx.write('ok');
    },
    { limit: 1 }
  );
  const root = await e.start(group('all', group('branch', job('live'), job('pending')), job('other')));
  const [, branch, live, pending, other] = e.tree(e.get(root));
  e.cancel(branch.id);
  assert.equal(pending.status, 'cancelled');
  assert.throws(() => e.retry(pending.id));
  await expectStatus(e, root, 'blocked');
  assert.equal(live.output, '');
  assert.deepEqual([branch.status, live.status, other.status], ['cancelled', 'cancelled', 'succeeded']);
  assert.deepEqual(calls, ['live', 'other']);
  e.retry(root);
  await expectStatus(e, root, 'succeeded');
  assert.deepEqual(calls, ['live', 'other', 'live', 'pending']);
  assert.deepEqual([live.attempt, pending.attempt, other.attempt], [2, 1, 1]);
});

test('a timeout fails the leaf and frees the only slot, without accepting late writes', async (t) => {
  let reason;
  const e = engine(
    t,
    async (ctx) => {
      if (ctx.prompt === 'slow') {
        await once(ctx.signal, 'abort');
        reason = ctx.signal.reason;
      }
      ctx.write('returned');
    },
    { limit: 1, timeoutMs: 30 }
  );
  const root = await e.start(group('batch', job('slow'), job('next')));
  const [slow, next] = e.children(await expectStatus(e, root, 'blocked'));
  assert.equal(slow.status, 'failed');
  assert.match(slow.error, /超时/);
  assert.equal(reason.message, slow.error);
  assert.equal(slow.output, '');
  assert.equal(next.output, 'returned');
  assert.equal(e.active.size, 0);
});

test('one-time permissions are scoped, expire on withdrawal, and cannot be replayed', async (t) => {
  const remote = new AbortController();
  const ready = Promise.withResolvers();
  let replies;
  const e = engine(t, async ({ approve }) => {
    await ready.promise;
    replies = await Promise.all([
      approve({ title: 'read', canAllow: true }),
      approve({ title: 'withdrawn', canAllow: true }, remote.signal),
      approve({ title: 'deny only', canAllow: false }),
    ]);
  });
  const root = await e.start(group('batch', job('permissions', 'external')));
  const [leaf] = e.children(e.get(root));
  const waiting = e.wait(root, 4000);
  ready.resolve();
  await waiting;
  assert.equal(leaf.status, 'approval');
  assert.equal(e.listenerCount('change'), 0);
  const [read, withdrawn, denied] = leaf.approvals;
  assert.throws(() => e.approve(root, read.id, true));
  e.approve(leaf.id, read.id, true);
  assert.throws(() => e.approve(leaf.id, read.id, true));
  remote.abort();
  assert.match(leaf.events.at(-1).text, /撤回/);
  assert.throws(() => e.approve(leaf.id, withdrawn.id, true));
  assert.throws(() => e.approve(leaf.id, denied.id, true));
  assert.deepEqual(leaf.approvals, [denied]);
  e.approve(leaf.id, denied.id, false);
  await expectStatus(e, root, 'succeeded');
  assert.deepEqual(replies, [true, false, false]);
  assert.deepEqual(leaf.approvals, []);
});

test('an unanswered permission is automatically denied at two minutes', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let decision;
  const e = engine(
    t,
    async (ctx) => {
      decision = await ctx.approve({ title: 'read', canAllow: true });
    },
    { timeoutMs: 180000 }
  );
  const id = await e.start(job('request', 'external'));
  const [request] = e.get(id).approvals;
  t.mock.timers.tick(119999);
  assert.equal(e.get(id).status, 'approval');
  t.mock.timers.tick(1);
  assert.throws(() => e.approve(id, request.id, true));
  await expectStatus(e, id, 'succeeded');
  assert.equal(decision, false);
  assert.ok(e.get(id).events.some((event) => /审批超时/.test(event.text)));
  assert.deepEqual(e.get(id).approvals, []);
});

test('aborting one long poll detaches its listener without cancelling the running task', async (t) => {
  const gate = Promise.withResolvers();
  const e = engine(t, async (ctx) => {
    ctx.signal.addEventListener('abort', () => gate.resolve(), { once: true });
    await gate.promise;
    ctx.write('finished');
  });
  const id = await e.start(job('poll'));
  const client = new AbortController();
  const wait = e.wait(id, 4000, client.signal);
  const other = e.wait(id, 4000);
  assert.equal(e.listenerCount('change'), 2);
  client.abort();
  await wait;
  assert.equal(e.listenerCount('change'), 1);
  assert.equal(e.get(id).status, 'running');
  gate.resolve();
  await other;
  assert.equal(e.listenerCount('change'), 0);
  assert.equal(e.get(id).output, 'finished');
});

test('swarm review resumes after an overlapping permission and ends only on explicit confirmation', async (t) => {
  const messages = [];
  const e = engine(t, async (ctx) => {
    const review = ctx.review();
    const allowed = await ctx.approve({ title: 'tool', canAllow: true });
    if (!allowed) throw new Error('expected allow once');
    messages.push(await review);
    if (messages[0]) messages.push(await ctx.review());
    ctx.write('final');
  });
  const root = await e.start(group('batch', { ...job('coordinate', 'antigravity'), swarm: true }));
  const [leaf] = e.children(e.get(root));
  assert.equal(leaf.status, 'approval');
  assert.throws(() => e.reply(leaf.id, null));
  e.approve(leaf.id, leaf.approvals[0].id, true);
  assert.equal(leaf.status, 'review');
  for (const invalid of [' ', '  /swarm nested']) assert.throws(() => e.reply(leaf.id, invalid));
  e.reply(leaf.id, ' check again ');
  await e.wait(root, 4000);
  assert.equal(leaf.status, 'review');
  assert.equal(e.get(root).status, 'waiting');
  assert.deepEqual(messages, ['check again']);
  e.reply(leaf.id, null);
  await expectStatus(e, root, 'succeeded');
  assert.deepEqual(messages, ['check again', null]);
  assert.equal(leaf.output, 'final');
  assert.throws(() => e.reply(leaf.id, null));
});

test('shutdown cancels every root, invalidates approvals and releases a swarm reviewer', async (t) => {
  const replies = [];
  const e = engine(
    t,
    async (ctx) => {
      if (ctx.swarm) replies.push(await ctx.review());
      else replies.push(await ctx.approve({ title: 'tool', canAllow: true }));
    },
    { limit: 2 }
  );
  const root = await e.start(
    group('batch', job('permission', 'external'), { ...job('coordinator', 'antigravity'), swarm: true })
  );
  const [permission, reviewer] = e.children(e.get(root));
  const [pending] = permission.approvals;
  const other = await e.start(job('queued'));
  assert.equal(e.get(other).status, 'queued');
  await e.stop();
  assert.ok(e.snapshot().tasks.every((x) => x.status === 'cancelled' && !x.approvals.length));
  assert.equal(e.active.size, 0);
  assert.deepEqual(new Set(replies), new Set([false, null]));
  assert.throws(() => e.approve(permission.id, pending.id, true));
  assert.throws(() => e.reply(reviewer.id, null));
  assert.throws(() => e.retry(root));
  await assert.rejects(e.start(job('too late')));
});

test('invalid plans fail atomically even when the first child is valid', async (t) => {
  let calls = 0;
  const e = engine(t, async () => {
    calls++;
  });
  const leaves = (n) => Array.from({ length: n }, (_, i) => job('leaf ' + i));
  for (const plan of [
    group('bad provider', job('first'), job('missing', 'unknown')),
    group('bad prompt', job('first'), { ...job('empty'), prompt: ' ' }),
    group('bad option', job('first'), { ...job('unexpected'), command: 'unused' }),
    group('bad swarm', job('first'), { ...job('wrong agent'), swarm: true }),
    group('slash command', job('first'), job(' /swarm invalid', 'antigravity')),
    group('root', group('two', group('three', group('four', job('five'))))),
    group('too many siblings', ...leaves(13)),
    group('25 nodes', group('left', ...leaves(11)), group('right', ...leaves(11))),
  ])
    await assert.rejects(e.start(plan));
  assert.equal(calls, 0);
  assert.equal(e.snapshot().tasks.length, 0);
  assert.equal(e.version, 0);
  const root = await e.start(group('24 nodes', group('left', ...leaves(11)), group('right', ...leaves(10))));
  await expectStatus(e, root, 'succeeded');
  assert.equal(calls, 21);
  assert.equal(e.snapshot().tasks.length, 24);
});

function temporaryProject(t) {
  const temp = realpathSync(tmpdir());
  const dir = mkdtempSync(join(temp, 'verify-swarm-'));
  const project = join(dir, 'sample project');
  mkdirSync(project);
  t.after(() => {
    const target = realpathSync(dir);
    assert.equal(dirname(target), temp);
    assert.match(basename(target), /^verify-swarm-[a-zA-Z0-9]{6}$/);
    assert.equal(target, dir);
    rmSync(target, { recursive: true, maxRetries: 4 });
  });
  return project;
}

test('outside a Git root explicit isolation fails atomically and only read-only workers can share', async (t) => {
  const project = temporaryProject(t);
  const gate = Promise.withResolvers();
  const calls = [];
  const e = engine(
    t,
    async (ctx) => {
      calls.push(ctx.prompt);
      ctx.signal.addEventListener('abort', () => gate.resolve(), { once: true });
      await gate.promise;
    },
    { demo: false, project }
  );
  await assert.rejects(e.start(group('batch', job('valid'), { ...job('isolated'), workspace: 'worktree' })));
  assert.equal(e.snapshot().tasks.length, 0);
  const root = await e.start(group('batch', job('A'), job('B', 'external'), job('C')));
  assert.deepEqual(calls, ['A', 'C']);
  gate.resolve();
  await expectStatus(e, root, 'succeeded');
  assert.deepEqual(calls, ['A', 'C', 'B']);
  assert.ok(e.children(e.get(root)).every((x) => x.cwd === project && x.workspace === 'project'));
});

const git = locate('git');
test(
  'parallel ACP worktrees start at HEAD and keep sibling and uncommitted project edits separate',
  { skip: !git && 'requires Git' },
  async (t) => {
    const project = temporaryProject(t);
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
    env.GIT_CONFIG_NOSYSTEM = '1';
    env.GIT_CONFIG_GLOBAL = join(dirname(project), 'empty-config');
    const runGit = (args, input) =>
      execFileSync(git, ['-c', 'core.hooksPath=', ...args], {
        cwd: project,
        env,
        input,
        windowsHide: true,
        timeout: 15000,
        encoding: 'utf8',
      }).trim();
    runGit(['init', '-q', '--initial-branch=main']);
    // One deterministic fixture commit, imported only in the empty temporary repository.
    runGit(
      ['fast-import', '--quiet'],
      [
        'commit refs/heads/main',
        'committer Fixture <fixture@example.invalid> 1234567890 +0000',
        'data 4',
        'seed',
        'M 100644 inline seed.txt',
        'data 4',
        'base',
        '',
        '',
      ].join('\n')
    );
    const head = runGit(['rev-parse', 'HEAD']);
    runGit(['checkout', '-q', 'HEAD', '--', 'seed.txt']);
    const seed = (cwd) => join(cwd, 'seed.txt');
    writeFileSync(seed(project), 'uncommitted');
    const overlap = Promise.withResolvers();
    const started = new Set();
    const e = engine(
      t,
      async (ctx) => {
        const cwd = realpathSync(ctx.cwd);
        assert.equal(dirname(cwd), dirname(project));
        assert.notEqual(cwd, project);
        assert.equal(readFileSync(seed(cwd), 'utf8'), 'base');
        writeFileSync(seed(cwd), ctx.prompt);
        started.add(cwd);
        if (started.size === 2) overlap.resolve();
        ctx.signal.addEventListener('abort', () => overlap.resolve(), { once: true });
        await overlap.promise;
        ctx.write(readFileSync(seed(cwd), 'utf8'));
      },
      { demo: false, project, limit: 2, timeoutMs: 30000 }
    );
    const root = await e.start(group('compare', job('left', 'antigravity'), job('right', 'external')));
    const result = await expectStatus(e, root, 'succeeded', 35000);
    assert.equal(started.size, 2);
    const data = JSON.parse(result.output);
    assert.deepEqual(
      data.map((x) => x.result),
      ['left', 'right']
    );
    for (const worker of data) {
      assert.equal(worker.branch, 'swarm/' + worker.id);
      assert.ok(started.has(worker.worktree));
      assert.equal(runGit(['rev-parse', worker.branch]), head);
      assert.equal(readFileSync(seed(worker.worktree), 'utf8'), worker.title);
    }
    assert.equal(runGit(['branch', '--show-current']), 'main');
    assert.equal(runGit(['rev-parse', 'HEAD']), head);
    assert.equal(readFileSync(seed(project), 'utf8'), 'uncommitted');
  }
);

test('group snapshots redact quoted tokens without breaking escaped JSON', async (t) => {
  const e = engine(t, async (ctx) => ctx.write('token="dummy"'));
  const id = await e.start(group('group', job('leaf')));
  const task = await expectStatus(e, id, 'succeeded');
  const output = e.snapshot().tasks.find((n) => n.id === id).output;
  assert.equal(output, task.output);
  assert.equal(JSON.parse(output)[0].result, 'token="[hidden]"');
  assert.doesNotMatch(output, /dummy/);
});

test('nested reports preserve every leaf and budget escaped content before handoff', async (t) => {
  let prompt;
  const e = engine(t, async (ctx) => {
    if (ctx.provider.id === 'antigravity') prompt = ctx.prompt;
    else ctx.write(ctx.prompt === 'short' ? 'token="dummy" FINAL' : '"\n'.repeat(4000));
  });
  const long = Array.from({ length: 11 }, (_, i) => job('long' + i));
  const id = await e.start({
    ...job('summarize', 'antigravity'),
    children: [group('outer', group('inner', ...long, job('short')))],
  });
  await expectStatus(e, id, 'succeeded');
  const data = prompt.split('\n').at(-1);
  assert.ok(data.length <= 24000);
  const [outer] = JSON.parse(data);
  assert.equal(outer.truncated, true);
  const reports = outer.children[0].children;
  assert.equal(reports.length, 12);
  assert.ok(reports[0].truncated);
  assert.equal(reports.at(-1).result, 'token="[hidden]" FINAL');
  assert.doesNotMatch(JSON.stringify(e.snapshot()), /dummy/);
});

test('worktree permissions reject unsupported providers and implicit or shared paths atomically', async (t) => {
  const e = engine(t, async () => assert.fail('invalid plan dispatched'));
  const task = { ...job('edit', 'antigravity'), workspace: 'worktree', permission: 'edit-test' };
  for (const patch of [
    { workspace: 'project' }, { workspace: 'scratch' }, { workspace: 'auto' },
    { provider: 'external' }, { permission: 'read-only' },
    { permission: 'accept-edits', provider: 'codex' }, { permission: 'unrestricted' },
  ]) {
    await assert.rejects(e.start(group('batch', job('first'), { ...task, ...patch })));
    assert.equal(e.tasks.size, 0);
  }
});

test('a retained worktree must still point to its original branch before retry', { skip: !git }, async (t) => {
  const project = temporaryProject(t);
  const exec = (cwd, ...args) => execFileSync(git, ['-c', 'core.hooksPath=', ...args],
    { cwd, windowsHide: true, stdio: 'pipe', timeout: 12000 });
  exec(project, 'init', '-q', '--initial-branch=main');
  exec(project, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'commit.gpgSign=false', 'commit', '--allow-empty', '-m', 'seed');
  let calls = 0;
  const e = engine(t, async (ctx) => {
    calls++;
    assert.equal(ctx.permission, 'edit-test');
    throw new Error('retry me');
  }, { project, demo: false, timeoutMs: 20000 });
  const id = await e.start({ ...job('write'), workspace: 'worktree', permission: 'edit-test' });
  const task = await expectStatus(e, id, 'failed', 25000);
  assert.equal(task.error, 'retry me');
  exec(task.cwd, 'switch', '-c', 'unrelated');
  e.retry(id);
  await expectStatus(e, id, 'failed', 25000);
  assert.match(task.error, /工作树位置或分支已改变/);
  assert.equal(calls, 1);
});
