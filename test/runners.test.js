import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {mkdtemp,writeFile,mkdir,rm,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {runTests,language} from '../src/runners.js';
test('test runner selection only accepts recognized files',()=>{
  assert.equal(language('sample.test.cjs'),'node');
  assert.equal(language('tests/test_math.py'),'python');
  assert.equal(language('math_test.py'),'python');
  assert.equal(language('tests/basic.rs'),'rust');
  assert.throws(()=>language('exec.sh'));
});
test('mixed Python, Rust and Node run in one gate, failing and empty suites block it',
  {skip:!process.env.SWARM_TEST_LANGUAGES},async t=>{
    const root=await mkdtemp(join(tmpdir(),'swarm-runners-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const write=(name,s)=>writeFile(join(root,name),s);
    await mkdir(join(root,'src'));
    await write('Cargo.toml','[package]\nname="sample"\nversion="0.1.0"\nedition="2021"\n');
    await write('src/lib.rs','#[test] fn size(){assert_eq!(1+1,2);}');
    await write('test_demo.py','import unittest\nclass Demo(unittest.TestCase):\n def test_good(self): self.assertEqual(1,1)\n');
    await write('check.test.mjs',"import test from 'node:test';test('good',()=>{});");
    const run=files=>runTests(root,files,AbortSignal.timeout(60000));
    const result=await run(['src/lib.rs','test_demo.py','check.test.mjs']);
    assert.ok(result.passed,result.log);
    assert.equal(result.suites.length,3);
    assert.ok(!(await readdir(root)).includes('Cargo.lock'));
    await write('src/lib.rs','#[test] fn fail(){panic!("fail");}');
    assert.equal((await run(['src/lib.rs'])).passed,false);
    await write('test_demo.py','import unittest');
    assert.equal((await run(['test_demo.py'])).passed,false);
  });
