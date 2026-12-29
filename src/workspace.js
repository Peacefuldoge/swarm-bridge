import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { basename, dirname, join } from 'node:path';
import { realpath } from 'node:fs/promises';
import { locate } from './config.js';

const exec = promisify(execFile);
async function git(cwd, args) {
  const bin = locate('git');
  if (!bin) throw new Error('找不到 Git，无法创建独立工作树');
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) delete env[name];
  const result = await exec(bin, ['-c', 'core.hooksPath=', '-c', 'core.fsmonitor=false', ...args], {
    cwd,
    env,
    windowsHide: true,
    timeout: 30000,
    encoding: 'utf8',
  });
  return result.stdout.trim();
}

export async function gitBase(project) {
  try {
    const top = await realpath(await git(project, ['rev-parse', '--show-toplevel']));
    if (top !== (await realpath(project))) return null;
    return await git(project, ['rev-parse', '--verify', 'HEAD^{commit}']);
  } catch {
    return null;
  }
}

// Never remove a user's work or merge on their behalf. Branches start at a pinned commit.
export async function checkout(project, id, base) {
  if (!base) throw new Error('独立工作树需要从带有提交的 Git 仓库根目录启动。');
  const branch = 'swarm/' + id;
  const cwd = join(dirname(project), basename(project) + '.swarm-' + id);
  await git(project, ['worktree', 'add', '-b', branch, cwd, base]);
  return { cwd, branch };
}
