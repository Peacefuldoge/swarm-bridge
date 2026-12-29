import test from 'node:test';
import assert from 'node:assert/strict';
import { basename, dirname } from 'node:path';
import { rmdirSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { Engine } from '../src/engine.js';

test(
  'scratch workers can overlap outside Git without copying project files',
  { timeout: 5000 },
  async (t) => {
    const provider = { id: 'custom', kind: 'acp', name: 'Fake', available: true };
    const dirs = new Set();
    const gate = Promise.withResolvers();
    const e = new Engine(
      {
        project: tmpdir(),
        limit: 2,
        demo: false,
        timeoutMs: 3000,
        providers: new Map([[provider.id, provider]]),
      },
      async (ctx) => {
        assert.deepEqual(readdirSync(ctx.cwd), []);
        assert.equal(dirname(ctx.cwd), tmpdir());
        assert.match(basename(ctx.cwd), /^swarm-[a-f0-9]{12}-\w{6}$/);
        dirs.add(ctx.cwd);
        t.after(() => rmdirSync(ctx.cwd));
        if (dirs.size === 2) gate.resolve();
        ctx.signal.addEventListener('abort', gate.resolve, { once: true });
        await gate.promise;
        ctx.write('OK');
      }
    );
    t.after(() => e.stop());
    const worker = { provider: 'custom', prompt: 'calculate', workspace: 'scratch', title: 'scratch' };
    const id = await e.start({ title: 'batch', children: [worker, worker] });
    await e.wait(id, 4500);
    assert.equal(e.get(id).status, 'succeeded');
    assert.equal(dirs.size, 2);
  }
);
