import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { join, dirname } from 'node:path';
import { checkout, verifyWorktree, gitBase } from './workspace.js';
import { locate } from './config.js';
import { scrub } from './process.js';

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
    if(typeof file!=='string'||file.length>180||!/\.(?:[cm]?[jt]sx?|json|css|html|md|py|txt)$/.test(file)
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
async function tests(cwd,files,signal){
  const env={};
  const cleanLog=text=>scrub(text.replaceAll(cwd,'<worktree>').replaceAll(cwd.replaceAll('\\','/'),'<worktree>'),6000);
  for(const key of ['SystemRoot','TEMP','TMP','TMPDIR','LANG'])if(process.env[key])env[key]=process.env[key];
  const args=['--permission','--allow-fs-read='+cwd,'--test','--test-isolation=none','--test-reporter=tap',...files];
  try{
    const {stdout}=await exec(process.execPath,args,{cwd,env,signal,timeout:60000,windowsHide:true,maxBuffer:256000});
    if(!/^# pass [1-9]\d*\s*$/m.test(stdout)||!/^# fail 0\s*$/m.test(stdout)||
       /^# (?:skipped|todo|cancelled) [1-9]/m.test(stdout))throw Error('必须运行有效测试，不能跳过');
    return {passed:true,log:cleanLog(stdout)};
  }catch(e){
    signal.throwIfAborted();
    return {passed:false,log:cleanLog([e.stdout,e.stderr,e.message].filter(Boolean).join('\n'))};
  }
}

// The integration branch is created here, never inferred from the user's checkout.
export async function repository(root,files,testFiles,signal){
  paths(files);
  paths(testFiles);
  if(!testFiles.every(f=>files.includes(f)&&/\.test\.[cm]?js$/.test(f)))throw Error('测试必须是范围内的 Node 测试文件');
  const project=await realpath(root);
  const base=await gitBase(project);
  if(!base)throw Error('需要有提交的 Git 仓库根目录');
  const make=async()=>{
    signal.throwIfAborted();
    const id=artifact();
    return {id,...await checkout(project,id,base),head:base};
  };
  const target=await make();
  const owners=new Map();
  const initial=await snapshot(target,files);
  const workers=new Map();
  let checked;
  async function allocate(id,allowed){
    paths(allowed);
    if(workers.has(id)||allowed.some(f=>!files.includes(f)||owners.has(f)))throw Error('文件越界或所有权冲突');
    const tree=await make();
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
    const test=await tests(tree.cwd,testFiles,signal);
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
  return {base,target,initial,allocate,apply,candidate,merge};
}
