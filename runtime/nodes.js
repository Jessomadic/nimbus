import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {DATA_DIR} from './data-dir.js';
import {Slots,localSlots,LOCAL_HOLD} from './slots.js';
import {localChat} from './local.js';
import {localError} from './local-service.js';
import {THINKING_TOKENS} from './local-cutoff.js';
import {protectToFile,unprotectWindows} from './credentials.js';
import {MAIN} from './node-config.js';
export {MAIN};

// Every computer that runs the big model is a node with a queue of its own, so all of them work at the
// same time. The main node is the connection in config.local (now Jesse-server). Further computers are
// entries in local.nodes; another PC is one more entry and nothing else changes:
//   {id, name, enabled, start:'here', port, file, images, model, contextTokens}   Nimbus starts llama-server on this PC
//   {id, name, enabled, start:'there', url, model, contextTokens}                 llama-server already answers at this address
// docs/MODEL-NODES.md says how to add one.
const slots=new Map([[MAIN,localSlots]]);
export function nodeSlots(id){if(!slots.has(id))slots.set(id,new Slots(1,{sticky:LOCAL_HOLD}));return slots.get(id);}
const keyFile=id=>path.join(DATA_DIR,'credentials','node-'+id+'.token');
const nodeUrl=n=>n.start==='here'?'http://127.0.0.1:'+n.port:String(n.url).replace(/\/+$/,'').replace(/\/v1$/,'');

// The settings as localChat sees them for one node. A node never touches the main server or its sleep timer.
export function nodeConfig(c,n){
  return {...c,local:{...c.local,node:n,nodes:[],baseUrl:nodeUrl(n)+'/v1',healthUrl:nodeUrl(n)+'/health',model:n.model,approvedModels:[n.model],contextTokens:n.contextTokens,
    external:true,serverIdleMinutes:undefined,nodeIdleMinutes:c.local.serverIdleMinutes??5,serverName:n.name,tokenEnv:'',tokenDpapiFile:keyFile(n.id)}};
}
// The owner can switch every computer off by itself: the main one with local.mainEnabled, the further ones with their own enabled.
export const mainOn=c=>c.local.mainEnabled!==false;
export function nodeList(c){
  return [...(mainOn(c)?[{id:MAIN,name:c.local.serverName||'This PC',c}]:[]),...(c.local.nodes||[]).filter(n=>n.enabled).map(n=>({id:n.id,name:n.name,c:nodeConfig(c,n)}))];
}
export const anyNode=c=>c.local.enabled!==false&&nodeList(c).length>0;

