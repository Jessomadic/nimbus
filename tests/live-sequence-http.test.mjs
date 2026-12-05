import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';


test('state, messages and the live stream share an event number; task owners load in one request',async t=>{
  const root=fileURLToPath(new URL('../',import.meta.url)),directory=fs.mkdtempSync(path.join(os.tmpdir(),'nimbus-live-seq-')),data=path.join(directory,'data');
  const config=path.join(directory,'config.json');fs.writeFileSync(config,JSON.stringify({cloud:{enabled:false},local:{enabled:false,managed:{enabled:false}},browser:{enabled:false},mcpServers:{}}));
  const reserve=http.createServer();await new Promise(resolve=>reserve.listen(0,'127.0.0.1',resolve));const port=reserve.address().port;await new Promise(resolve=>reserve.close(resolve));
  const env={...process.env};for(const key of Object.keys(env))if(/^NIMBUS_/i.test(key)||/^(HOST|PORT)$/i.test(key))delete env[key];
  Object.assign(env,{HOST:'127.0.0.1',PORT:String(port),NIMBUS_HTTPS_PORT:'0',NIMBUS_DATA:data,NIMBUS_CONFIG:config,NIMBUS_PASSWORD:randomBytes(32).toString('hex'),NIMBUS_ALLOWED_EMAILS:'',NIMBUS_USERNAME:''});
  const child=spawn(process.execPath,['--no-warnings','server.js'],{cwd:root,env,windowsHide:true,stdio:['ignore','pipe','pipe']});let output='',exited=false;const retain=b=>{output=(output+b.toString()).slice(-12000);};child.stdout.on('data',retain);child.stderr.on('data',retain);const exit=new Promise(resolve=>child.once('exit',()=>{exited=true;resolve();}));
  t.after(async()=>{if(!exited)child.kill('SIGTERM');await exit;assert.equal(path.dirname(path.resolve(directory)),path.resolve(os.tmpdir()));assert.match(path.basename(directory),/^nimbus-live-seq-/);fs.rmSync(directory,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+port;let ready=false;
  for(let i=0;i<150;i++){if(exited)assert.fail('Fixture server exited: '+output);try{ready=(await fetch(base+'/health',{signal:AbortSignal.timeout(1000)})).ok;}catch{}if(ready)break;await new Promise(resolve=>setTimeout(resolve,50));}assert.ok(ready,output);
  const headers={'content-type':'application/json','x-nimbus-admin':fs.readFileSync(path.join(data,'admin.token'),'utf8').trim()};
  const api=async(route,method='GET',body)=>{const r=await fetch(base+route,{method,headers,body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(10000)});return{status:r.status,ok:r.ok,value:await r.json()};};
  const state0=await api('/api/state');assert.equal(state0.status,200);assert.match(state0.value.event_seq,/^\w+:\d+$/);
  const [run,n0]=state0.value.event_seq.split(':');
  // The live stream opens with a hello naming the current event number.
  const ctl=new AbortController();const stream=await fetch(base+'/api/events',{headers,signal:ctl.signal});const reader=stream.body.getReader();let text='';
  while(!text.includes('event: hello')){const {value,done}=await reader.read();if(done)break;text+=Buffer.from(value).toString();}
  ctl.abort();
  assert.match(text,new RegExp('event: hello\\ndata: \\{"seq":"'+run+':\\d+"\\}'));
  const created=await api('/api/bots','POST',{name:'Sequence fixture'});assert.equal(created.status,200);
  const state1=await api('/api/state');const [run1,n1]=state1.value.event_seq.split(':');
  assert.equal(run1,run);assert.ok(Number(n1)>Number(n0),'a change advances the event number');
  const messages=await fetch(base+'/api/threads/bot:'+created.value.id+'/messages',{headers});assert.equal(messages.status,200);assert.match(messages.headers.get('x-nimbus-seq'),new RegExp('^'+run+':[0-9]+$'));
  const owners=await api('/api/run-owners?ids=999999,abc,-3,0');assert.equal(owners.status,200);assert.deepEqual(owners.value,{});
  assert.deepEqual((await api('/api/run-owners')).value,{});
  assert.deepEqual((await api('/api/session')).value,{ok:true});
  assert.equal((await fetch(base+'/api/session')).status,401,'the session check is behind sign-in');
  assert.equal((await fetch(base+'/api/run-owners?ids=1')).status,401,'task owners are behind sign-in');
});
