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
const {localChat,localCatalog,localAvailability}=await import('../runtime/local.js');
const {ensureModel,ensureServer}=await import('../runtime/local-service.js');

// A fake Unsloth Studio API: bearer auth on /v1/*, unauthenticated /api/health.
async function fake(state={}){
  const s={loaded:[],loads:[],chats:0,loadDelay:0,loadError:null,chatDelay:0,key:'fixture-key',...state};
  const server=http.createServer(async(req,res)=>{
    const json=(code,body)=>{res.writeHead(code,{'content-type':'application/json'});res.end(JSON.stringify(body));};
    if(req.url==='/api/health')return json(200,{status:'healthy'});
    if(req.headers.authorization!=='Bearer '+s.key)return json(401,{error:{message:'Invalid token payload',type:'authentication_error'}});
    let raw='';for await(const chunk of req)raw+=chunk;
    const active=s.loaded[0]||null;
    if(req.url==='/v1/models')return json(200,{object:'list',data:['m/one','m/two'].map(id=>({id,object:'model',owned_by:'unsloth-studio',loaded:s.loaded.includes(id),status:{value:s.loaded.includes(id)?'loaded':'unloaded'},...(s.loaded.includes(id)?{context_length:8192,max_context_length:65536}:{})}))});
    if(req.url==='/v1/status')return json(200,{active_model:active,loaded:s.loaded,context_length:active?8192:null,max_context_length:active?65536:null,supports_tools:!!active,load_in_flight:false});
    if(req.url==='/v1/load-progress')return json(200,{phase:null,bytes_loaded:0,bytes_total:0,fraction:0,warning:null});
    if(req.url==='/v1/load'){
      s.loads.push(JSON.parse(raw));
      if(s.loadDelay)await new Promise(r=>setTimeout(r,s.loadDelay));
      if(s.loadError)return json(500,{error:{message:s.loadError,type:'api_error'}});
      s.loaded=[JSON.parse(raw).model_path];return json(200,{status:'loaded',model:s.loaded[0]});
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
  assert.deepEqual(catalog.models.find(m=>m.id==='m/one'),{id:'m/one',loaded:false,toolCapable:undefined,contextTokens:undefined,instances:[]});
  assert.deepEqual(catalog.models.find(m=>m.id==='m/two'),{id:'m/two',loaded:true,toolCapable:true,contextTokens:65536,instances:[{id:'m/two',context:8192}]});
});
test('an unloaded configured model is loaded through POST /v1/load before the chat, and the loaded context caps the request',async t=>{
  const f=await fake();t.after(f.close);
  const result=await localChat(user,{c:cfg(f.port),guard:noGuard});
  assert.equal(result.message.content,'ready');
  assert.equal(f.s.loads.length,1);
  assert.equal(f.s.loads[0].model_path,'m/one');assert.equal(f.s.loads[0].require_idle,true);assert.equal(f.s.loads[0].max_seq_length,32768);
  assert.equal(result.contextTokens,8192);assert.equal(f.s.chats,1);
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
test('a chat that exceeds timeoutSeconds reports local_timeout',async t=>{
  const f=await fake({loaded:['m/one'],chatDelay:2500});t.after(f.close);
  const c=cfg(f.port,{timeoutSeconds:1});
  await assert.rejects(localChat(user,{c,guard:noGuard}),e=>e.code==='local_timeout'&&e.message==='Unsloth: request timed out after 1s');
});
test('availability is cached for about 15 seconds',async t=>{
  const f=await fake();const c=cfg(f.port);
  assert.equal((await localAvailability(c,{fresh:true})).available,true);
  await f.close();
  assert.equal((await localAvailability(c)).available,true,'cached result is served without a new probe');
  assert.equal((await localAvailability(c,{fresh:true})).available,false);
  assert.equal((await localAvailability({...c,local:{...c.local,enabled:false}})).available,false);
});
