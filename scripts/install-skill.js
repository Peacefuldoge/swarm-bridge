import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync,
  renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { home, settings } from '../src/config.js';
import { createPanel } from '../src/panel.js';

const name = 'swarm-bridge';
const sha = (data) => createHash('sha256').update(data).digest('hex');
const hashFile = (path) => sha(readFileSync(path));
const source = join(home, 'skills', name);
const files = ['SKILL.md', 'agents/openai.yaml'];
const receipt = '.swarm-bridge-install.json';

// Only update files from our previous installation. Never replace a hand-edited skill.
export function prepareSkill(skills) {
  const dest = join(skills, name);
  const previous = join(dest, receipt);
  const hashes = Object.fromEntries(files.map((file) => [file, hashFile(join(source, file))]));
  let changed = true;
  if (lstatSync(dest, { throwIfNoEntry: false })) {
    const conflict = () => new Error('已有同名技能或本地修改，请先备份并移走目录：' + dest);
    for (const path of [dest, join(dest, 'agents')])
      if (!lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) throw conflict();
    const saved = lstatSync(previous, { throwIfNoEntry: false });
    if (saved && !saved.isFile()) throw conflict();
    const old = saved ? JSON.parse(readFileSync(previous, 'utf8')) : {};
    changed = false;
    for (const file of files) {
      const path = join(dest, file);
      if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) throw conflict();
      const actual = hashFile(path);
      if (actual === hashes[file]) continue;
      if (actual !== old[file]) throw conflict();
      changed = true;
    }
  }
  return () => {
    if (!changed && existsSync(previous)) return;
    mkdirSync(join(dest, 'agents'), { recursive: true });
    const stage = mkdtempSync(join(dest, '.install-'));
    try {
      for (const file of [...files, receipt]) {
        const data = file === receipt ? JSON.stringify(hashes) : readFileSync(join(source, file));
        const temp = join(stage, 'next');
        writeFileSync(temp, data, { flag: 'wx' });
        renameSync(temp, join(dest, file));
      }
    } finally {
      rmSync(stage, { recursive: true, force: true });
    }
  };
}

// Reuse native-swarm if present. Otherwise install only the three verified viewer assets.
const assets = {
  'index.html': '2f4e2728e1fa78e838c2a80b94f822337b3b5412344b35c93f47cf14656ad586',
  'panel.css': 'fc4de3378b16b419c9874433be64c0cf1d8cc8543d43bf033fb3544aed947f6a',
  'panel.js': 'cfb46f69df5dabb7b298402df602e72634f96c50061e620ccf3f827983ecacae',
};

function installPanel() {
  if (createPanel({}).available) return;
  const root = join(home, '.runtime');
  const dest = join(root, 'workstation');
  if (existsSync(dest)) throw Error('工作台目录不完整，请检查 ' + dest);
  mkdirSync(root, { recursive: true });
  const temp = mkdtempSync(join(root, 'panel-'));
  try {
    const repo = join(temp, 'checkout');
    const out = join(temp, 'assets');
    mkdirSync(out);
    const opts = { windowsHide: true, timeout: 90000 };
    execFileSync('git', ['clone', '--quiet', '--depth', '1', '--no-checkout', '--branch', 'v0.1.0',
      'https://github.com/Peacefuldoge/swarm-workstation.git', repo], opts);
    for (const [file, expected] of Object.entries(assets)) {
      const data = execFileSync('git', ['-C', repo, 'show', 'HEAD:native-swarm/assets/panel/' + file], opts);
      if (sha(data) !== expected) throw Error('工作台资源校验失败 ' + file);
      writeFileSync(join(out, file), data);
    }
    renameSync(out, dest);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

export function register(providers, run) {
  const cli = providers.get('codex').command;
  if (!cli) throw Error('找不到 Codex CLI，请安装后重试或指定 SWARM_CODEX');
  const entry = join(home, 'bin', 'bridge.js');
  const list = () => JSON.parse(run(cli, ['mcp', 'list', '--json'])).find((s) => s.name === name);
  const matches = (s) => s?.enabled && s.transport?.args?.[0] === entry &&
    s.transport.args[1] === 'mcp' && existsSync(s.transport.command);
  const current = list();
  if (current) {
    if (!matches(current)) throw Error('已有不同或不可用的 MCP 注册，已保留。请检查 codex mcp get swarm-bridge');
    return '保留现有注册';
  }
  const args = ['mcp', 'add', name];
  for (const [key, value] of [['SWARM_CODEX', cli], ['SWARM_AGY', providers.get('antigravity').command]])
    if (value) args.push('--env', key + '=' + realpathSync.native(value));
  run(cli, [...args, '--', realpathSync.native(process.execPath), entry, 'mcp']);
  if (!matches(list())) throw Error('MCP 登记未通过核对，请检查 codex mcp get swarm-bridge');
  return '已注册';
}

function main() {
  const skills = join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'skills');
  const commit = prepareSkill(skills);
  const { providers } = settings();
  installPanel();
  const result = register(providers, (cli, args) =>
    execFileSync(cli, args, { encoding: 'utf8', windowsHide: true, timeout: 30000 }));
  commit();
  console.log('Skill · ' + join(skills, name) + '\nMCP · ' + result);
  if (!providers.get('antigravity').available)
    console.warn('未找到 Antigravity CLI。请安装 agy 并登录后运行 node bin/bridge.js doctor');
  console.log('请在目标项目新开本地 Codex 对话，输入 $swarm-bridge');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
