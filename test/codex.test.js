import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { runCodex } from '../src/codex.js';

function fixture(prompt, workspace = 'project', signal = AbortSignal.timeout(5000)) {
  let text = '';
  const args = [fileURLToPath(new URL('./fixtures/codex.mjs', import.meta.url))];
  const run = runCodex({
    provider: { command: process.execPath, args },
    cwd: process.cwd(),
    signal,
    model: 'fixture',
    workspace,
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
test('Codex rejects an incomplete turn and redacts errors', async () => {
  await assert.rejects(fixture('incomplete'), /未返回完整/);
  await assert.rejects(fixture('fail'), (e) => /Failure/.test(e.message) && !/REDACT/.test(e.message));
});
test('Codex cancellation stops a hanging process', { timeout: 8000 }, async () => {
  await assert.rejects(fixture('hang', 'project', AbortSignal.timeout(400)), { name: 'TimeoutError' });
});
