import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import { panelState } from './panel.js';

// Only the existing public panel projection crosses the process boundary.
// Never persist command arguments, prompts, transcripts or approval handles.
export function archive(engine, file) {
  if (!isAbsolute(file)) throw Error('SWARM_DB 必须是可信的绝对路径');
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA busy_timeout=2500; CREATE TABLE IF NOT EXISTS bridge_runs(id TEXT PRIMARY KEY,data TEXT NOT NULL)');
  const put = db.prepare('INSERT INTO bridge_runs VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data');
  const saved = new Map();
  let timer;
  function flush() {
    clearTimeout(timer);
    timer = null;
    try {
      const {runs} = panelState({tasks:[...engine.tasks.values()],demo:engine.config.demo,recent:Infinity});
      for (const run of runs) {
        const data = JSON.stringify(run);
        if (saved.get(run.id) === data) continue;
        put.run(run.id, data);
        saved.set(run.id,data);
      }
    } catch {
      console.error('Bridge 记录未能写入 SWARM_DB，请检查磁盘和数据库');
    }
  }
  function schedule() {
    timer ??= setTimeout(flush, 150);
  }
  engine.on('change',schedule);
  return () => {
    engine.off('change',schedule);
    flush();
    db.close();
  };
}
