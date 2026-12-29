import { createInterface } from 'node:readline';
import { win } from './config.js';
import { launch, scrub } from './process.js';

export async function runCodex(ctx) {
  const { signal, provider, cwd, workspace, model, prompt } = ctx;
  signal.throwIfAborted();
  const readOnly = workspace === 'project' || ctx.permission === 'read-only';
  const args = [
    '-a', 'never', // Non-interactive exec must fail closed outside the sandbox.
    'exec',
    '--json',
    '--ephemeral',
    '--color',
    'never',
    '--ignore-user-config',
    '--no-subagents',
    '--skip-git-repo-check',
    // --ignore-user-config also skips the Windows sandbox backend selection.
    ...(win ? ['-c', 'windows.sandbox="elevated"'] : []),
    '--sandbox',
    readOnly ? 'read-only' : 'workspace-write',
  ];
  if (ctx.effort) args.push('-c', 'model_reasoning_effort=' + JSON.stringify(ctx.effort));
  if (model) args.push('--model', model);
  // Pass task data on stdin, not on the process command line.
  ctx.event('progress', 'Codex 沙箱 · ' + (readOnly ? 'read-only' : 'workspace-write'));
  const child = launch(provider.command, [...(provider.args || []), ...args, '-'], cwd, {
    standaloneCodex: true,
  });
  const cancel = () => {
    void child.dispose(0);
  };
  signal.addEventListener('abort', cancel, { once: true });
  let failure,
    done = false,
    received = false,
    toolFailed = false,
    toolSucceeded = false;
  try {
    const lines = createInterface({ input: child.proc.stdout, crlfDelay: Infinity });
    child.proc.stdin.end(prompt);
    for await (const line of lines) {
      if (signal.aborted) break;
      if (!line.trim()) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (msg === null || typeof msg !== 'object' || Array.isArray(msg)) continue;
      if (msg.type === 'thread.started') ctx.session(msg.thread_id, model);
      if (msg.type === 'turn.started') ctx.event('progress', 'Codex 会话已启动');
      if (msg.type === 'turn.completed') done = true;
      if (msg.type === 'turn.failed') failure = msg.error?.message || 'Codex 执行失败';
      if (msg.type === 'error' && msg.message) failure = msg.message;
      const item = msg.item;
      if (msg.type === 'item.completed' && item?.type === 'agent_message' && item.text) {
        ctx.write((received ? '\n\n' : '') + item.text);
        received = true;
      } else if (
        item &&
        ['item.started', 'item.completed'].includes(msg.type) &&
        ['command_execution', 'file_change', 'mcp_tool_call', 'web_search'].includes(item.type)
      ) {
        if (msg.type === 'item.completed') {
          const hasExitCode =
            item.type === 'command_execution' && Number.isInteger(item.exit_code);
          if (
            ['failed', 'error', 'declined', 'cancelled', 'canceled'].includes(item.status) ||
            item.error ||
            (hasExitCode && item.exit_code !== 0)
          ) {
            toolFailed = true;
          } else if (
            ['completed', 'success', 'succeeded'].includes(item.status) ||
            (hasExitCode && item.exit_code === 0)
          ) toolSucceeded = true;
        }
        ctx.event(
          'tool',
          item.type + (msg.type === 'item.started' ? ' · 开始' : ' · ' + (item.status || '结束'))
        );
      }
    }
    const result = await child.closed;
    signal.throwIfAborted();
    if (result.failure) throw result.failure;
    if (result.code !== 0 || !done || !received)
      throw new Error(
        scrub(failure || child.diagnostic().trim().split('\n').at(-1) || 'Codex 未返回完整的结果', 700)
      );
    if (toolFailed && !toolSucceeded)
      throw new Error('Codex 工具执行失败，任务结果未验证');
  } finally {
    signal.removeEventListener('abort', cancel);
    await child.dispose();
  }
}
