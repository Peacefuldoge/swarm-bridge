// Independent ACP JSON-RPC peer. No SDK imports, file access or model calls.
import { createInterface } from 'node:readline';
const mode = process.argv[2] || 'simple';
const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\n');
const sessionId = 'fixture-01';
const update = (u, sid = sessionId) =>
  send({ method: 'session/update', params: { sessionId: sid, update: u } });
const write = (text, type = 'agent_message_chunk', sid) =>
  update({ sessionUpdate: type, content: { type: 'text', text } }, sid);
let promptId;
let model = 'm1';
let permissions;
const config = () => [
  {
    id: 'model',
    category: 'model',
    name: 'Model',
    type: 'select',
    currentValue: model,
    options: [
      { value: 'm1', name: 'One' },
      { value: 'm2', name: 'Two' },
    ],
  },
];
for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  const { method, id, params, result } = JSON.parse(line);
  const ok = (result) => send({ id, result });
  const fail = (code, message) => send({ id, error: { code, message } });
  if (method === 'initialize') {
    if (params.protocolVersion !== 1 || params.clientCapabilities.fs || params.clientCapabilities.terminal)
      fail(-32602, 'Unexpected capability');
    else
      ok({
        protocolVersion: 1,
        agentCapabilities: { sessionCapabilities: { close: {} } },
        agentInfo: { name: 'Offline ACP', version: '1' },
      });
  } else if (method === 'session/new') {
    if (!params.cwd || params.mcpServers.length) fail(-32602, 'workspace');
    else if (mode === 'auth') fail(-32000, 'Authentication required');
    else {
      ok({ sessionId, configOptions: config() });
      update({
        sessionUpdate: 'available_commands_update',
        availableCommands: mode === 'noswarm' ? [] : [{ name: 'swarm', description: 'Native team' }],
      });
    }
  } else if (method === 'session/set_config_option') {
    model = params.value;
    ok({ configOptions: config() });
  } else if (method === 'session/prompt') {
    const text = params.prompt[0].text;
    promptId = id;
    write('NEVER_FORWARD_THOUGHT', 'agent_thought_chunk');
    write('OTHER_SESSION', 'agent_message_chunk', 'foreign');
    update({
      sessionUpdate: 'tool_call',
      toolCallId: 'x',
      kind: 'read',
      title: 'Inspect fixture',
      status: 'in_progress',
      rawInput: { data: 'HIDDEN_RAW' },
    });
    update({ sessionUpdate: 'tool_call_update', toolCallId: 'x', status: 'completed' });
    if (mode === 'permission') {
      permissions = [
        { optionId: 'forever', kind: 'allow_always', name: 'Always' },
        { optionId: 'no', kind: 'reject_once', name: 'No' },
      ];
      if (text !== 'permanent') permissions.push({ optionId: 'yes', kind: 'allow_once', name: 'Once' });
      send({
        method: 'session/request_permission',
        id: 700,
        params: {
          sessionId,
          options: permissions,
          toolCall: { toolCallId: 'x', title: 'Confirm', rawInput: { command: 'demo', other: 'HIDDEN_RAW' } },
        },
      });
    } else if (mode === 'hang') {
      write('Waiting');
    } else if (mode === 'shutdown') {
      process.exit(4);
    } else {
      write('reply ' + model + ' ');
      write(text);
      ok({ stopReason: mode === 'refusal' ? 'refusal' : 'end_turn' });
    }
  } else if (id === 700) {
    write('selected ' + result.outcome.optionId);
    send({ id: promptId, result: { stopReason: 'end_turn' } });
  } else if (method === 'session/cancel') {
    if (!permissions) send({ id: promptId, result: { stopReason: 'cancelled' } });
  } else if (method === 'session/close') {
    ok({});
  } else fail(-32601, 'Unknown method');
}
