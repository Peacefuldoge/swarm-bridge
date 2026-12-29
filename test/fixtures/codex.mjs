import assert from 'node:assert/strict';
import { text } from 'node:stream/consumers';

const args = process.argv.slice(2);
const prompt = await text(process.stdin);
assert.equal(args.at(-1), '-');
assert.ok(args.includes('--ignore-user-config'));
assert.ok(args.includes('--no-subagents'));
assert.equal(
  args[args.indexOf('--sandbox') + 1],
  prompt.startsWith('edit') ? 'workspace-write' : 'read-only'
);
assert.equal(args[args.indexOf('--model') + 1], 'fixture');
const emit = (msg) => console.log(JSON.stringify(msg));
emit({ type: 'thread.started', thread_id: 'hidden-id' });
emit({ type: 'turn.started' });
emit({ type: 'item.completed', item: { type: 'reasoning', text: 'HIDDEN' } });
emit({ type: 'item.completed', item: { type: 'command_execution', aggregated_output: 'HIDDEN' } });
if (prompt === 'fail') {
  emit({ type: 'turn.failed', error: { message: 'Failure token=REDACT' } });
  process.exitCode = 1;
} else if (prompt === 'hang') setInterval(() => {}, 10000);
else {
  emit({ type: 'item.completed', item: { type: 'agent_message', text: prompt } });
  if (prompt !== 'incomplete') emit({ type: 'turn.completed' });
}
