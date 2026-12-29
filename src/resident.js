import { createInterface } from 'node:readline';
import { mkdtemp, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { launch, scrub } from './process.js';
import { version } from './config.js';
import { runAcp } from './acp.js';

// One ephemeral, read-only app-server thread per mailbox. Ignore unrelated notifications.
async function codex(ctx) {
  const {provider, signal, cwd, model, effort} = ctx;
  signal.throwIfAborted();
  const child = launch(provider.command, [...provider.args, 'app-server','--stdio',
    '-c','features.multi_agent=false','-c','web_search="disabled"'], cwd, {standaloneCodex:true});
  const lines = createInterface({input:child.proc.stdout,crlfDelay:Infinity});
  const pending = new Map();
  let serial = 0, thread, active, closed;
  function stop(reason) {
    closed ??= reason;
    for (const p of pending.values()) p.reject(closed);
    pending.clear();
    active?.reject(closed);
  }
  const abort = () => { stop(signal.reason); void child.dispose(0); };
  signal.addEventListener('abort',abort,{once:true});
  const send = data => child.proc.stdin.write(JSON.stringify(data)+'\n');
  function request(method,params) {
    if (closed) return Promise.reject(closed);
    const id = ++serial;
    return new Promise((resolve,reject)=>{
      pending.set(id,{resolve,reject});
      send({id,method,params});
    });
  }
  child.closed.then(()=>stop(Error('Codex app-server 已断开')));
  lines.on('line',line=>{
    let msg;
    try { msg=JSON.parse(line); } catch { return; }
    if (!msg || typeof msg!=='object') return;
    if (msg.id!=null) {
      if (msg.method) {
        send({id:msg.id,error:{code:-32601,message:'Interactive actions disabled'}});
        return;
      }
      const p=pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) p?.reject(Error(scrub(msg.error.message)));
      else p?.resolve(msg.result);
      return;
    }
    const data=msg.params;
    if (!active || !thread || data?.threadId!==thread) return;
    if (msg.method==='turn/started' && data.turn?.id && !active.id) active.id=data.turn.id;
    if (!active.id || (data.turnId ?? data.turn?.id)!==active.id) return;
    if (msg.method==='item/completed' && data.item?.type==='agentMessage')
      active.text=data.item.text;
    if (msg.method==='turn/completed' && data.turn) {
      if (data.turn.status==='completed' && active.text) active.resolve(active.text);
      else active.reject(Error(scrub(data.turn.error?.message || 'Codex 未完整交付')));
      active=null;
    }
  });
  try {
    await request('initialize',{clientInfo:{name:'swarm_bridge',title:'Swarm Bridge',version}});
    send({method:'initialized'});
    const started=await request('thread/start',{model,cwd,ephemeral:true,sandbox:'read-only',
      approvalPolicy:'never',developerInstructions:'Text only. Do not call tools, read files or spawn agents.'});
    thread=started.thread.id;
    ctx.session(thread);
    let text=ctx.prompt;
    while(text) {
      const reply=Promise.withResolvers();
      active=reply;
      await Promise.all([request('turn/start',{threadId:thread,...(effort && {effort}),
        input:[{type:'text',text}]}).then(res=>{if(active===reply)reply.id=res.turn.id;}),reply.promise]);
      ctx.write(await reply.promise);
      text=await ctx.next();
    }
  } finally {
    signal.removeEventListener('abort',abort);
    lines.close();
    await child.dispose();
  }
}

// A session is single-consumer. The owner closes it on completion, cancellation or timeout.
export function resident({provider, model, effort, timeoutMs=180000, onSession=()=>{},sourceFiles=false}) {
  const ctrl=new AbortController();
  let task, pending, wake, failure, output='';
  const stop = reason=>{
    failure ??= reason;
    ctrl.abort(failure);
    pending?.reject(failure);
    wake?.resolve(null);
  };
  async function run(prompt) {
    const cwd=await mkdtemp(join(tmpdir(),'swarm-resident-'));
    try {
      const ctx={
        provider,model,effort,prompt,cwd,signal:ctrl.signal,workspace:'scratch',
        event(){}, approve:async()=>false,session:onSession,
        write(chunk){ if(output.length<=64000) output+=chunk; },
        next(){
          if(ctrl.signal.aborted) return null;
          if(!output.trim() || output.length>64000) throw Error('会话输出为空或过长');
          wake=Promise.withResolvers();
          // Never transform JSON-encoded source code with a free-text log filter.
          pending.resolve(sourceFiles ? output : scrub(output,64000));
          output='';
          return wake.promise;
        }
      };
      await (provider.kind==='codex'?codex(ctx):runAcp(ctx));
      if(!failure) throw Error('会话意外结束');
    } finally { await rmdir(cwd).catch(()=>{}); }
  }
  return {
    async ask(prompt,signal) {
      signal.throwIfAborted();
      if(failure) throw failure;
      if(pending) throw Error('同一会话禁止并发回合');
      const abort=()=>stop(signal.reason);
      signal.addEventListener('abort',abort,{once:true});
      const timer=setTimeout(()=>stop(Error('常驻会话超时')),timeoutMs);
      pending=Promise.withResolvers();
      try {
        if(!task) task=run(prompt).catch(stop);
        else wake.resolve(prompt);
        return await pending.promise;
      } finally {
        pending=null;
        clearTimeout(timer);
        signal.removeEventListener('abort',abort);
      }
    },
    async close(){
      stop(Error('常驻会话关闭'));
      await task;
    }
  };
}
