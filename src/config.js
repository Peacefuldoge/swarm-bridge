import { accessSync, constants, readFileSync, realpathSync, statSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

export const home = dirname(dirname(fileURLToPath(import.meta.url)));
export const version = JSON.parse(readFileSync(join(home, 'package.json'), 'utf8')).version;
export const win = process.platform === 'win32';

function executable(path) {
  if (!isAbsolute(path) || (win && !/\.exe$/i.test(path))) return false;
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

export function locate(name, fallback = []) {
  const bin = win ? name + '.exe' : name;
  const paths = (process.env.PATH || '')
    .split(delimiter)
    .map((dir) => dir.replace(/^"|"$/g, ''))
    .filter(isAbsolute)
    .map((dir) => join(dir, bin));
  return [...fallback.filter(Boolean), ...paths].find(executable);
}

function codexPath() {
  const cli = locate('codex', [process.env.SWARM_CODEX]);
  if (cli || !win) return cli;
  // Windows Explorer may have neither fnm nor the Store version of Codex on PATH.
  try {
    const pwsh = join(
      process.env.SystemRoot || 'C:\\Windows',
      'System32',
      'WindowsPowerShell',
      'v1.0',
      'powershell.exe'
    );
    const folder = execFileSync(
      pwsh,
      ['-NoProfile', '-NonInteractive', '-Command', '(Get-AppxPackage -Name OpenAI.Codex).InstallLocation'],
      { windowsHide: true, encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }
    ).trim();
    const exe = join(folder, 'app', 'resources', 'codex.exe');
    if (executable(exe)) return exe;
  } catch {
    /* Optional provider */
  }
}

const agent = z.strictObject({
  name: z.string().trim().min(1).max(60),
  command: z.string().refine(isAbsolute, '请填写受信任的绝对可执行文件路径'),
  args: z.array(z.string()).max(50).default([]),
});
const config = z.strictObject({
  agents: z.record(z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/), agent).default({}),
  panelDirectory: z.string().optional(),
  concurrency: z.int().min(1).max(12).default(3),
  timeoutSec: z.int().min(5).max(86400).default(1800),
});

export function settings({ root = process.cwd(), file, demo = false } = {}) {
  const options = config.parse(
    file ? JSON.parse(readFileSync(resolve(file), 'utf8').replace(/^\uFEFF/, '')) : {}
  );
  const project = realpathSync.native(root);
  if (!statSync(project).isDirectory()) throw new Error('工作区必须是一个目录');
  const providers = new Map();
  function add(id, name, kind, command, args = []) {
    if (providers.has(id)) throw new Error('重复或保留的智能体 ID ' + id);
    providers.set(id, { id, name, kind, command, args, available: kind === 'demo' || !!command });
  }
  if (demo) {
    add('codex', 'Codex · 模拟', 'demo');
    add('antigravity', 'Antigravity · 模拟', 'demo');
  } else {
    add(
      'antigravity',
      'Antigravity',
      'acp',
      locate('agy', [
        process.env.SWARM_AGY,
        join(home, '.runtime', win ? 'agy.exe' : 'agy'),
        win
          ? join(homedir(), 'AppData', 'Local', 'agy', 'bin', 'agy.exe')
          : join(homedir(), '.local', 'bin', 'agy'),
      ]),
      ['acp', '--disable-telemetry', '--sandbox']
    );
    add('codex', 'Codex', 'codex', codexPath());
    for (const [id, spec] of Object.entries(options.agents))
      add(id, spec.name, 'acp', executable(spec.command) ? spec.command : undefined, spec.args);
  }
  return {
    project,
    providers,
    demo,
    limit: options.concurrency,
    timeoutMs: options.timeoutSec * 1000,
    panelDirectory: options.panelDirectory,
  };
}
