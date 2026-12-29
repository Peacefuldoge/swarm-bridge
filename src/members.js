import { scrub } from './process.js';

// Antigravity emits tool_call and tool_call_update, sometimes splitting the
// name, arguments and outcome. Keep only lifecycle fields, never the brief.
export function observeMember(ctx, state, update) {
  if (!ctx.swarm || ctx.provider.id !== 'antigravity' || !ctx.member) return;
  const { toolCallId: id, status } = update;
  if (!id) return;
  const calls = (state.memberCalls ??= new Map());
  const prev = calls.get(id);
  if (prev?.finished) return;
  if (!prev && calls.size >= 256) return;
  const tool = update.title || update.name;
  if (tool && !/^(?:Run )?swarm$/i.test(tool) && update.name !== 'swarm') return;
  if (!tool && !prev) return;
  const input = update.rawInput ?? update.args;
  const action = input?.action ?? prev?.action;
  const name = input?.name ?? prev?.name;
  if (action && !['add', 'kill'].includes(action)) return;
  if (name != null && (typeof name !== 'string' || !/^[\p{L}\p{N}_-]{1,64}$/u.test(name))) return;
  const finished = status === 'completed' || status === 'failed';
  calls.set(id, { action, name, finished });
  if (status !== 'completed' || !action || !name) return;
  ctx.member(action, name);
}

// Member labels are public on the read-only board. Use an opaque alias for
// token-like names. The session-local index keeps repeated names distinct.
export function memberLabel(name, index) {
  if (scrub(name) !== name || /token|password|secret|api[-_]?key|密钥|密码|口令|[A-Za-z0-9_-]{32,}/i.test(name))
    return '成员 ' + (index + 1);
  return name;
}
