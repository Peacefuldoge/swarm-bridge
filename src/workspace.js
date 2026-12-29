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

export async function gitBase(project, strict = false) {
  try {
    const top = await realpath(await git(project, ['rev-parse', '--show-toplevel']));
    if (top !== (await realpath(project))) return null;
    return await git(project, ['rev-parse', '--verify', 'HEAD^{commit}']);
  } catch (e) {
    if (strict) throw e;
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

// A retained worktree can move or be replaced between runs. Re-check both
// its registered location and its own checkout before delegating writes.
export async function verifyWorktree(project, task) {
  const cwd = join(dirname(project), basename(project) + '.swarm-' + task.id);
  const invalid = () => new Error('工作树位置或分支已改变，已停止派发，请核对后重试');
  if (task.cwd !== cwd || task.branch !== 'swarm/' + task.id || (await realpath(cwd)) !== cwd)
    throw invalid();
  const branch = await git(cwd, ['symbolic-ref', '--short', 'HEAD']);
  const common = async (dir) => realpath(await git(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir']));
  if (branch !== task.branch || !(await gitBase(cwd)) || (await common(cwd)) !== (await common(project)))
    throw invalid();
}