const bound=new Map(); // task -> the node that has read its prompt
const down=new Map();  // node -> {until, reason}
export const NODE_REST=3*60000;
const resting=(id,now=Date.now())=>down.get(id)?.until>now;
const sizes=new Map();  // task -> tokens of its last prompt
const coming=new Map(); // node -> the waiting task that is moving there
// Moved to a computer with a smaller window, a long conversation would have to be shortened.
const fits=(n,session)=>(sizes.get(session)||0)<=n.c.local.contextTokens*.7;
// Measured for each node: tokens a second when it reads and when it writes. Kept over a restart, because the
// first step after a start is the one that has to read most.
const speeds=new Map(),used=new Map(),holding=new Map(),seen=new Map();
const speedFile=()=>path.join(DATA_DIR,'node-speeds.json');let loaded=false;
function speedOf(id){
  if(!loaded){loaded=true;try{for(const [k,v] of Object.entries(JSON.parse(fs.readFileSync(speedFile(),'utf8'))))if(v&&typeof v==='object')speeds.set(k,{read:Number(v.read)||0,write:Number(v.write)||0});}catch{}}
  return speeds.get(id);
}
function measured(id,{read,write}){
  const old=speedOf(id)||{read:0,write:0},mix=(a,b)=>!(b>0)?a:a>0?a*.6+b*.4:b,next={read:mix(old.read,read),write:mix(old.write,write)};
  speeds.set(id,next);
  if(['read','write'].some(k=>Math.abs(next[k]-old[k])>old[k]*.1))try{fs.writeFileSync(speedFile(),JSON.stringify(Object.fromEntries(speeds)));}catch{}
}
// The seconds until this task has done a little work on that node: wait for the turn, load the model when it
// sleeps, read what the node has not read of this conversation, write. (Until 2026-12-25 coordinators always
// went to the main node: 150 seconds for a first step there, while a node that reads twelve times as fast was idle.)
const WRITES=1500,FIRST=20000,LOAD=40,NEXT_TURN=20,LONG_WAIT=600;
function secondsOn(n,{session,priority,now}){
  const {read,write}=speedOf(n.id),asleep=!(used.get(n.id)>now-(n.c.local.nodeIdleMinutes??n.c.local.serverIdleMinutes??5)*60000);
  const known=asleep?0:seen.get(session)?.get(n.id)||0,unread=Math.max(0,(sizes.get(session)||FIRST)-known)+500;
  const slots=nodeSlots(n.id),busy=slots.usedByOther(session)||(coming.get(n.id)??session)!==session;
  // With priority the next turn is its own; the step of a coordinator is short; a worker may keep the node for long.
  const wait=!busy?0:priority||holding.get(n.id)?.priority?NEXT_TURN:LONG_WAIT;
  return wait+(asleep&&!busy?LOAD:0)+unread/read+WRITES/write;
}
// Without measured speeds the role decides: coordinators and reviewers prefer the main node, workers the further ones.
const CHECKS=new Set(['orchestrator','qa-engineer','reviewer','security-reviewer']);
export const prefersMain=bot=>CHECKS.has(bot?.template);
// A task stays where its prompt is already read; it moves only when another task holds that node while a different
// one has nothing to do. With priority it gets the next turn anyway, so it does not move for that.
export function chooseNode(c,{session=null,main=false,priority=false,without=new Set(),now=Date.now()}={}){
  const all=nodeList(c).filter(n=>!without.has(n.id));
  if(!all.length)return null;
  const up=all.filter(n=>!resting(n.id,now)),usable=up.length?up:all;
  const ordered=main?usable:[...usable.filter(n=>n.id!==MAIN),...usable.filter(n=>n.id===MAIN)];
  const roomy=usable.filter(n=>fits(n,session)),timed=roomy.length?roomy:usable;
  if(session&&timed.length>1&&timed.every(n=>speedOf(n.id)?.read>0&&speedOf(n.id).write>0)){
    const list=timed.map(n=>({n,s:secondsOn(n,{session,priority,now})})).sort((a,b)=>a.s-b.s),stay=list.find(x=>x.n.id===bound.get(session));
    return stay&&stay.s<=list[0].s*1.2+5?stay.n:list[0].n; // a small gain is not worth a move
  }
  const free=n=>!nodeSlots(n.id).usedByOther(session)&&(coming.get(n.id)??session)===session,last=usable.find(n=>n.id===bound.get(session));
  if(last&&(priority||free(last)))return last;
  const waiting=n=>{const s=nodeSlots(n.id).snapshot();return s.active+s.queued;};
  return ordered.find(n=>free(n)&&fits(n,session))||last||ordered.find(free)||[...ordered].sort((a,b)=>waiting(a)-waiting(b))[0];
}
// The thinking limit of local-cutoff.js is made for 24 tokens a second, where 4,000 take almost three minutes. On a
// computer that is measured to be twice as fast the same patience is worth more: step 10 of task 3162 was cut off three
// times within a minute there. The limit stays inside what is reserved for one answer.
const FAST=48,MOST=7000;
export const thinkingFor=(id,tokens)=>tokens&&speedOf(id)?.write>=FAST?Math.min(MOST,tokens*2):tokens;
// A task that waits for its turn moves when another computer has nothing to do in the meantime. (A review waited
// twelve minutes for the server on 2026-12-25 while the PC, four times as fast, was idle.) To a slower computer it
// goes only after a while: reading the conversation again there takes minutes.
export const LOOK_EVERY=2000,SLOWER_AFTER=3*60000;
function turnAt(node,{c,session,main,priority,without},every){
  const slots=nodeSlots(node.id),hold=work=>()=>{if(session)holding.set(node.id,{session,priority});return work();};
  if(!session||priority||nodeList(c).length<2)return {use:(signal,work,key,first)=>slots.use(signal,hold(work),key,first)};
  return {use:async(signal,work,key,first)=>{
    const leave=new AbortController(),since=Date.now();let started=false;
    const timer=setInterval(()=>{
      if(started)return;const other=chooseNode(c,{session,main,without});
      if(!other||other.id===node.id||nodeSlots(other.id).usedByOther(session))return;
      const [to,here]=[speedOf(other.id),speedOf(node.id)];
      if(!(to?.read&&here?.read)&&(to?.write??0)<(here?.write??0)&&Date.now()-since<SLOWER_AFTER)return;
      coming.set(other.id,session);leave.abort(Object.assign(new Error('Another computer is free'),{code:'node_moved'}));
    },every);
    try{return await slots.use(AbortSignal.any([leave.signal,...(signal?[signal]:[])]),()=>{started=true;clearInterval(timer);return hold(work)();},key,first);}finally{clearInterval(timer);}
  }};
}
const lost=error=>['local_unreachable','local_load_failed','local_auth'].includes(error?.code)||error?.code==='local_http'&&/\(5\d\d\)/.test(error.message);
// One answer from whichever node fits. A node that does not answer rests for some minutes and another one takes over.
export async function nodeChat(messages,{c,session=null,main=false,priority=false,onProgress=null,signal,thinkingTokens=THINKING_TOKENS,...options},{chat=localChat,every=LOOK_EVERY}={}){
  const without=new Set();
  for(;;){
    const node=chooseNode(c,{session,main,priority,without});
    if(!node)throw localError('local_disabled','Every local model is switched off');
    if(session)bound.set(session,node.id);
    try{
      const answer=await chat(messages,{...options,thinkingTokens:thinkingFor(node.id,thinkingTokens),c:node.c,session,signal,priority,slots:turnAt(node,{c,session,main,priority,without},every),onProgress:onProgress&&(value=>onProgress({...value,node:node.name}))});
      down.delete(node.id);const prompt=answer.usage?.prompt_tokens||0,fresh=prompt-(answer.usage?.prompt_tokens_details?.cached_tokens||0);
      // Reading a few hundred tokens says nothing about the speed.
      measured(node.id,{write:answer.tokensPerSecond,read:fresh>4000?answer.readTokensPerSecond:0});read(session,node.id,prompt);
      return {...answer,node:node.name};
    }catch(error){
      if(error?.code==='node_moved'&&!signal?.aborted)continue;
      if(error&&typeof error==='object')error.node=node.name;
      if(error?.usage?.prompt_tokens)read(session,node.id,error.usage.prompt_tokens);
      if(signal?.aborted||!lost(error))throw error;
      without.add(node.id);
      if(!chooseNode(c,{session,without}))throw error;
      down.set(node.id,{until:Date.now()+NODE_REST,reason:error.message});
    }finally{for(const [id,task] of coming)if(task===session&&id===node.id)coming.delete(id);}
  }
}
function read(session,id,prompt){
  used.set(id,Date.now());if(!session||!prompt)return;
  sizes.set(session,prompt);if(!seen.has(session))seen.set(session,new Map());seen.get(session).set(id,prompt);
}
// A coordinator waits for a worker: others may use its node, but what it has read there is remembered.
export function restNode(session){bound.delete(session);for(const s of slots.values())s.finish(session);}
// The task has ended: no node is kept for it any more.
export function releaseNode(session){bound.delete(session);sizes.delete(session);seen.delete(session);for(const [id,task] of coming)if(task===session)coming.delete(id);for(const s of slots.values())s.finish(session);}
// A coordinator that is needed gets the next turn on the node where it works.
export function yieldNode(session){nodeSlots(bound.get(session)||MAIN).yieldTo(session);}
export function nodeQueues(c){return nodeList(c).map(n=>({id:n.id,name:n.name,...nodeSlots(n.id).snapshot()}));}
export function forgetNodes(){for(const m of [bound,down,speeds,sizes,coming,used,holding,seen])m.clear();loaded=true;}

