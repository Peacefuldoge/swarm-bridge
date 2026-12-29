import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,rm,cp,mkdir} from 'node:fs/promises';
import {basename,dirname,join,isAbsolute} from 'node:path';
import {tmpdir,homedir} from 'node:os';
import {locate} from './config.js';
import {scrub} from './process.js';
const exec=promisify(execFile);
export function language(path){
  if(/\.test\.[cm]?js$/.test(path))return 'node';
  if(/(?:^|\/)(?:test[\w-]*|[\w-]+_test)\.py$/.test(path))return 'python';
  if(path.endsWith('.rs'))return 'rust';
  throw Error('不支持的测试文件 '+path);
}
export async function runTests(cwd,files,signal){
  const env={};
  for(const key of ['SystemRoot','TEMP','TMP','TMPDIR','LANG'])if(process.env[key])env[key]=process.env[key];
  const results=[];
  const parent=process.env.SWARM_TEST_TMPDIR||tmpdir();
  if(!isAbsolute(parent))throw Error('SWARM_TEST_TMPDIR 需要绝对路径');
  if(process.env.SWARM_TEST_TMPDIR)await mkdir(parent,{recursive:true,mode:0o700});
  const scratch=await mkdtemp(join(parent,'swarm-check-'));
  if(process.env.SWARM_TEST_TMPDIR)env.TEMP=env.TMP=env.TMPDIR=scratch;
  const copy=join(scratch,'project');
  async function run(kind,bin,args,dir,options,passed){
    signal.throwIfAborted();
    let ok=false,log='';
    try {
      if(!bin)throw Error('未找到 '+kind+' 测试工具');
      const {stdout,stderr}=await exec(bin,args,{cwd:dir,env:options,signal,timeout:120000,windowsHide:true,maxBuffer:512000});
      log=stdout+'\n'+stderr;
      ok=passed(log);
      if(!ok)log='未验证有效的全部通过结果\n'+log;
    }catch(e){
      signal.throwIfAborted();
      log=[e.stdout,e.stderr,e.message].filter(Boolean).join('\n');
    }
    for(const p of [cwd,scratch])log=log.replaceAll(p,'<worktree>').replaceAll(p.replaceAll('\\','/'),'<worktree>');
    results.push({kind,passed:ok,log:scrub(log.length>5600?log.slice(0,2200)+'\n…\n'+log.slice(-3300):log,6000)});
  }
  try {
    const of=kind=>files.filter(f=>language(f)===kind);
    const js=of('node'),py=of('python'),rs=of('rust');
    if(js.length)await run('node',process.execPath,['--permission','--allow-fs-read='+cwd,'--test','--test-isolation=none',
      '--test-reporter=tap',...js],cwd,env,s=>/^# pass [1-9]\d*\s*$/m.test(s)&&/^# fail 0\s*$/m.test(s)&&!/^# (?:skipped|todo|cancelled) [1-9]/m.test(s));
    if(py.length||rs.length){
      await cp(cwd,copy,{recursive:true,filter:p=>!['.git','node_modules','target','.venv','__pycache__'].includes(basename(p))});
    }
    for(const file of py){
      const python=process.env.SWARM_PYTHON||
        [locate('python3'),locate('python'),locate('python',[join(homedir(),'Work','miniforge3','python.exe')])]
          .find(bin=>bin&&!/WindowsApps[\\/]python/i.test(bin));
      await run('python',python,['-B','-E','-s','-m','unittest','discover','-s',dirname(file),'-p',basename(file)],
        copy,env,s=>/^Ran [1-9]\d* tests? in /m.test(s)&&/^OK\s*$/m.test(s)&&!/skipped=/.test(s));
    }
    if(rs.length){
      const cargoEnv={...env};
      for(const key of ['PATH','USERPROFILE','HOME','CARGO_HOME','RUSTUP_HOME','LIB','INCLUDE','PATHEXT'])
        if(process.env[key])cargoEnv[key]=process.env[key];
      const cargo=process.env.SWARM_CARGO||locate('cargo',[join(homedir(),'.cargo','bin',process.platform==='win32'?'cargo.exe':'cargo')]);
      await run('rust',cargo,['test','--workspace','--offline','--color','never'],
        copy,cargoEnv,s=>/^test result: ok\. [1-9]\d* passed;/m.test(s)&&!/[1-9]\d* ignored;/.test(s));
    }
    return {passed:results.length>0&&results.every(r=>r.passed),log:results.map(r=>r.kind+'\n'+r.log).join('\n').slice(0,20000),
      suites:results.map(({kind,passed})=>({kind,passed}))};
  }finally{await rm(scratch,{recursive:true,force:true,maxRetries:3});}
}
