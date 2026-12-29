import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { Engine } from '../src/engine.js';
import { runCodex } from '../src/codex.js';

function fixture(prompt, workspace = 'project', signal = AbortSignal.timeout(5000), permission) {
  let text = '';
  const args = [fileURLToPath(new URL('./fixtures/codex.mjs', import.meta.url))];
  const run = runCodex({
    provider: { command: process.execPath, args },
    cwd: process.cwd(),
    signal,
    model: 'fixture',
    workspace,
    permission,
    prompt,
    session: (id) => assert.equal(id, 'hidden-id'),
    write: (s) => (text += s),
    event: (_, detail) => assert.doesNotMatch(detail, /HIDDEN/),
  });
  return run.then(() => text);
}

test('Codex adapter passes text over stdin, streams public events and scopes writes', async () => {
  for (const workspace of ['project', 'scratch', 'worktree']) {
    const text = (workspace === 'project' ? 'read' : 'edit') + ' 你好\n"$foo" & echo text | 🐝';
    assert.equal(await fixture(text, workspace), text);
  }
});
test('Codex ignores non-object JSONL values including null', async () => {
  assert.equal(await fixture('non-object-jsonl'), 'non-object-jsonl');
});
test('Codex accepts an ordinary answer without tools', async () => {
  assert.equal(await fixture('no-tools'), 'no-tools');
});
test('Codex rejects completed turns when all tools failed', async () => {
  for (const prompt of [
    'failed-command',
    'nonzero-command',
    'failed-tools',
    'failed-mcp',
    'failed-then-started',
  ]) {
    await assert.rejects(
      fixture(prompt),
      (e) => /未验证/.test(e.message) && !/HIDDEN/.test(e.message),
      prompt
    );
  }
});
test('Codex accepts recovery after a failed tool', async () => {
  assert.equal(await fixture('recovered-command'), 'recovered-command');
  assert.equal(await fixture('recovered-tool'), 'recovered-tool');
});
test('Codex accepts a successful tool followed by a failed tool', async () => {
  assert.equal(await fixture('partial-failure'), 'partial-failure');
});
test('Codex rejects an incomplete turn and redacts errors', async () => {
  await assert.rejects(fixture('incomplete'), /未返回完整/);
  await assert.rejects(fixture('fail'), (e) => /Failure/.test(e.message) && !/REDACT/.test(e.message));
});
test('Codex cancellation stops a hanging process', { timeout: 8000 }, async () => {
  await assert.rejects(fixture('hang', 'project', AbortSignal.timeout(400)), { name: 'TimeoutError' });
});

test('all failed commands block the parent and preserve the child response for inspection', async (t) => {
  const p = {
    id: 'codex', name: 'Codex', available: true, kind: 'codex',
    command: process.execPath, args: [fileURLToPath(new URL('./fixtures/codex.mjs', import.meta.url))],
  };
  const e = new Engine({
    providers: new Map([[p.id, p]]), demo: true, project: process.cwd(), timeoutMs: 5000, limit: 2,
  });
  t.after(() => e.stop());
  const job = { provider: 'codex', model: 'fixture', title: 'check', prompt: 'failed-command' };
  const root = await e.start({ ...job, prompt: 'summary', children: [job] });
  await e.wait(root, 6000);
  const [parent, child] = e.tree(e.get(root));
  assert.equal(child.status, 'failed');
  assert.match(child.error, /未验证/);
  assert.match(child.output, /无法完成审查/);
  assert.equal(parent.status, 'blocked');
  assert.equal(parent.attempt, 0);
});

test('worktree read-only override keeps the CLI sandbox and detaches parent runtime IPC', async (t) => {
  const key = 'CODEX_APP_RUNTIME_CLI_PATH';
  const old = process.env[key];
  process.env[key] = 'fixture-parent';
  t.after(() => {
    if (old == null) delete process.env[key];
    else process.env[key] = old;
  });
  assert.equal(await fixture('restricted', 'worktree', undefined, 'read-only'), 'restricted');
  assert.equal(await fixture('edit checked', 'worktree', undefined, 'edit-test'), 'edit checked');
  assert.equal(process.env[key], 'fixture-parent');
});
