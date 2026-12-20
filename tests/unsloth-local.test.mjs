import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nimbus-unsloth-'));
process.env.NIMBUS_CONFIG=path.join(dir,'config.json');
process.env.NIMBUS_DATA=path.join(dir,'data');
process.env.NIMBUS_TEST_UNSLOTH_KEY='fixture-key';
const {defaults}=await import('../runtime/config.js');
const {localChat,localCatalog,localAvailability,releaseLocalSession}=await import('../runtime/local.js');
const {ensureModel,ensureServer}=await import('../runtime/local-service.js');

// A fake Unsloth Studio API: bearer auth on /v1/*, unauthenticated /api/health.
async function fake(state={}){
  const s={loaded:[],loads:[],unloads:0,chats:0,loadDelay:0,loadError:null,chatDelay:0,healthDelay:0,ctx:8192,slots:1,key:'fixture-key',...state};
  const server=http.createServer(async(req,res)=>{
    const json=(code,body)=>{res.writeHead(code,{'content-type':'application/json'});res.end(JSON.stringify(body));};
    if(req.url==='/api/health'){if(s.healthDelay)await new Promise(r=>setTimeout(r,s.healthDelay));return json(200,{status:'healthy'});}
    if(req.headers.authorization!=='Bearer '+s.key)return json(401,{error:{message:'Invalid token payload',type:'authentication_error'}});
    let raw='';for await(const chunk of req)raw+=chunk;
    const active=s.loaded[0]||null;
    if(req.url==='/v1/models')return json(200,{object:'list',data:['m/one','m/two'].map(id=>({id,object:'model',owned_by:'unsloth-studio',loaded:s.loaded.includes(id),status:{value:s.loaded.includes(id)?'loaded':'unloaded'},native_context_length:262144,...(s.loaded.includes(id)?{context_length:s.ctx,max_context_length:Math.max(65536,s.ctx)}:{})}))});
    if(req.url==='/v1/status')return json(200,{active_model:active,loaded:s.loaded,context_length:active?s.ctx:null,max_context_length:active?Math.max(65536,s.ctx):null,parallel_slots:active?s.slots:null,supports_tools:!!active,load_in_flight:false});
    if(req.url.startsWith('/api/inference/sampling-defaults')){s.samplingLookups=(s.samplingLookups||0)+1;if(s.noSampling)return json(404,{error:'not found'});return json(200,{temperature:1.0,top_p:0.95,top_k:20,min_p:0.0,presence_penalty:0.0});}
    if(req.url==='/v1/load-progress')return json(200,{phase:null,bytes_loaded:0,bytes_total:0,fraction:0,warning:null});
    if(req.url==='/v1/load'){
      s.loads.push(JSON.parse(raw));
      if(s.loadDelay)await new Promise(r=>setTimeout(r,s.loadDelay));
      if(s.loadError)return json(500,{error:{message:s.loadError,type:'api_error'}});
      const load=JSON.parse(raw);s.loaded=[load.model_path];s.ctx=load.max_seq_length||8192;s.slots=load.n_parallel||2;return json(200,{status:'loaded',model:s.loaded[0]});
    }
    if(req.url==='/v1/unload'){s.unloads++;s.loaded=[];return json(200,{status:'unloaded'});
    }
    if(req.url==='/v1/chat/completions'){
      s.chats++;s.lastChat=JSON.parse(raw);
      if(s.chatDelay)await new Promise(r=>setTimeout(r,s.chatDelay));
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
  assert.deepEqual(catalog.models.find(m=>m.id==='m/two'),{id:'m/two',loaded:true,toolCapable:true,contextTokens:65536,nativeContextTokens:262144,parallelSlots:1,instances:[{id:'m/two',context:8192}]});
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
test('a model loaded with a smaller context or split slots is reloaded once, then reused by every agent',async t=>{
  const f=await fake({loaded:['m/one'],ctx:8192,slots:2});t.after(f.close);
  const c=cfg(f.port);
  for(let agent=0;agent<4;agent++)assert.equal((await localChat(user,{c,guard:noGuard})).message.content,'ready');
  assert.equal(f.s.loads.length,1,'one reload with the right settings, not one per agent');
  assert.equal(f.s.unloads,0);assert.equal(f.s.chats,4);
  const g=await fake({loaded:['m/one'],ctx:131072,slots:1});t.after(g.close);
  for(let agent=0;agent<3;agent++)await localChat(user,{c:cfg(g.port),guard:noGuard});
  assert.equal(g.s.loads.length,0,'a correctly loaded model is never reloaded');
});
// Reasoning models think before they answer, and the thinking counts against max_tokens:
// a fixed 4096 budget ended large agent turns with 'exceeded its output budget'.
test('the output budget grows with the loaded context, leaving room for reasoning',async t=>{
  const big=await fake({loaded:['m/one'],ctx:131072});t.after(big.close);
  await localChat(user,{c:cfg(big.port),guard:noGuard});
  assert.equal(big.s.lastChat.max_tokens,32768);
  const small=await fake({loaded:['m/one'],ctx:8192});t.after(small.close);
  await localChat(user,{c:cfg(small.port,{contextTokens:8192,managed:{loadContextTokens:8192}}),guard:noGuard});
  assert.equal(small.s.lastChat.max_tokens,4096);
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
test('availability is cached for about 15 seconds',async t=>{
  const f=await fake();const c=cfg(f.port);
  assert.equal((await localAvailability(c,{fresh:true})).available,true);
  await f.close();
  assert.equal((await localAvailability(c)).available,true,'cached result is served without a new probe');
  assert.equal((await localAvailability(c,{fresh:true})).available,false);
  assert.equal((await localAvailability({...c,local:{...c.local,enabled:false}})).available,false);
});