// ---------- a node that Nimbus starts itself
export function nodeProgram(){return path.join(os.homedir(),'.unsloth','llama.cpp','build','bin','Release',process.platform==='win32'?'llama-server.exe':'llama-server');}
// The key goes through the environment, never into the command line, where every program can read it.
// moe-cache-mib auto keeps the busiest expert parts on the graphics card; it refuses to work together with -ot.
// draft-mtp lets the model guess one token ahead. sleep-idle-seconds frees all memory by itself.
export function nodeArgs(n,{idleMinutes=5,log=null}={}){
  return ['-m',n.file,'--alias',n.model,'--host','127.0.0.1','--port',String(n.port),'--parallel','1','-c',String(n.contextTokens),'--no-context-shift','--flash-attn','on',
    '--fit','on','--fit-ctx',String(n.contextTokens),'--fit-target',String(n.keepFreeMiB??1536),'--moe-cache-mib','auto','--load-mode','mmap','--lazy-mode','on',
    '--spec-type','draft-mtp','--spec-draft-n-max',String(n.draftTokens??1),'--jinja','--reasoning','on','--chat-template-kwargs','{"preserve_thinking": true}',
    ...(n.images?['--mmproj',n.images,'--no-mmproj-offload']:[]),'--sleep-idle-seconds',String(Math.round(idleMinutes*60)),'--no-webui','--log-verbosity','2',...(log?['--log-file',log]:[])];
}
async function health(n,timeoutMs=2500){
  try{const r=await fetch(nodeUrl(n)+'/health',{redirect:'error',signal:AbortSignal.timeout(timeoutMs)});await r.body?.cancel();return r.ok?'ok':r.status===503?'loading':'odd';}
  catch(error){return error?.name==='TimeoutError'?'busy':'off';}
}
async function nodeKey(n){
  const file=keyFile(n.id);
  if(!fs.existsSync(file)){if(n.start!=='here')throw localError('local_auth',n.name+' has no saved key');await protectToFile(randomBytes(24).toString('hex'),file);}
  return unprotectWindows(file);
}
const starting=new Map();
async function startNode(n,idleMinutes,launch){
  const program=nodeProgram();
  for(const file of [program,n.file,...(n.images?[n.images]:[])])if(!fs.existsSync(file))throw localError('local_unreachable',`${n.name} cannot start: ${file} is missing`);
  const log=path.join(DATA_DIR,'logs','node-'+n.id+'.log');fs.mkdirSync(path.dirname(log),{recursive:true});
  const child=launch(program,nodeArgs(n,{idleMinutes,log}),{detached:true,stdio:'ignore',windowsHide:true,env:{...process.env,LLAMA_API_KEY:await nodeKey(n)}});
  let ended=null;child.once('error',error=>{ended=error.message;});child.once('exit',code=>{ended??='exit code '+code;});child.unref?.();
  // No deadline: reading 26 GB from disk takes as long as it takes. It ends when the program answers or ends.
  for(;;){
    if(ended!==null)throw localError('local_load_failed',`${n.name} could not start the model (${ended}); see ${log}`);
    if(await health(n)==='ok')return;
    await delay(1000);
  }
}
// Ready to answer: running, starting up, or started now. Several tasks share one start.
export async function ensureNode(c,signal,{launch=spawn}={}){
  const n=c.local.node;
  for(;;){
    signal?.throwIfAborted();
    const state=await health(n);
    if(state==='ok'||state==='busy')return;
    if(state==='off'||state==='odd'){
      if(n.start!=='here'||state==='odd')throw localError('local_unreachable',`${n.name} does not answer at ${nodeUrl(n)}`);
      if(!starting.has(n.id))starting.set(n.id,startNode(n,c.local.nodeIdleMinutes??5,launch).finally(()=>starting.delete(n.id)));
      await starting.get(n.id);return;
    }
    await delay(1000,undefined,{signal});
  }
}
// For the settings window: what each further node is doing now.
export async function nodeStates(c,{ask=fetch}={}){
  return Promise.all((c.local.nodes||[]).map(async n=>{
    const base={id:n.id,role:'node',name:n.model.replace(/-\d{5}-of-\d{5}$/,''),place:n.name,contextTokens:n.contextTokens,enabled:n.enabled!==false};
    if(!base.enabled)return {...base,state:'off'};
    if(starting.has(n.id))return {...base,state:'waking'};
    const state=await health(n,1500);
    if(state==='loading')return {...base,state:'loading'};
    if(state==='off')return {...base,state:n.start==='here'?'asleep':'off',...(resting(n.id)?{state:'off',reason:down.get(n.id).reason}:{})};
    if(state==='odd')return {...base,state:'off'};
    try{const r=await ask(nodeUrl(n)+'/props',{headers:{authorization:'Bearer '+await nodeKey(n)},signal:AbortSignal.timeout(1500)});return {...base,state:(await r.json()).is_sleeping?'asleep':'ready'};}
    catch{return {...base,state:'ready'};}
  }));
}
