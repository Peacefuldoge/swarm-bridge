import { spawn, execFile } from 'node:child_process';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { win } from './config.js';

// Never evaluate user prompts as shell syntax or treat workspace files as executables.
export function launch(command, args, cwd, { standaloneCodex = false, electronNode = false } = {}) {
  const env = { ...process.env };
  if (electronNode) env.ELECTRON_RUN_AS_NODE = "1";
  for (const key of Object.keys(env)) {
    if (
      /^(CODEX_THREAD_ID|CODEX_INTERNAL_.*|GIT_(DIR|INDEX_FILE|WORK_TREE|COMMON_DIR)|NODE_OPTIONS)$/i.test(
        key
      )
    )
      delete env[key];
  }
  if (standaloneCodex) {
    // A fresh exec session cannot use the desktop parent's IPC handles.
    // Keep authentication, enterprise policy and sandbox restrictions intact.
    for (const key of Object.keys(env)) {
      if (/^CODEX_(APP_RUNTIME_CLI_PATH|WINDOWS_REGISTERED_CORE|APP_TOOLS_PIPE_PATH|MCP_PARENT_BINDING|MCP_PARENT_PID|SESSION_ID|TOOL_CALL_ID)$/i.test(key))
        delete env[key];
    }
  }
  const proc = spawn(command, args, {
    cwd,
    env,
    windowsHide: true,
    shell: false,
    detached: !win,
    stdio: 'pipe',
  });
  let failure,
    diagnostics = '';
  // A peer may exit between a cancellation and the final pipe write.
  proc.stdin.on('error', () => {});
  proc.stderr.setEncoding('utf8').on('data', (s) => {
    diagnostics = (diagnostics + s).slice(-4096);
  });
  const closed = new Promise((resolve) => {
    proc.once('error', (e) => {
      failure = e;
    });
    proc.once('close', (code, signal) => resolve({ code, signal, failure }));
  });
  let disposing;
  async function dispose(grace = 350) {
    if (disposing) return disposing;
    disposing = (async () => {
      proc.stdin.end();
      if (await Promise.race([closed, sleep(grace, false, { ref: false })])) return;
      if (!proc.pid || proc.exitCode !== null || proc.signalCode) return;
      if (win) {
        const taskkill = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
        await new Promise((resolve) =>
          execFile(
            taskkill,
            ['/PID', String(proc.pid), '/T', '/F'],
            { windowsHide: true, timeout: 4000 },
            () => resolve()
          )
        );
      } else {
        try {
          process.kill(-proc.pid, 'SIGTERM');
        } catch {}
        if (!(await Promise.race([closed, sleep(300, false, { ref: false })]))) {
          try {
            process.kill(-proc.pid, 'SIGKILL');
          } catch {}
        }
      }
      if (proc.exitCode === null && !proc.signalCode) proc.kill('SIGKILL');
      await Promise.race([closed, sleep(1200, undefined, { ref: false })]);
    })();
    return disposing;
  }
  return { proc, closed, dispose, diagnostic: () => diagnostics };
}

export function scrub(value, limit = 1200) {
  return String(value ?? '')
    .replace(/\x1b\[[0-9;]*[a-z]/gi, '')
    .replace(
      /(bearer\s+|(?:token|password|secret|api[_-]?key)["']?\s*[:=]\s*["']?)[^\s"',}]+/gi,
      '$1[hidden]'
    )
    .replace(/\b(?:sk-[A-Za-z0-9_-]{14,}|ya29\.[\w.-]+|AIza[\w-]{25,}|gh[pousr]_[\w-]{20,})/g, '[hidden]')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .slice(0, limit);
}
