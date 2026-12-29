#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { execFile } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { settings, home, version, win } from '../src/config.js';
import { Engine, terminal } from '../src/engine.js';
import { web, message } from '../src/web.js';
import { runAcp } from '../src/acp.js';
import { createPanel } from '../src/panel.js';

const help =
  'Swarm Bridge ' +
  version +
  '\n' +
  [
    'node bin/bridge.js <command> [--root <project>] [--config <trusted.json>]',
    '  serve             Start a local dashboard. Add --open to launch the browser.',
    '  mcp               Serve MCP over stdio, including the per-session dashboard.',
    '  demo              Start an offline simulation. No model calls or Git writes.',
    '  doctor [--probe]  Check providers, optionally open an ACP session without a prompt.',
    '  run --plan <json> Run a task tree. Prints the final result on stdout, progress on stderr.',
    '  setup             Print a Codex registration command. Use --root only to pin one directory.',
  ].join('\n');

function openUrl(url) {
  const exe = win
    ? join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe')
    : process.platform === 'darwin'
      ? 'open'
      : 'xdg-open';
  execFile(exe, [url], { windowsHide: true }, () => {});
}

function auth(provider) {
  return new Promise((resolve) => {
    if (!provider.available) return resolve('未安装');
    execFile(
      provider.command,
      provider.id === 'codex' ? ['login', 'status'] : ['login', '--status'],
      { windowsHide: true, timeout: 12000 },
      (err) => resolve(!err ? '已登录' : err.code === 1 ? '未登录' : '无法确认')
    );
  });
}

async function doctor(cfg, probe) {
  const panel = createPanel({ directory: cfg.panelDirectory, snapshot: () => ({ tasks: [] }) });
  const result = {
    version,
    node: process.version,
    project: cfg.project,
    limit: cfg.limit,
    workstation: panel.available,
    providers: [],
  };
  for (const p of cfg.providers.values()) {
    const row = { id: p.id, protocol: p.kind, available: p.available };
    if (['antigravity', 'codex'].includes(p.id)) row.auth = await auth(p);
    if (probe && p.kind === 'acp' && p.available) {
      try {
        row.session = await runAcp(
          { provider: p, cwd: cfg.project, signal: AbortSignal.timeout(40000), event: () => {} },
          { probe: true }
        );
      } catch (e) {
        row.error = message(e);
        process.exitCode = 1;
      }
    }
    result.providers.push(row);
  }
  console.log(JSON.stringify(result, null, 2));
}

async function seed(engine) {
  await engine.start(
    {
      title: '表格导入规则复核',
      provider: 'codex',
      prompt: '汇总两项检查结果，给出上线建议。',
      children: [
        { title: '核对字段映射', provider: 'antigravity', prompt: '核对 8 个必填字段及空值规则。' },
        { title: '验证重复行处理', provider: 'codex', prompt: '比对重复行和空白行的预期结果。' },
        { title: '检查导出格式', provider: 'antigravity', prompt: '核对导出列顺序和日期格式。' },
      ],
    },
    {
      核对字段映射: '8 个必填字段均已映射，空值会提示源行号。',
      验证重复行处理: '3 组样例符合预期，重复行保留第一条。',
      检查导出格式: '导出列顺序与原表一致，日期统一为 YYYY-MM-DD。',
      表格导入规则复核: '三项示例检查已完成。可在右侧查看每个任务的交付内容。',
    }
  );
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      root: { type: 'string' },
      config: { type: 'string' },
      plan: { type: 'string' },
      probe: { type: 'boolean' },
      open: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const [mode] = positionals;
  if (values.help || !mode) return console.log(help);
  if (positionals.length !== 1 || !['serve', 'mcp', 'demo', 'doctor', 'run', 'setup'].includes(mode))
    throw new Error(help);
  const cfg = settings({ root: values.root, file: values.config, demo: mode === 'demo' });
  if (mode === 'doctor') return doctor(cfg, values.probe);
  if (mode === 'setup') {
    const q = (s) => "'" + s.replaceAll("'", "''") + "'";
    const args = [realpathSync(process.execPath), join(home, 'bin', 'bridge.js'), 'mcp'];
    if (values.root) args.push('--root', cfg.project);
    if (values.config) args.push('--config', realpathSync(values.config));
    console.log('codex mcp add swarm-bridge -- ' + args.map(q).join(' '));
    return;
  }
  const engine = new Engine(cfg);
  const stopArchive = process.env.SWARM_DB && !cfg.demo
    ? (await import('../src/archive.js')).archive(engine, process.env.SWARM_DB) : null;
  const board = await web(engine);
  let transport, closing;
  function shutdown() {
    return (closing ??= (async () => {
      await Promise.allSettled([engine.stop(), board.close(), transport?.close()]);
      stopArchive?.();
    })());
  }
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'])
    process.once(sig, () => {
      void shutdown();
    });
  try {
    if (mode === 'mcp') {
      const { mcp } = await import('../src/mcp.js');
      process.stdin.once('end', () => {
        void shutdown();
      });
      process.stdin.once('close', () => {
        void shutdown();
      });
      transport = mcp(engine, board);
      return;
    }
    console.error('Swarm Bridge · ' + (cfg.demo ? '离线演示' : cfg.project) + '\n' + board.url);
    if (values.open) openUrl(board.url);
    if (mode === 'demo') await seed(engine);
    if (mode === 'run') {
      if (!values.plan) throw new Error('请使用 --plan 指定任务文件');
      const id = await engine.start(JSON.parse(readFileSync(values.plan, 'utf8').replace(/^\uFEFF/, '')));
      while (!terminal(engine.get(id).status)) {
        await engine.wait(id, 10000);
        if (engine.tree(engine.get(id)).some((t) => ['approval', 'review'].includes(t.status))) {
          console.error('请在控制台处理审批或确认蜂群结果');
          await new Promise((resolve) => engine.once('change', resolve));
        }
      }
      const tasks = engine.snapshot().tasks.map(({ prompt, events, approvals, ...task }) => task);
      console.log(JSON.stringify({ id, tasks }, null, 2));
      if (engine.get(id).status !== 'succeeded') process.exitCode = 1;
      await shutdown();
    }
  } catch (e) {
    await shutdown();
    throw e;
  }
}
main().catch((e) => {
  console.error(message(e));
  process.exitCode = 1;
});
