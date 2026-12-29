import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { join, dirname } from 'node:path';
import { checkout, verifyWorktree, gitBase } from './workspace.js';
import { locate } from './config.js';
import { scrub } from './process.js';
import { language, runTests } from './runners.js';
export { language };

const exec=promisify(execFile);
const artifact=()=>randomBytes(6).toString('hex');
async function git(cwd,...args){
  const env={...process.env,GIT_TERMINAL_PROMPT:'0',GIT_LITERAL_PATHSPECS:'1'};
  for(const key of Object.keys(env))
    if(/^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES)$/i.test(key))delete env[key];
  const result=await exec(locate('git'),['-c','core.hooksPath=','-c','core.fsmonitor=false',
    '-c','commit.gpgSign=false',...args],{cwd,env,windowsHide:true,timeout:60000,maxBuffer:1024*1024});
  return result.stdout.trimEnd();
}

// Only explicit ordinary text files may enter prompts or worker commits.
export function paths(files) {
  if(!Array.isArray(files)||!files.length||files.length>20)throw Error('需要 1–20 个明确的文件路径');
  const seen=new Set();
  for(const file of files){
    if(typeof file!=='string'||file.length>180||!/\.(?:[cm]?[jt]sx?|json|css|html|md|py|txt|rs|toml)$/.test(file)
      ||file.split('/').some(s=>!/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(s)||s.endsWith('.')||
        /^(?:con|nul|prn|aux|com\d|lpt\d)(?:\.|$)/i.test(s))
      ||seen.has(file.toLowerCase()))throw Error('路径不合法或重复');
    seen.add(file.toLowerCase());
  }
  return files;
}
async function safeFile(root,file){
  let cursor=root;
  for(const part of file.split('/')){
    cursor=join(cursor,part);
    const stat=await lstat(cursor).catch(e=>{if(e.code!=='ENOENT')throw e;});
    if(stat && (stat.isSymbolicLink() || (await realpath(cursor))!==cursor ||
       (cursor===join(root,file)?!stat.isFile()||stat.nlink!==1:!stat.isDirectory())))
      throw Error('不允许链接或特殊文件 '+file);
  }
  return cursor;
}
async function clean(tree,project,head){
  await verifyWorktree(project,tree);
  if(await git(tree.cwd,'status','--porcelain','--untracked-files=all') ||
    await git(tree.cwd,'rev-parse','HEAD')!==head)throw Error('工作树存在额外改动或提交已移动');
}
async function snapshot(tree,files) {
  const result={};
  for(const file of files){
    const path=await safeFile(tree.cwd,file);
    const text=await readFile(path,'utf8').catch(e=>{if(e.code!=='ENOENT')throw e;return null;});
    if(text!==null && (text.includes('\0')||text.length>32000))throw Error('只支持小型文本文件');
    result[file]=text;
  }
  return result;
}

