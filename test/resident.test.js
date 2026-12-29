import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {mkdtemp,unlink,rmdir} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {resident} from '../src/resident.js';
import {archive} from '../src/archive.js';
import {Engine} from '../src/engine.js';

const provider={id:'peer',kind:'acp',command:process.execPath,available:true,
  args:[fileURLToPath(new URL('./fixtures/agent.mjs',import.meta.url)),'simple']};
test('ACP reuses one session, serializes prompts and closes permanently',async t=>{
  let starts=0;
  const s=resident({provider,model:'m2',timeoutMs:7000,onSession:()=>starts++});
  t.after(()=>s.close());
  const signal=AbortSignal.timeout(9000);
  const first=s.ask('alpha',signal);
  await assert.rejects(s.ask('concurrent',signal),/并发/);
  assert.equal(await first,'reply m2 alpha');
  assert.equal(await s.ask('beta',signal),'reply m2 beta');
  assert.equal(starts,1);
  await s.close();
  await assert.rejects(s.ask('gamma',signal),/关闭/);
});
test('source delivery preserves Python keywords while normal output is scrubbed',async t=>{
  const raw=JSON.stringify({files:{'a.py':'with self.subTest(token=token):\n    pass'}});
  for(const sourceFiles of [true,false]){
    const s=resident({provider,sourceFiles});
    t.after(()=>s.close());
    const result=await s.ask(raw,AbortSignal.timeout(9000));
    if(sourceFiles)assert.ok(result.endsWith(raw));
    else assert.match(result,/\[hidden\]/);
  }
});
test('shared archive persists only a public projection and survives reopening',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'archive-'));
  const file=join(dir,'tasks.sqlite');
  const engine=new Engine({limit:1,demo:true,timeoutMs:5000,providers:new Map([['peer',provider]])},
    async ctx=>ctx.write('PRIVATE_OUTPUT'));
  const close=archive(engine,file);
  const id=await engine.start({title:'Review',provider:'peer',prompt:'PRIVATE_PROMPT'});
  await engine.wait(id,5000);
  close();
  const db=new DatabaseSync(file);
  const {data}=db.prepare('SELECT data FROM bridge_runs').get();
  db.close();
  await unlink(file);
  await rmdir(dir);
  assert.doesNotMatch(data,/PRIVATE_OUTPUT|PRIVATE_PROMPT/);
  assert.equal(JSON.parse(data).status,'done');
});
