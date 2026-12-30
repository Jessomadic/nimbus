import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import http from 'node:http';
import {defaults} from '../runtime/config.js';
import {localChat} from '../runtime/local.js';
import {fitInferenceMessages,inferenceView} from '../runtime/inference-context.js';
import {compactConversation} from '../runtime/compact.js';

const settings={automaticCompression:true,maxHistoryChars:24000,maxToolChars:1024};
function history(){const messages=[{role:'user',content:'Original goal and constraints must stay exact.'}];for(let i=0;i<80;i++){
  if(i%10===0)messages.push({role:'user',content:'User clarification '+i});
  messages.push({role:'assistant',content:null,tool_calls:[{id:'action-'+i,type:'function',function:{name:'write_file',arguments:JSON.stringify({path:'proof-'+i,content:'A'.repeat(2000)})}}]},{role:'tool',tool_call_id:'action-'+i,content:JSON.stringify({path:'proof-'+i,content:'R'.repeat(4000)})});
}messages.push({role:'assistant',content:'Observed work retained.'},{role:'user',content:'LATEST_USER_REQUEST'});return messages;}

test('aggregate fitting keeps all user instructions, recent pairs and canonical evidence unchanged',()=>{
  const original=history(),before=JSON.stringify(original),view=fitInferenceMessages(original,{maxChars:24000,maxToolChars:1024});
  assert.ok(JSON.stringify(view).length<=24000);assert.equal(JSON.stringify(original),before);
  assert.deepEqual(view.filter(m=>m.role==='user'),original.filter(m=>m.role==='user'));
  assert.equal(view.at(-1).content,'LATEST_USER_REQUEST');assert.ok(view.some(m=>m.tool_calls?.some(call=>call.id==='action-79')));
  assert.match(view.find(m=>m.content?.startsWith('Partial inference history')).content,/not actions to replay/);
  for(const m of view.filter(m=>m.role==='tool'))assert.ok(view.some(a=>a.tool_calls?.some(call=>call.id===m.tool_call_id)));
  assert.match(JSON.stringify(view),/action-0/);
});
test('pending, uncertain, mismatched and duplicate call exchanges never disappear to fit a limit',()=>{
  for(const suffix of [
    [{role:'assistant',tool_calls:[{id:'unfinished',function:{name:'write_file',arguments:'X'.repeat(30000)}}]}],
    [{role:'assistant',tool_calls:[{id:'unknown',function:{name:'write_file',arguments:'X'.repeat(30000)}}]},{role:'tool',tool_call_id:'unknown',content:'{"uncertain":true}'}],
    [{role:'assistant',tool_calls:[{id:'expected',function:{name:'write_file',arguments:'X'.repeat(30000)}}]},{role:'tool',tool_call_id:'different',content:'{}'}],
  ])assert.throws(()=>fitInferenceMessages([...history(),...suffix],{maxChars:24000}),/unfinished actions exceed/);
});
test('disabled automatic compression asks for manual compact; oversized user text is never silently cut',()=>{
  assert.throws(()=>inferenceView(history(),{...settings,automaticCompression:false}),/Use \/compact/);
  assert.throws(()=>fitInferenceMessages([{role:'user',content:'U'.repeat(25000)}],{maxChars:24000}),/user instructions/);
});
test('local adapter fits history to the actually loaded context and reserves generation space',async t=>{
  let body;
  const server=http.createServer(async(req,res)=>{
    res.setHeader('content-type','application/json');
    if(req.url==='/api/health')return res.end('{"status":"healthy"}');
    if(req.url==='/v1/models')return res.end(JSON.stringify({object:'list',data:[{id:'local-fixture',object:'model',owned_by:'unsloth-studio',loaded:true,max_context_length:131072,context_length:8192}]}));
    if(req.url.startsWith('/api/inference/sampling-defaults')){res.statusCode=404;return res.end('{}');}
    if(req.url==='/v1/status')return res.end(JSON.stringify({active_model:'local-fixture',loaded:['local-fixture'],context_length:8192,max_context_length:131072,supports_tools:true,load_in_flight:false}));
    let raw='';for await(const chunk of req)raw+=chunk;body=JSON.parse(raw);
    res.end(JSON.stringify({model:'local-fixture',choices:[{finish_reason:'stop',message:{role:'assistant',content:'READY'}}]}));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>{server.closeAllConnections();server.close();});
  const c=structuredClone(defaults);Object.assign(c.local,{baseUrl:`http://127.0.0.1:${server.address().port}/v1`,model:'local-fixture',approvedModels:['local-fixture'],tokenEnv:'NIMBUS_UNSET_CONTEXT_FIXTURE',tokenDpapiFile:'',managed:{...c.local.managed,autoStart:false}});
  const messages=history().slice(0,31),before=JSON.stringify(messages);
  const result=await localChat(messages,{c,getConfig:()=>c,guard:async()=>{}});
  assert.equal(result.contextTokens,8192);assert.equal(body.max_tokens,4096);assert.ok(JSON.stringify(body.messages).length<(8192-4096)*2.5);
  assert.equal(body.messages[0].content,messages[0].content);assert.equal(JSON.stringify(messages),before);
});
test('manual compact archives exact history and paused checkpoints and refuses to interrupt active tasks',t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'nimbus-context-')),db=new DatabaseSync(':memory:');
  t.after(()=>{db.close();fs.rmSync(directory,{recursive:true,force:true});});
  db.exec('CREATE TABLE worker_history(bot_id INTEGER,thread TEXT,messages TEXT,updated_at INTEGER);CREATE TABLE runs(id INTEGER PRIMARY KEY,bot_id INTEGER,thread TEXT,status TEXT,checkpoint TEXT);');
  const raw=JSON.stringify(history()),checkpoint=JSON.stringify({messages:history(),steps:9,instructions:'KEEP_EXACT_BRIEF'});
  db.prepare('INSERT INTO worker_history VALUES(?,?,?,0)').run(1,'bot:1',raw);
  db.prepare('INSERT INTO runs VALUES(?,?,?,?,?)').run(11,1,'bot:1','paused',checkpoint);
  const args={query:sql=>db.prepare(sql),botId:1,thread:'bot:1',dataDir:directory,settings};
  const result=compactConversation(args),archive=JSON.parse(fs.readFileSync(result.archive,'utf8'));
  assert.equal(result.changed,true);assert.equal(archive.history,raw);assert.equal(archive.runs[0].checkpoint,checkpoint);
  assert.ok(result.afterCharacters<=24000);const retained=JSON.parse(db.prepare('SELECT checkpoint FROM runs').get().checkpoint);
  assert.equal(retained.steps,9);assert.equal(retained.instructions,'KEEP_EXACT_BRIEF');assert.equal(db.prepare('SELECT status FROM runs').get().status,'paused');
  db.prepare("UPDATE runs SET status='running'").run();assert.throws(()=>compactConversation(args),/current task/);
  assert.throws(()=>compactConversation({...args,thread:'bot:2'}),/worker chat/);
});
test('a long task with hundreds of actions and per-action budget notices still fits; real user text is untouched',()=>{
  const messages=[{role:'user',content:'Original goal.'}];
  for(let i=0;i<700;i++){
    if(i%50===0)messages.push({role:'user',content:'User clarification '+i+' '+'u'.repeat(300)});
    messages.push({role:'assistant',content:null,tool_calls:[{id:'call-'+i,type:'function',function:{name:i%3?'read_file':'ask_worker',arguments:'{"path":"x"}'}}]},{role:'tool',tool_call_id:'call-'+i,content:JSON.stringify(i%7?{ok:true}:{error:'failed'})});
    if(i%2===0)messages.push({role:'user',content:'Nimbus host budget notice: Tool budget: '+(700-i)+' attempts remain. '+'n'.repeat(500)});
  }
  messages.push({role:'user',content:'LATEST'});
  const before=JSON.stringify(messages);
  assert.throws(()=>fitInferenceMessages(messages.filter(m=>!String(m.content).startsWith('Nimbus host budget notice')).concat(Array.from({length:60},(_,i)=>({role:'user',content:'Real instruction '+i+' '+'r'.repeat(600)}))),{maxChars:24000}),/exceed model context/,'real user text is never dropped to fit');
  const view=fitInferenceMessages(messages,{maxChars:24000});
  assert.equal(JSON.stringify(messages),before,'the canonical history is not changed');
  assert.ok(JSON.stringify(view).length<=24000);
  const real=m=>m.role==='user'&&!m.content.startsWith('Nimbus host budget notice');
  assert.deepEqual(view.filter(real),messages.filter(real));
  const kept=view.filter(m=>m.role==='user'&&m.content.startsWith('Nimbus host budget notice'));
  assert.equal(kept.length,1);assert.match(kept[0].content,/Tool budget: 2 attempts remain/,'only the latest notice remains');
  const index=view.find(m=>m.content?.startsWith('Partial inference history')).content;
  const parsed=JSON.parse(index.slice(index.indexOf('\n')+1));
  assert.equal(parsed.recent.length,40);assert.equal(parsed.earlier.find(e=>e.tool==='ask_worker').firstId,'call-0');
  const total=parsed.earlier.reduce((n,e)=>n+e.returned+e.error,0)+parsed.recent.length;
  assert.ok(total>600,'every dropped action is counted');
  for(const m of view.filter(m=>m.role==='tool'))assert.ok(view.some(a=>a.tool_calls?.some(call=>call.id===m.tool_call_id)));
});
// A prompt cache (Unsloth/llama.cpp, Claude, OpenAI) only reuses an unchanged beginning.
// Trimming that moves its cut one exchange per step changes the beginning every step,
// so the whole prompt is read again each time. The cut must move in large steps.
test('trimming keeps the start of the prompt unchanged across steps so it can be cached',()=>{
  const messages=[{role:'user',content:'Original goal and constraints.'}];
  const step=i=>{messages.push({role:'assistant',content:null,tool_calls:[{id:'call-'+i,type:'function',function:{name:'read_file',arguments:JSON.stringify({path:'f'+i})}}]},{role:'tool',tool_call_id:'call-'+i,content:JSON.stringify({content:'R'.repeat(900+(i*37)%400)})});};
  let previous=null,compared=0,rereads=0;
  for(let i=0;i<260;i++){
    step(i);
    const view=fitInferenceMessages(messages,{maxChars:60000});
    assert.ok(JSON.stringify(view).length<=60000);
    const text=view.map(m=>JSON.stringify(m)).join('\n');
    if(previous!==null&&i>60){compared++;if(!text.startsWith(previous))rereads++;}
    previous=text;
  }
  assert.ok(compared>150);
  // About 2% of the budget per step: a quarter-budget cut lasts roughly a dozen steps.
  assert.ok(rereads<=compared/8,`the prompt start changed on ${rereads} of ${compared} steps`);
});
test('the same history always trims the same way, so a restarted or fallback session reuses the cache',()=>{
  const messages=[{role:'user',content:'Goal.'}];
  for(let i=0;i<120;i++)messages.push({role:'assistant',content:null,tool_calls:[{id:'c'+i,type:'function',function:{name:'read_file',arguments:'{}'}}]},{role:'tool',tool_call_id:'c'+i,content:JSON.stringify({content:'x'.repeat(1000)})});
  assert.deepEqual(fitInferenceMessages(structuredClone(messages),{maxChars:24000}),fitInferenceMessages(structuredClone(messages),{maxChars:24000}));
});
