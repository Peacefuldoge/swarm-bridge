import assert from 'node:assert/strict';
import { text } from 'node:stream/consumers';

const args = process.argv.slice(2);
const prompt = await text(process.stdin);
assert.equal(args.at(-1), '-');
assert.deepEqual(args.slice(0, 3), ['-a', 'never', 'exec']);
if (process.platform === 'win32') assert.ok(args.includes('windows.sandbox="elevated"'));
assert.equal(process.env.CODEX_APP_RUNTIME_CLI_PATH, undefined);
assert.equal(process.env.CODEX_MCP_PARENT_PID, undefined);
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
const tool = (type, fields = {}) =>
  emit({ type: 'item.completed', item: { type, aggregated_output: 'HIDDEN', ...fields } });
const failedCommand = () => tool('command_execution', { status: 'failed', exit_code: 1 });
const successfulCommand = () => tool('command_execution', { status: 'completed', exit_code: 0 });
switch (prompt) {
  case 'non-object-jsonl':
    for (const value of [null, false, true, 0, 42, 'hello', [], [null]]) emit(value);
    break;
  case 'no-tools':
    break;
  case 'failed-command':
    failedCommand();
    break;
  case 'nonzero-command':
    tool('command_execution', { status: 'completed', exit_code: 1 });
    break;
  case 'failed-tools':
    failedCommand();
    tool('file_change', { status: 'failed' });
    tool('web_search', { status: 'failed' });
    break;
  case 'failed-mcp':
    tool('mcp_tool_call', { status: 'failed', error: { message: 'HIDDEN' } });
    break;
  case 'failed-then-started':
    failedCommand();
    emit({ type: 'item.started', item: { type: 'command_execution' } });
    break;
  case 'recovered-command':
    failedCommand();
    successfulCommand();
    break;
  case 'recovered-tool':
    failedCommand();
    tool('mcp_tool_call', { status: 'completed' });
    break;
  case 'partial-failure':
    successfulCommand();
    failedCommand();
    break;
  default:
    tool('command_execution');
}
if (prompt === 'fail') {
  emit({ type: 'turn.failed', error: { message: 'Failure token=REDACT' } });
  process.exitCode = 1;
} else if (prompt === 'hang') setInterval(() => {}, 10000);
else {
  const answer = prompt === 'failed-command' ? '无法读取项目文件，无法完成审查。' : prompt;
  emit({ type: 'item.completed', item: { type: 'agent_message', text: answer } });
  if (prompt !== 'incomplete') emit({ type: 'turn.completed' });
}
