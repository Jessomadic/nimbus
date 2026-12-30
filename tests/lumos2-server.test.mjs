// Lumos 2.0: the real server starts Lumos 2.0 from settings alone. A private copy of the server runs on
// free ports with temporary data, a fake bridge and no models; no live file, setting or service is used.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import {join,dirname} from 'node:path';
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {RUNTIME,load,tempDir,OWNER,CHAT,ACCOUNT,TOKEN,guid} from './helpers/lumos2-fixture.mjs';
const ROOT=dirname(RUNTIME),wait=ms=>new Promise(r=>setTimeout(r,ms));
const freePort=()=>new Promise(resolve=>{const s=http.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p));});});

async function boot(t,settings){
  const dir=tempDir(t,'lumos-slice3-'),data=join(dir,'data'),port=await freePort(),ingress=await freePort(),seen=[];
  const bridge=http.createServer((req,res)=>{let raw='';req.on('data',c=>raw+=c);req.on('end',()=>{let body=null;try{body=JSON.parse(raw);}catch{}
    seen.push({p:new URL(req.url,'http://x').pathname,body});res.setHeader('content-type','application/json');
    res.end(JSON.stringify(req.url.startsWith('/api/v1/events')?{status:200,data:[]}:{status:200,data:{guid:'sent-'+seen.length,tempGuid:body?.tempGuid,accepted:true}}));});});
  await new Promise(r=>bridge.listen(0,'127.0.0.1',r));const bridgeUrl='http://127.0.0.1:'+bridge.address().port;
  fs.writeFileSync(join(dir,'route.json'),JSON.stringify({chat_guid:CHAT,owner_handle:OWNER,bot_handle:ACCOUNT}));
  fs.writeFileSync(join(dir,'bridge.json'),JSON.stringify({bind_host:'127.0.0.1',bind_port:12345,api_token:TOKEN,sender_handle:ACCOUNT,allowed_chats:{[CHAT]:{address:OWNER.slice(4)}}}));
  const config=join(dir,'config.json');
  fs.writeFileSync(config,JSON.stringify({cloud:{enabled:false},claude:{enabled:false},local:{enabled:false,managed:{enabled:false}},browser:{enabled:false},mcpServers:{},
    lumos:{enabled:true,botId:1,ingressPort:ingress,bridgeUrl,completeUrl:bridgeUrl+'/complete',bridgeConfigPath:join(dir,'bridge.json'),ownerConfigPath:join(dir,'route.json'),homeDir:dir,topicTimeoutSeconds:2,...settings}}));
  const env={...process.env};for(const k of Object.keys(env))if(/^NIMBUS_/i.test(k)||/^(HOST|PORT|NODE_TEST_CONTEXT)$/i.test(k))delete env[k];
  Object.assign(env,{HOST:'127.0.0.1',PORT:String(port),NIMBUS_HTTPS_PORT:'0',NIMBUS_DATA:data,NIMBUS_CONFIG:config,NIMBUS_PASSWORD:randomBytes(32).toString('hex'),NIMBUS_ALLOWED_EMAILS:'',NIMBUS_USERNAME:''});
  let output='',child,exit;const run=()=>{child=spawn(process.execPath,['--no-warnings','server.js'],{cwd:ROOT,env,windowsHide:true,stdio:['ignore','pipe','pipe']});
    for(const s of [child.stdout,child.stderr])s.on('data',b=>{output=(output+b).slice(-6000);});exit=new Promise(r=>child.once('exit',r));};
  t.after(async()=>{child.kill();await exit;bridge.closeAllConnections();await new Promise(r=>bridge.close(r));});
  // The first start only creates the data folder; the Lumos agent is added, then the server restarts.
  run();const header=()=>({'x-nimbus-admin':fs.readFileSync(join(data,'admin.token'),'utf8').trim(),'content-type':'application/json'});
  let made=null;for(let i=0;i<200&&!made;i++){await wait(100);try{const r=await fetch(`http://127.0.0.1:${port}/api/bots`,{method:'POST',headers:header(),body:JSON.stringify({name:'Lumos',role:'Test'})});if(r.ok)made=await r.json();}catch{}}
  assert.ok(made?.id,'no test agent: '+output);child.kill();await exit;
  {const saved=JSON.parse(fs.readFileSync(config,'utf8'));saved.lumos.botId=made.id;fs.writeFileSync(config,JSON.stringify(saved));}
  run();
  const status=async()=>{try{const r=await fetch(`http://127.0.0.1:${port}/api/lumos/status`,{headers:{'x-nimbus-admin':fs.readFileSync(join(data,'admin.token'),'utf8').trim()}});return r.ok?await r.json():null;}catch{return null;}};
  let s=null;for(let i=0;i<200&&!(s?.ready);i++){if(child.exitCode!=null)break;await wait(100);s=await status();}
  assert.ok(s?.ready,'Lumos did not become ready: '+JSON.stringify(s)+output);
  const post=(n,text)=>fetch(`http://127.0.0.1:${ingress}/bluebubbles-webhook`,{method:'POST',headers:{'x-password':TOKEN,'content-type':'application/json'},body:JSON.stringify({type:'new-message',_lumos_relay:true,
    _lumos_event:{sequence:n,chat_guid:CHAT,guid:guid(n),sender:OWNER,is_from_me:false,kind:'message'},data:{guid:guid(n),chatIdentifier:OWNER,text,sender:OWNER,isFromMe:false,attachments:[]}})}).then(r=>r.status);
  return {status,post,seen,dir,data,output:()=>output};
}
test('the new settings exist, are off by default and accept only true or false',async()=>{
  const {LUMOS_DEFAULTS,validateLumosConfig}=await load('config.js');
  for(const key of ['oneChat','oneChatDatabaseContext','batchMessages']){assert.equal(LUMOS_DEFAULTS[key],false,key);assert.throws(()=>validateLumosConfig({...LUMOS_DEFAULTS,[key]:'yes'}),new RegExp(key));}
  validateLumosConfig({...LUMOS_DEFAULTS,oneChat:true,oneChatDatabaseContext:true,batchMessages:true});
});
test('without the settings the server runs Lumos as today',async t=>{
  const s=await boot(t,{});const st=await s.status();assert.equal(st.context.enabled,false);assert.equal(st.context.ready,false);
  assert.equal(fs.existsSync(join(s.data,'lumos','context')),false);
});
test('with the settings the server builds the history store and accepts messages in one conversation',async t=>{
  const s=await boot(t,{oneChat:true,oneChatDatabaseContext:true});const st=await s.status();
  assert.equal(st.context.enabled,true);assert.equal(st.context.ready,true,JSON.stringify(st.context)+s.output());
  assert.equal(await s.post(1,'hello'),200);assert.equal(await s.post(2,'are you there'),200);
  const {DatabaseSync}=await import('node:sqlite');let rows=[];
  for(let i=0;i<100&&rows.length<2;i++){await wait(100);const d=new DatabaseSync(join(s.data,'nimbus.db'),{readOnly:true});try{rows=d.prepare("SELECT i.state,i.error,r.thread,(SELECT count(*) FROM lumos_context_stamp x WHERE x.run_id=r.id) stamped FROM lumos_inbox i JOIN runs r ON r.id=i.run_id").all();}catch{}finally{d.close();}}
  assert.equal(rows.length,2,s.output());assert.equal(new Set(rows.map(r=>r.thread)).size,1);assert.deepEqual(rows.map(r=>r.stamped),[1,1]);
});
