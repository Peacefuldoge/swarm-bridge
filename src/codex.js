import { createInterface } from 'node:readline';
import { launch, scrub } from './process.js';

export async function runCodex(ctx) {
  const { signal, provider, cwd, workspace, model, prompt } = ctx;
  signal.throwIfAborted();
  const args = [
    'exec',
    '--json',
    '--ephemeral',
    '--color',
    'never',
    '--ignore-user-config',
    '--no-subagents',
    '--skip-git-repo-check',
    '--sandbox',
    workspace === 'project' ? 'read-only' : 'workspace-write',
  ];
  if (model) args.push('--model', model);
  // Pass task data on stdin, not on the process command line.
  const child = launch(provider.command, [...(provider.args || []), ...args, '-'], cwd);
  const cancel = () => {
    void child.dispose(0);
  };
  signal.addEventListener('abort', cancel, { once: true });
  let failure,
    done = false,
    received = false;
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
  } finally {
    signal.removeEventListener('abort', cancel);
    await child.dispose();
  }
}