export function inScope(file,scope){
  try{paths([file]);}catch{return false;}
  return Array.isArray(scope)&&scope.some(prefix=>prefix==='.'||file===prefix||file.startsWith(prefix+'/'))&&
    !/(?:^|\/)(?:node_modules|target|dist|vendor|build|secrets?|credentials?|private|tokens?)(?:[./_-]|$)/i.test(file);
}
export async function explore(root,scope){
  const project=await realpath(root);
  const base=await gitBase(project,true);
  if(!base)throw Error('未找到有效 Git 仓库');
  const names=(await git(project,'ls-tree','-r','-z','--name-only',base)).split('\0').filter(f=>inScope(f,scope));
  const index=names.slice(0,1500);
  async function read(selected){
    if(!Array.isArray(selected)||selected.length>8)throw Error('单次最多读取 8 个文件');
    const data={};
    for(const f of selected){
      if(!index.includes(f))throw Error('越界读取 '+f);
      const entry=await git(project,'ls-tree',base,'--',f);
      if(!/^100(?:644|755) blob /.test(entry))throw Error('仅允许普通文件');
      const size=Number(await git(project,'cat-file','-s',base+':'+f));
      if(size>120000){data[f]='[大文件略过]';continue;}
      const content=await git(project,'show',base+':'+f);
      data[f]=content.includes('\0')?'[二进制略过]':scrub(content,6000);
    }
    return data;
  }
  return {project,base,index,read,truncated:index.length<names.length};
}
// The integration branch is created here, never inferred from the user's checkout.
export async function repository(root,files,testFiles,signal,prior){
  paths(files);
  paths(testFiles);
  for(const file of testFiles){if(!files.includes(file))throw Error('测试文件越界');language(file);}
  const project=await realpath(root);
  const base=await gitBase(project,true);
  if(!base)throw Error('需要有提交的 Git 仓库根目录');
  if(prior&&(prior.project!==project||prior.base!==base))throw Error('恢复失败：仓库或基线已改变');
  async function restore(ref){
    if(!/^[0-9a-f]{12}$/.test(ref.id))throw Error('工作树编号错误');
    const tree={id:ref.id,branch:'swarm/'+ref.id,cwd:join(dirname(project),project.split(/[\\/]/).pop()+'.swarm-'+ref.id),head:ref.head};
    await clean(tree,project,ref.head);
    return tree;
  }
  const make=async()=>{
    signal.throwIfAborted();
    const id=artifact();
    return {id,...await checkout(project,id,base),head:base};
  };
  const target=prior?.target?await restore(prior.target):await make();
  const owners=new Map();
  const initial=await snapshot(target,files);
  const workers=new Map();
  let checked;
  async function allocate(id,allowed){
    paths(allowed);
    if(workers.has(id)||allowed.some(f=>!files.includes(f)||owners.has(f)))throw Error('文件越界或所有权冲突');
    const tree=prior?.workers?.[id]?await restore(prior.workers[id]):await make();
    workers.set(id,{tree,allowed});
    for(const f of allowed)owners.set(f,id);
    return tree.branch;
  }
  async function apply(id,output){
    checked=null;
    const {tree,allowed}=workers.get(id);
    await clean(tree,project,tree.head);
    signal.throwIfAborted();
    const filesOut=Object.keys(output||{});
    if(!filesOut.length||filesOut.some(f=>!allowed.includes(f)||typeof output[f]!=='string'||
      !output[f].trim()||output[f].includes('\0')||output[f].length>32000))throw Error('无效文件或越权交付 '+id);
    for(const f of filesOut){
      const path=await safeFile(tree.cwd,f);
      await mkdir(dirname(path),{recursive:true});
      await writeFile(path,output[f].replace(/\r\n/g,'\n').trimEnd()+'\n','utf8');
    }
    await git(tree.cwd,'add','--',...filesOut);
    await git(tree.cwd,'diff','--cached','--check');
    const changed=(await git(tree.cwd,'diff','--cached','--name-only')).split('\n');
    if(changed.some(f=>!allowed.includes(f)))throw Error('没有实际改动或存在额外暂存文件');
    await git(tree.cwd,'commit','-m','Implement '+id+' changes for '+changed.join(', '));
    tree.head=await git(tree.cwd,'rev-parse','HEAD');
    await clean(tree,project,tree.head);
    return tree.head;
  }
  async function candidate(){
    checked=null;
    const tree=await make();
    if(owners.size!==files.length)throw Error('分工未覆盖全部文件');
    for(const {tree:worker} of workers.values()){
      await clean(worker,project,worker.head);
      if(worker.head===base)throw Error('成员没有交付提交');
      await git(tree.cwd,'merge','--no-ff','--no-edit',worker.head);
    }
    tree.head=await git(tree.cwd,'rev-parse','HEAD');
    await clean(tree,project,tree.head);
    const names=(await git(tree.cwd,'diff','--name-only',base,tree.head)).split('\n');
    if(names.some(f=>!owners.has(f)))throw Error('候选分支含越界文件');
    const diff=await git(tree.cwd,'diff','--no-ext-diff','--no-textconv',base,tree.head,'--',...files);
    if(diff.length>60000)throw Error('差异超出审查上限');
    const contents=await snapshot(tree,files);
    const test=await runTests(tree.cwd,testFiles,signal);
    await clean(tree,project,tree.head);
    if(test.passed)checked={...tree};
    return {sha:tree.head,branch:tree.branch,contents,diff,test};
  }
  async function merge(sha,review){
    if(!checked||sha!==checked.head||review?.sha!==sha||review.approved!==true||
      !Array.isArray(review.issues)||review.issues.length)throw Error('缺少针对当前测试提交的通过审查');
    await clean(checked,project,sha);
    for(const {tree} of workers.values())await clean(tree,project,tree.head);
    await clean(target,project,base);
    signal.throwIfAborted();
    await git(target.cwd,'merge','--ff-only',sha);
    await clean(target,project,sha);
    checked=null;
    return {branch:target.branch,sha};
  }
  function checkpoint(){
    const ref=({id,head})=>({id,head});
    return {base,project,target:ref(target),workers:Object.fromEntries([...workers].map(([id,w])=>[id,ref(w.tree)]))};
  }
  async function outputs(id){
    const {tree,allowed}=workers.get(id);
    await clean(tree,project,tree.head);
    return snapshot(tree,allowed);
  }
  async function restoreCandidate(check){
    const tree=await restore({id:check.branch.slice(6),head:check.sha});
    if(check.test.passed)checked=tree;
    return {sha:tree.head,branch:tree.branch,test:check.test,contents:await snapshot(tree,files),
      diff:await git(tree.cwd,'diff','--no-ext-diff','--no-textconv',base,tree.head,'--',...files)};
  }
  return {base,target,initial,allocate,apply,candidate,merge,checkpoint,outputs,restoreCandidate};
}
