import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { home } from '../src/config.js';
import { prepareSkill, register } from '../scripts/install-skill.js';

test('install into a fresh skills directory, repeat safely and keep local edits', (t) => {
  const skills = mkdtempSync(join(tmpdir(), 'bridge skills '));
  t.after(() => rmSync(skills, { recursive: true, force: true }));
  prepareSkill(skills)();
  prepareSkill(skills)();
  for (const file of ['SKILL.md', 'agents/openai.yaml']) {
    const src = join(home, 'skills', 'swarm-bridge', file);
    assert.deepEqual(readFileSync(join(skills, 'swarm-bridge', file)), readFileSync(src));
  }
  const file = join(skills, 'swarm-bridge', 'agents', 'openai.yaml');
  const receipt = join(skills, 'swarm-bridge', '.swarm-bridge-install.json');
  const old = JSON.parse(readFileSync(receipt, 'utf8'));
  const original = readFileSync(file);
  writeFileSync(file, 'earlier release');
  old['agents/openai.yaml'] = createHash('sha256').update('earlier release').digest('hex');
  writeFileSync(receipt, JSON.stringify(old));
  prepareSkill(skills)();
  assert.deepEqual(readFileSync(file), original);
  writeFileSync(file, 'custom');
  assert.throws(() => prepareSkill(skills), /备份/);
  assert.equal(readFileSync(file, 'utf8'), 'custom');
});

const providers = new Map([['codex', { command: process.execPath }], ['antigravity', {}]]);
test('fresh MCP registration uses absolute executables and inherits each project directory', () => {
  let registered, count = 0;
  function cli(exe, args) {
    assert.equal(exe, process.execPath);
    if (args[1] === 'list') return JSON.stringify(registered ? [registered] : []);
    count++;
    const node = realpathSync.native(process.execPath);
    assert.deepEqual(args, ['mcp', 'add', 'swarm-bridge', '--env', 'SWARM_CODEX=' + node,
      '--', node, join(home, 'bin', 'bridge.js'), 'mcp']);
    registered = { name: args[2], enabled: true, transport: { command: node, args: args.slice(-2) } };
  }
  register(providers, cli);
  register(providers, cli);
  assert.equal(count, 1);
});

test('installer does not overwrite a conflicting or disabled MCP entry', () => {
  for (const enabled of [true, false]) {
    const run = (_, args) => {
      assert.equal(args[1], 'list');
      return JSON.stringify([{ name: 'swarm-bridge', enabled, transport: { args: ['other.js'] } }]);
    };
    assert.throws(() => register(providers, run), /保留/);
  }
});
