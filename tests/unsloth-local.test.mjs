import test from 'node:test';
import assert from 'node:assert/strict';
import {usageTotals} from '../runtime/usage.js';
import {inspectImage} from '../runtime/workbench.js';
import http from 'node:http';
import {EventEmitter} from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nimbus-unsloth-'));
process.env.NIMBUS_CONFIG=path.join(dir,'config.json');
process.env.NIMBUS_DATA=path.join(dir,'data');
process.env.NIMBUS_TEST_UNSLOTH_KEY='fixture-key';
const {defaults}=await import('../runtime/config.js');
const {localChat,localCatalog,localAvailability,releaseLocalSession}=await import('../runtime/local.js');
const {ensureModel,ensureServer,portWait,probeHealth}=await import('../runtime/local-service.js');

// A fake Unsloth Studio API: bearer auth on /v1/*, unauthenticated /api/health.
async function fake(state={}){
  const s={loaded:[],loads:[],unloads:0,chats:0,loadDelay:0,loadError:null,chatDelay:0,healthDelay:0,ctx:8192,slots:1,variant:'Q4-default',lastUsed:null,key:'fixture-key',...state};
  const server=http.createServer(async(req,res)=>{
    const json=(code,body)=>{res.writeHead(code,{'content-type':'application/json'});res.end(JSON.stringify(body));};
    if(req.url==='/api/health'){if(s.healthDelay)await new Promise(r=>setTimeout(r,s.healthDelay));return json(200,{status:'healthy'});}
    if(req.headers.authorization!=='Bearer '+s.key)return json(401,{error:{message:'Invalid token payload',type:'authentication_error'}});
    let raw='';for await(const chunk of req)raw+=chunk;
    const active=s.loaded[0]||null;
    if(req.url==='/v1/models')return json(200,{object:'list',data:['m/one','m/two'].map(id=>({id,object:'model',owned_by:'unsloth-studio',loaded:s.loaded.includes(id),status:{value:s.loaded.includes(id)?'loaded':'unloaded'},native_context_length:262144,...(s.loaded.includes(id)?{context_length:s.ctx,max_context_length:Math.max(65536,s.ctx)}:{})}))});
    if(req.url==='/v1/status')return json(200,{active_model:active,loaded:s.loaded,context_length:active?s.ctx:null,max_context_length:active?Math.max(65536,s.ctx):null,parallel_slots:active?s.slots:null,gguf_variant:active?s.variant:null,supports_tools:!!active,load_in_flight:false});
    if(req.url==='/api/settings/last-local-model')return json(200,s.lastUsed||{id:null});
    if(req.url.startsWith('/api/inference/sampling-defaults')){s.samplingLookups=(s.samplingLookups||0)+1;if(s.noSampling)return json(404,{error:'not found'});return json(200,{temperature:1.0,top_p:0.95,top_k:20,min_p:0.0,presence_penalty:0.0});}
    if(req.url==='/v1/load-progress')return json(200,{phase:null,bytes_loaded:0,bytes_total:0,fraction:0,warning:null});
    if(req.url==='/v1/load'){
      s.loads.push(JSON.parse(raw));
      if(s.loadDelay)await new Promise(r=>setTimeout(r,s.loadDelay));
      if(s.loadError)return json(500,{error:{message:s.loadError,type:'api_error'}});
      const load=JSON.parse(raw);s.loaded=[load.model_path];s.ctx=load.max_seq_length||8192;s.slots=load.n_parallel||2;s.variant=load.gguf_variant||'Q4-default';return json(200,{status:'loaded',model:s.loaded[0]});
    }
    if(req.url==='/v1/unload'){s.unloads++;s.loaded=[];return json(200,{status:'unloaded'});
    }
    if(req.url==='/v1/chat/completions'){
      s.chats++;s.lastChat=JSON.parse(raw);
      if(s.chatDelay)await new Promise(r=>setTimeout(r,s.chatDelay));
      if(s.stream&&s.lastChat.stream){res.writeHead(200,{'content-type':'text/event-stream'});for(const [ms,text] of s.stream){await new Promise(r=>setTimeout(r,ms));res.write(text);}return res.end();}
      return json(200,{model:active,choices:[{finish_reason:'stop',message:{role:'assistant',content:'ready'}}],usage:{prompt_tokens:3,completion_tokens:1}});
    }
    json(404,{error:'not found'});
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const port=server.address().port;
  return {s,port,close:()=>{server.closeAllConnections();return new Promise(r=>server.close(r));}};
}
const cfg=(port,{managed,...extra}={})=>{
  const c=structuredClone(defaults);
  Object.assign(c.local,{enabled:true,baseUrl:`http://127.0.0.1:${port}/v1`,healthUrl:`http://127.0.0.1:${port}/api/health`,model:'m/one',approvedModels:['m/one'],tokenEnv:'NIMBUS_TEST_UNSLOTH_KEY',tokenDpapiFile:'',...extra});
  c.local.managed={...c.local.managed,autoStart:false,...(managed||{})};
  return c;
};
const user=[{role:'user',content:'hi'}];
const noGuard=async()=>{};

test('catalog parses Unsloth /v1/models and /v1/status into the shape Nimbus consumes',async t=>{
  const f=await fake({loaded:['m/two']});t.after(f.close);
  const catalog=await localCatalog(cfg(f.port));
  assert.equal(catalog.ok,true);
  assert.deepEqual(catalog.models.find(m=>m.id==='m/one'),{id:'m/one',loaded:false,toolCapable:undefined,contextTokens:undefined,nativeContextTokens:262144,instances:[]});
  assert.deepEqual(catalog.models.find(m=>m.id==='m/two'),{id:'m/two',loaded:true,toolCapable:true,contextTokens:65536,nativeContextTokens:262144,parallelSlots:1,variant:'Q4-default',instances:[{id:'m/two',context:8192}]});
});
test('an unloaded configured model is loaded through POST /v1/load before the chat, and the loaded context caps the request',async t=>{
  const f=await fake();t.after(f.close);
  const result=await localChat(user,{c:cfg(f.port),guard:noGuard});
  assert.equal(result.message.content,'ready');
  assert.equal(f.s.loads.length,1);
  assert.equal(f.s.loads[0].model_path,'m/one');assert.equal(f.s.loads[0].force_cancel_active,false,'a load never cuts off a generating chat');assert.equal(f.s.loads[0].max_seq_length,131072);
  assert.equal(result.contextTokens,131072);assert.equal(f.s.chats,1);
  await localChat(user,{c:cfg(f.port),guard:noGuard});
  assert.equal(f.s.loads.length,1,'an already loaded model is not loaded again');
});
test('a rejected API key surfaces Unsloth: API key rejected (401) with code local_auth',async t=>{
  const f=await fake({key:'a-different-key'});t.after(f.close);
  await assert.rejects(localChat(user,{c:cfg(f.port),guard:noGuard}),e=>e.code==='local_auth'&&/^Unsloth: API key rejected \(401\)/.test(e.message));
  assert.equal((await localCatalog(cfg(f.port))).code,'local_auth');
  const known=await localAvailability(cfg(f.port),{fresh:true});
  assert.equal(known.available,false);assert.equal(known.code,'local_auth');
});
test('an unreachable server reports local_unreachable, with the start failure when auto-start is on',async()=>{
  const blocker=http.createServer();await new Promise(r=>blocker.listen(0,'127.0.0.1',r));const port=blocker.address().port;await new Promise(r=>blocker.close(r));
  await assert.rejects(localChat(user,{c:cfg(port),guard:noGuard}),e=>e.code==='local_unreachable'&&e.message.startsWith('Unsloth: not running at 127.0.0.1:'+port)&&/auto-start is disabled/.test(e.message));
  const missing=path.join(dir,'no-such-unsloth.exe');
  await assert.rejects(localChat(user,{c:cfg(port,{managed:{autoStart:true,unslothBin:missing}}),guard:noGuard}),e=>e.code==='local_unreachable'&&/and could not be started \(.*no-such-unsloth\.exe does not exist\)/.test(e.message));
  const status=await localAvailability(cfg(port),{fresh:true});
  assert.equal(status.available,false);assert.match(status.reason,/^Unsloth: not running/);
  assert.equal((await localCatalog(cfg(port))).code,'local_unreachable');
});
test('a computer without a free port waits instead of giving up, and stopping the task still works',async t=>{
  const f=await fake({loaded:['m/one']});t.after(f.close);const c=cfg(f.port),s=f.s,before=portWait.ms;portWait.ms=5;t.after(()=>{portWait.ms=before;});
  const real=http.request;let refused=0,limit=6;
  t.mock.method(http,'request',(...args)=>{if(refused>=limit)return real(...args);refused++;const req=new EventEmitter();req.end=()=>queueMicrotask(()=>req.emit('error',Object.assign(new Error('connect EADDRINUSE'),{code:'EADDRINUSE'})));req.destroy=()=>{};return req;});
  const r=await localChat(user,{c,guard:noGuard});assert.equal(refused,6);assert.equal(s.chats,1);assert.ok(r);
  limit=Infinity;const stop=new AbortController();setTimeout(()=>stop.abort(new Error('stopped by the owner')),60);
  await assert.rejects(localChat(user,{c,guard:noGuard,signal:stop.signal}),/stopped by the owner/);
  // Another failure is still reported at once.
  t.mock.method(globalThis,'fetch',async()=>{throw Object.assign(new TypeError('fetch failed'),{cause:{code:'EADDRINUSE'}});});
  assert.deepEqual(await probeHealth(c).then(x=>[x.ok,x.busy]),[false,true]);
});
test('pure thinking is ended after a while and handed back whole; an answer that acts is not',async t=>{
  const piece=delta=>'data: '+JSON.stringify({model:'m/one',choices:[{delta}]})+'\n\n',many=(n,delta)=>Array.from({length:n},(_,i)=>piece(delta(i))).join('');
  const f=await fake({loaded:['m/one'],ctx:65536,stream:[[0,'data: '+JSON.stringify({model:'m/one',choices:[],prompt_progress:{total:50000,cache:48000,processed:50000,time_ms:900}})+'\n\n'+many(4100,i=>({reasoning_content:'t'+i+' '}))],[60000,piece({content:'too late'})]]});t.after(f.close);const c=cfg(f.port);
  const started=Date.now(),error=await localChat(user,{c,guard:noGuard,onProgress(){}}).then(()=>null,e=>e);
  assert.equal(error.code,'local_truncated');assert.equal(error.kind,'thinking');assert.match(error.partial.thinking,/^t0 t1 /);assert.match(error.partial.thinking,/ t40\d\d$/);assert.ok(error.usage.completion_tokens>4000);assert.deepEqual(usageTotals(error.usage),{input:50000,cached:48000,cacheWrite:0,output:error.usage.completion_tokens},'what the cache served is not counted as read again');assert.ok(Date.now()-started<20000,'it did not wait for the end');
  const short=await localChat(user,{c,guard:noGuard,onProgress(){},thinkingTokens:2000}).then(()=>null,e=>e);
  assert.equal(short.kind,'thinking');assert.ok(short.usage.completion_tokens>2000&&short.usage.completion_tokens<4000,'after a cut only a short thought');assert.equal(f.s.lastChat.chat_template_kwargs?.enable_thinking,undefined);
  // The same length with a tool call or a text in it is work, not a thought without end.
  f.s.stream=[[0,many(3000,()=>({reasoning_content:'t '}))+many(8100,()=>({content:'w '}))+'data: '+JSON.stringify({choices:[{delta:{},finish_reason:'stop'}],usage:{prompt_tokens:3,completion_tokens:11100}})+'\n\n'+'data: [DONE]\n\n']];
  assert.equal((await localChat(user,{c,guard:noGuard,onProgress(){}})).message.content.length,16200);
  // The owner stopping the task stays a stop.
  f.s.stream=[[0,many(100,()=>({reasoning_content:'t '}))],[60000,'']];const stop=new AbortController();setTimeout(()=>stop.abort(new Error('stopped by the owner')),200);
  await assert.rejects(localChat(user,{c,guard:noGuard,onProgress(){},signal:stop.signal}),e=>e.kind!=='thinking');
});
test('whoever judges a picture gets twice the room to think, but never more than one answer holds',async t=>{
  const piece=delta=>'data: '+JSON.stringify({model:'m/one',choices:[{delta}]})+'\n\n',long=n=>[[0,Array.from({length:n},(_,i)=>piece({reasoning_content:'t'+i+' '})).join('')],[60000,piece({content:'too late'})]];
  const f=await fake({loaded:['m/one'],ctx:65536,stream:long(9000)});t.after(f.close);const c=cfg(f.port),dir=fs.mkdtempSync(path.join(os.tmpdir(),'nimbus-look-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'a.png');fs.writeFileSync(file,Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==','base64'));
  const looked=[...user,{role:'assistant',content:'',tool_calls:[{id:'v1',type:'function',function:{name:'view_image',arguments:'{}'}}]},{role:'tool',tool_call_id:'v1',content:JSON.stringify(inspectImage(file))}];
  const thought=async(messages,o={})=>(await localChat(messages,{c,guard:noGuard,onProgress(){},...o}).then(()=>null,e=>e)).usage.completion_tokens,near=(n,want)=>assert.ok(n>want&&n<want+900,n+' instead of '+want);
  near(await thought(user),4000);near(await thought(looked),8000);near(await thought(looked,{thinkingTokens:2000}),4000);near(await thought(looked,{thinkingTokens:7000}),8240);
  fs.appendFileSync(file,'x');near(await thought(looked),4000);
});
test('concurrent callers share one server probe and one model load',async t=>{
  const f=await fake({loadDelay:150});t.after(f.close);
  const c=cfg(f.port);
  await Promise.all([ensureServer(c),ensureServer(c)]);
  await Promise.all([ensureModel(c,'m/one'),ensureModel(c,'m/one'),ensureModel(c,'m/one')]);
  assert.equal(f.s.loads.length,1);
  const g=await fake({loadDelay:150});t.after(g.close);
  const results=await Promise.all([localChat(user,{c:cfg(g.port),guard:noGuard}),localChat(user,{c:cfg(g.port),guard:noGuard})]);
  assert.deepEqual(results.map(r=>r.message.content),['ready','ready']);assert.equal(g.s.loads.length,1);assert.equal(g.s.chats,2);
});
test('a server-side load failure is reported truthfully with code local_load_failed',async t=>{
  const f=await fake({loadError:'Some Ollama models do not work with llama.cpp.'});t.after(f.close);
  await assert.rejects(localChat(user,{c:cfg(f.port),guard:noGuard}),e=>e.code==='local_load_failed'&&e.message==='Unsloth: model m/one failed to load (Some Ollama models do not work with llama.cpp.)');
  assert.equal((await localAvailability(cfg(f.port),{fresh:true})).available,false);
});
// Local work has no fixed time limit: a slow model is still working. The owner's
// stop (the run's signal) is what ends it.
test('a chat that takes longer than the old timeoutSeconds still completes',async t=>{
  const f=await fake({loaded:['m/one'],ctx:131072,chatDelay:2500});t.after(f.close);
  const result=await localChat(user,{c:cfg(f.port,{timeoutSeconds:1}),guard:noGuard});
  assert.equal(result.message.content,'ready');
});
test('stopping the task still cancels a long local chat',async t=>{
  const f=await fake({loaded:['m/one'],ctx:131072,chatDelay:5000});t.after(f.close);
  const controller=new AbortController();setTimeout(()=>controller.abort(new Error('stopped by owner')),300);
  const started=Date.now();
  await assert.rejects(localChat(user,{c:cfg(f.port),guard:noGuard,signal:controller.signal}),/stopped by owner/);
  assert.ok(Date.now()-started<3000);
});
test('the model loads GPU first, then RAM, then disk, with one slot and the full context',async t=>{
  const f=await fake();t.after(f.close);
  await localChat(user,{c:cfg(f.port),guard:noGuard});
  const load=f.s.loads[0];
  assert.equal(load.gpu_memory_mode,'manual');assert.equal(load.gpu_layers,-1,'llama.cpp --fit fills VRAM and leaves the rest in RAM');
  assert.equal(load.load_mode,'mmap','weights stay memory-mapped from disk when RAM is short');
  assert.equal(load.n_parallel,1);assert.equal(load.max_seq_length,131072);
});
// The owner loaded a Q5 in Unsloth Studio; Nimbus later loaded its default variant (Q4)
// instead. A model someone else loaded is used as it is; Nimbus never reloads or replaces it.
test('a model the owner loaded is never reloaded or replaced, even with a small window or split slots',async t=>{
  const f=await fake({loaded:['m/one'],ctx:16384,slots:2,variant:'Q5-owner'});t.after(f.close);
  const c=cfg(f.port);
  for(let agent=0;agent<4;agent++){const r=await localChat(user,{c,guard:noGuard});assert.equal(r.message.content,'ready');assert.equal(r.contextTokens,8192,'each of the 2 slots gets half of the 16384 window');}
  assert.equal(f.s.loads.length,0,'not reloaded');assert.equal(f.s.unloads,0);assert.equal(f.s.variant,'Q5-owner');
});
test('a model Nimbus loaded itself may be reloaded once with new settings, keeping its variant',async t=>{
  const f=await fake({lastUsed:{id:'m/one',gguf_variant:'Q5-owner'}});t.after(f.close);
  await localChat(user,{c:cfg(f.port,{contextTokens:8192,managed:{loadContextTokens:8192}}),guard:noGuard});
  assert.equal(f.s.loads.length,1);assert.equal(f.s.ctx,8192);
  for(let i=0;i<3;i++)await localChat(user,{c:cfg(f.port),guard:noGuard});
  assert.equal(f.s.loads.length,2,'one reload for the larger window, then reused');
  assert.equal(f.s.loads[1].gguf_variant,'Q5-owner','the reload keeps the loaded variant');assert.equal(f.s.ctx,131072);
});
test('when nothing is loaded Nimbus loads the variant the owner last chose in Unsloth',async t=>{
  const f=await fake({lastUsed:{id:'m/one',kind:'gguf',gguf_variant:'UD-Q5_K_XL'}});t.after(f.close);
  await localChat(user,{c:cfg(f.port),guard:noGuard});
  assert.equal(f.s.loads[0].model_path,'m/one');assert.equal(f.s.loads[0].gguf_variant,'UD-Q5_K_XL');
});
test('a variant named in the settings wins, and a last choice for another model is ignored',async t=>{
  const f=await fake({lastUsed:{id:'m/two',gguf_variant:'Q2'}});t.after(f.close);
  await localChat(user,{c:cfg(f.port,{model:'m/one:UD-Q8_K_XL',approvedModels:['m/one:UD-Q8_K_XL']}),guard:noGuard});
  assert.equal(f.s.loads[0].model_path,'m/one');assert.equal(f.s.loads[0].gguf_variant,'UD-Q8_K_XL');
  const g=await fake({lastUsed:{id:'m/two',gguf_variant:'Q2'}});t.after(g.close);
  await localChat(user,{c:cfg(g.port),guard:noGuard});
  assert.equal(g.s.loads[0].gguf_variant,undefined,'no variant chosen for m/one, so Unsloth decides');
});
test('Nimbus keeps the model loaded between agents by default',()=>{
  assert.equal(defaults.local.managed.idleUnloadMinutes,0);
});
test('full GPU memory or RAM does not refuse local work: it spills to RAM and disk instead',async t=>{
  const f=await fake({loaded:['m/one'],ctx:131072});t.after(f.close);
  // The lowest allowed ceiling: any real machine is above it.
  const result=await localChat(user,{c:cfg(f.port,{resourceCeiling:10})});
  assert.equal(result.message.content,'ready');
});
test('a slow health check on a running server does not start a second server',async t=>{
  const f=await fake({loaded:['m/one'],ctx:131072,healthDelay:2500});t.after(f.close);
  const missing=path.join(dir,'no-such-unsloth.exe');
  const result=await localChat(user,{c:cfg(f.port,{managed:{autoStart:true,unslothBin:missing}}),guard:noGuard});
  assert.equal(result.message.content,'ready');
});
test('two agents on the one local slot are not interleaved step by step, so each keeps its prompt cache',async t=>{
  const f=await fake({loaded:['m/one'],ctx:131072,chatDelay:10});t.after(f.close);
  const seen=[];const server=f.s;
  const agent=async name=>{for(let i=1;i<=4;i++){await localChat([{role:'user',content:name+i}],{c:cfg(f.port),guard:noGuard,session:'run:'+name});seen.push(server.lastChat.messages[0].content);await new Promise(r=>setTimeout(r,3));}releaseLocalSession('run:'+name);};
  await Promise.all([agent('A'),agent('B')]);
  assert.equal(seen.length,8);
  const switches=seen.filter((x,i)=>i&&x[0]!==seen[i-1][0]).length;
  assert.ok(switches<=1,'agents were interleaved: '+seen.join(','));
});
// A fixed low temperature makes Qwen-family models repeat themselves endlessly; the model
// maker's recommended sampling (from Unsloth) is used instead, looked up once per model.
test('chats use the model maker recommended sampling, looked up once, not a fixed low temperature',async t=>{
  const f=await fake({loaded:['m/one'],ctx:131072});t.after(f.close);
  const c=cfg(f.port);
  await localChat(user,{c,guard:noGuard});await localChat(user,{c,guard:noGuard});
  const body=f.s.lastChat;
  assert.equal(body.temperature,1.0);assert.equal(body.top_p,0.95);assert.equal(body.top_k,20);assert.equal(body.min_p,0.0);
  assert.equal(f.s.samplingLookups,1,'looked up once per model, not per step');
});
test('without a recommendation the server default sampling is used, and structured routing stays low',async t=>{
  const f=await fake({loaded:['m/one'],ctx:131072,noSampling:true});t.after(f.close);
  await localChat(user,{c:cfg(f.port),guard:noGuard});
  assert.equal(f.s.lastChat.temperature,undefined,'no forced 0.2');
  await localChat(user,{c:cfg(f.port),guard:noGuard,jsonSchema:{type:'object',properties:{},additionalProperties:false}});
  assert.equal(f.s.lastChat.temperature,0.2);
});
const sse=value=>'data: '+JSON.stringify(value)+'\n\n',piece=delta=>sse({model:'m/one',choices:[{index:0,delta,finish_reason:null}]});
const progress=(processed,time_ms)=>sse({choices:[{index:0,delta:{role:'assistant',content:null}}],prompt_progress:{total:1000,cache:400,processed,time_ms}});
test('writing speed never contains the time spent reading, and progress is reported while it runs',async t=>{
  const words=Array.from({length:12},(_,i)=>[40,piece({content:'w'+i+' '})]);
  const f=await fake({loaded:['m/one'],ctx:131072,stream:[[300,progress(700,300)],[300,progress(1000,600)],[0,': keep-alive\n\n'],...words,[0,sse({choices:[{index:0,delta:{},finish_reason:'stop'}]})],[0,sse({choices:[],usage:{prompt_tokens:1000,completion_tokens:12}})],[0,'data: [DONE]\n\n']]});t.after(f.close);
  const seen=[],r=await localChat(user,{c:cfg(f.port),guard:noGuard,onProgress:v=>seen.push(v)});
  assert.equal(r.message.content,words.map((_,i)=>'w'+i+' ').join(''));assert.equal(r.usage.completion_tokens,12);
  assert.ok(r.tokensPerSecond>12&&r.tokensPerSecond<30,'about 25 per second, not 12 in 1.1 s: '+r.tokensPerSecond);assert.equal(r.readTokensPerSecond,1000,'600 new tokens in 0.6 s; cached ones do not count');
  assert.deepEqual(seen.slice(0,3).map(v=>v.phase),['waiting','starting','reading']);assert.ok(seen.every(v=>v.model==='m/one'));
  assert.ok(seen.some(v=>v.phase==='reading'&&v.processed===700&&v.total===1000&&v.tps===1000));assert.ok(seen.some(v=>v.phase==='writing'));
});
test('the speed measured by the server itself wins',async t=>{
  const f=await fake({loaded:['m/one'],ctx:131072,stream:[[0,piece({content:'a'})],[0,piece({content:'b'})],[0,sse({choices:[{index:0,delta:{},finish_reason:'stop'}],usage:{completion_tokens:2},timings:{predicted_per_second:24.53,prompt_per_second:130.39,predicted_n:2}})]]});t.after(f.close);
  const r=await localChat(user,{c:cfg(f.port),guard:noGuard,onProgress(){}});assert.equal(r.tokensPerSecond,24.5);assert.equal(r.readTokensPerSecond,130.4);
});
test('a streamed tool call arrives whole, also when it is cut inside a character',async t=>{
  const bytes=Buffer.from(piece({tool_calls:[{index:0,function:{arguments:'"Zürich"}'}}]})),cut=bytes.indexOf(0xc3)+1;
  const f=await fake({loaded:['m/one'],ctx:131072,stream:[[0,piece({reasoning_content:'think'})],[0,piece({tool_calls:[{index:0,id:'c1',type:'function',function:{name:'look',arguments:'{"city":'}}]})],[0,bytes.subarray(0,cut)],[30,bytes.subarray(cut)],[0,piece({tool_calls:[{index:1,id:'c2',type:'function',function:{name:'wait',arguments:'{}'}}]})],[0,sse({choices:[{index:0,delta:{},finish_reason:'tool_calls'}]})]]});t.after(f.close);
  const r=await localChat(user,{c:cfg(f.port),guard:noGuard,onProgress(){}});
  assert.deepEqual(r.message.tool_calls,[{id:'c1',type:'function',function:{name:'look',arguments:'{"city":"Zürich"}'}},{id:'c2',type:'function',function:{name:'wait',arguments:'{}'}}]);assert.equal(r.message.reasoning_content,'think');
});
test('an answer that breaks off or reports an error is never taken as finished',async t=>{
  for(const stream of [[[0,piece({content:'half'})]],[[0,piece({content:'half'})],[0,sse({error:{message:'engine stopped'}})]],[[0,'data: {"choices":[{"del\n\n'],[0,sse({choices:[{delta:{},finish_reason:'stop'}]})]]]){
    const f=await fake({loaded:['m/one'],ctx:131072,stream});
    try{await assert.rejects(localChat(user,{c:cfg(f.port),guard:noGuard,onProgress(){}}),{code:'local_http'});}finally{await f.close();}
  }
});
test('a server that does not stream still answers; then no speed is claimed',async t=>{
  const f=await fake({loaded:['m/one'],ctx:131072,chatDelay:50});t.after(f.close);
  const r=await localChat(user,{c:cfg(f.port),guard:noGuard,onProgress(){}});assert.equal(r.message.content,'ready');assert.equal(r.tokensPerSecond,undefined);
});
test('availability is cached for about 15 seconds',async t=>{
  const f=await fake();const c=cfg(f.port);
  assert.equal((await localAvailability(c,{fresh:true})).available,true);
  await f.close();
  assert.equal((await localAvailability(c)).available,true,'cached result is served without a new probe');
  assert.equal((await localAvailability(c,{fresh:true})).available,false);
  assert.equal((await localAvailability({...c,local:{...c.local,enabled:false}})).available,false);
});
