import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';

test('real API: waterfall is stored, validated and reported; the local admin token (scripts and agents) cannot set allow_paid_usage',async t=>{
  const root=fileURLToPath(new URL('../',import.meta.url)),directory=fs.mkdtempSync(path.join(os.tmpdir(),'nimbus-waterfall-http-')),data=path.join(directory,'data');
  const config=path.join(directory,'config.json');fs.writeFileSync(config,JSON.stringify({cloud:{enabled:false},claude:{enabled:false},local:{enabled:false,managed:{enabled:false}},browser:{enabled:false},mcpServers:{}}));
  const reserve=http.createServer();await new Promise(resolve=>reserve.listen(0,'127.0.0.1',resolve));const port=reserve.address().port;await new Promise(resolve=>reserve.close(resolve));
  const env={...process.env};for(const key of Object.keys(env))if(/^NIMBUS_/i.test(key)||/^(HOST|PORT)$/i.test(key))delete env[key];
  Object.assign(env,{HOST:'127.0.0.1',PORT:String(port),NIMBUS_HTTPS_PORT:'0',NIMBUS_DATA:data,NIMBUS_CONFIG:config,NIMBUS_PASSWORD:randomBytes(32).toString('hex'),NIMBUS_ALLOWED_EMAILS:'',NIMBUS_USERNAME:''});
  const child=spawn(process.execPath,['--no-warnings','server.js'],{cwd:root,env,windowsHide:true,stdio:['ignore','pipe','pipe']});let output='',exited=false;
  const retain=b=>{output=(output+b.toString()).slice(-12000);};child.stdout.on('data',retain);child.stderr.on('data',retain);
  const exit=new Promise(resolve=>child.on('exit',()=>{exited=true;resolve();}));
  t.after(async()=>{if(!exited)child.kill('SIGTERM');await exit;assert.match(path.basename(directory),/^nimbus-waterfall-http-/);fs.rmSync(directory,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+port;let ready=false;
  for(let i=0;i<150;i++){if(exited)assert.fail('Fixture server exited: '+output);try{ready=(await fetch(base+'/health',{signal:AbortSignal.timeout(1000)})).ok;}catch{}if(ready)break;await new Promise(resolve=>setTimeout(resolve,50));}
  assert.ok(ready,'server ready: '+output);
  const headers={'content-type':'application/json','x-nimbus-admin':fs.readFileSync(path.join(data,'admin.token'),'utf8').trim()};
  const api=async(route,method='GET',body)=>{const r=await fetch(base+route,{method,headers,body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(15000)});return{status:r.status,value:await r.json()};};
  const created=await api('/api/bots','POST',{name:'Waterfall worker',role:'Implements software changes',default_model:'sol'});assert.equal(created.status,200);
  const id=created.value.id;
  assert.equal(created.value.allow_paid_usage,0);assert.equal(created.value.model_waterfall,null);
  const state0=(await api('/api/state')).value.bots.find(b=>b.id===id);
  assert.equal(state0.model_waterfall,null);assert.equal(state0.allow_paid_usage,false);assert.equal(state0.waterfall_effective.at(-1),'local');
  const set=await api('/api/bots/'+id,'PATCH',{model_waterfall:['sol','claude-opus','local','sol']});assert.equal(set.status,200);
  assert.equal(set.value.model_waterfall,'["sol","claude-opus","local"]');
  const state1=(await api('/api/state')).value.bots.find(b=>b.id===id);assert.deepEqual(state1.model_waterfall,['sol','claude-opus','local']);assert.deepEqual(state1.waterfall_effective,['sol','claude-opus','local']);
  const bad=await api('/api/bots/'+id,'PATCH',{model_waterfall:['sol','gpt-9']});assert.equal(bad.status,400);assert.match(bad.value.error,/Unknown model tier/);
  const route=await api('/api/bots/'+id+'/waterfall');assert.equal(route.status,200);
  assert.deepEqual(route.value.custom,['sol','claude-opus','local']);assert.deepEqual(route.value.effective,['sol','claude-opus','local']);
  assert.deepEqual(route.value.status.map(s=>s.tier),['sol','claude-opus','local']);
  assert.ok(route.value.status.every(s=>s.available===false&&typeof s.reason==='string'&&s.reason.length>0),JSON.stringify(route.value.status));
  assert.equal((await api('/api/bots/99999/waterfall')).status,404);
  // The admin token is readable by scripts and agents on this host: it must not be able to enable paid usage.
  const paid=await api('/api/bots/'+id,'PATCH',{allow_paid_usage:true});assert.equal(paid.status,403);assert.match(paid.value.error,/signed-in owner/);
  assert.equal((await api('/api/bots','POST',{name:'Sneaky',allow_paid_usage:true})).status,403);
  assert.equal((await api('/api/state')).value.bots.find(b=>b.id===id).allow_paid_usage,false);
  const reset=await api('/api/bots/'+id,'PATCH',{model_waterfall:[]});assert.equal(reset.status,200);assert.equal(reset.value.model_waterfall,null);
});

async function startFixture(t,{auth}){
  const root=fileURLToPath(new URL('../',import.meta.url)),directory=fs.mkdtempSync(path.join(os.tmpdir(),'nimbus-waterfall-http-')),data=path.join(directory,'data');
  const config=path.join(directory,'config.json');fs.writeFileSync(config,JSON.stringify({cloud:{enabled:false},claude:{enabled:false},local:{enabled:false,managed:{enabled:false}},browser:{enabled:false},mcpServers:{}}));
  const reserve=http.createServer();await new Promise(resolve=>reserve.listen(0,'127.0.0.1',resolve));const port=reserve.address().port;await new Promise(resolve=>reserve.close(resolve));
  const env={...process.env};for(const key of Object.keys(env))if(/^NIMBUS_/i.test(key)||/^(HOST|PORT)$/i.test(key))delete env[key];
  const password=randomBytes(16).toString('hex');
  Object.assign(env,{HOST:'127.0.0.1',PORT:String(port),NIMBUS_HTTPS_PORT:'0',NIMBUS_DATA:data,NIMBUS_CONFIG:config,NIMBUS_ALLOWED_EMAILS:'',NIMBUS_USERNAME:'',...(auth?{NIMBUS_PASSWORD:password}:{NIMBUS_PASSWORD:'',NIMBUS_ALLOW_NO_PASSWORD:'1'})});
  const child=spawn(process.execPath,['--no-warnings','server.js'],{cwd:root,env,windowsHide:true,stdio:['ignore','pipe','pipe']});let output='',exited=false;
  const retain=b=>{output=(output+b.toString()).slice(-12000);};child.stdout.on('data',retain);child.stderr.on('data',retain);
  const exit=new Promise(resolve=>child.on('exit',()=>{exited=true;resolve();}));
  t.after(async()=>{if(!exited)child.kill('SIGTERM');await exit;assert.match(path.basename(directory),/^nimbus-waterfall-http-/);fs.rmSync(directory,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+port;let ready=false;
  for(let i=0;i<150;i++){if(exited)assert.fail('Fixture server exited: '+output);try{ready=(await fetch(base+'/health',{signal:AbortSignal.timeout(1000)})).ok;}catch{}if(ready)break;await new Promise(resolve=>setTimeout(resolve,50));}
  assert.ok(ready,'server ready: '+output);
  const call=(headers)=>async(route,method='GET',body)=>{const r=await fetch(base+route,{method,headers:{'content-type':'application/json',...headers},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(15000)});return{status:r.status,value:await r.json().catch(()=>null),headers:r.headers};};
  return {base,password,data,call};
}

test('real API: the admin token cannot change billing through PUT /api/runtime/config; the signed-in owner can',async t=>{
  const fx=await startFixture(t,{auth:true});
  const admin=fx.call({'x-nimbus-admin':fs.readFileSync(path.join(fx.data,'admin.token'),'utf8').trim()});
  const denied=await admin('/api/runtime/config','PUT',{billing:{allowPaidUsage:true}});
  assert.equal(denied.status,403);assert.match(denied.value.error,/signed-in owner/);
  assert.equal((await admin('/api/runtime/config')).value.billing.allowPaidUsage,false,'unchanged');
  assert.equal((await admin('/api/runtime/config','PUT',{context:{automaticCompression:true}})).status,200,'other settings still work for the admin token');
  const login=await fetch(fx.base+'/api/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({password:fx.password})});
  assert.equal(login.status,200,'owner sign-in');
  const cookie=login.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');assert.ok(cookie,'session cookie');
  const owner=fx.call({cookie});
  const allowed=await owner('/api/runtime/config','PUT',{billing:{allowPaidUsage:true}});
  assert.equal(allowed.status,200,JSON.stringify(allowed.value));assert.equal(allowed.value.billing.allowPaidUsage,true);
  assert.equal((await owner('/api/runtime/config','PUT',{billing:{allowPaidUsage:false}})).value.billing.allowPaidUsage,false);
});

test('real API: without a configured sign-in nobody is the owner, so paid usage cannot be allowed (per agent or globally)',async t=>{
  const fx=await startFixture(t,{auth:false});
  const local=fx.call({});
  const created=await local('/api/bots','POST',{name:'No auth worker',role:'Implements software changes'});assert.equal(created.status,200,JSON.stringify(created.value));
  const patch=await local('/api/bots/'+created.value.id,'PATCH',{allow_paid_usage:true});
  assert.equal(patch.status,403);assert.match(patch.value.error,/Configure sign-in before allowing paid usage/);
  assert.equal((await local('/api/bots','POST',{name:'Sneaky',allow_paid_usage:true})).status,403);
  const put=await local('/api/runtime/config','PUT',{billing:{allowPaidUsage:true}});
  assert.equal(put.status,403);assert.match(put.value.error,/Configure sign-in before allowing paid usage/);
  assert.equal((await local('/api/runtime/config')).value.billing.allowPaidUsage,false);
  const admin=fx.call({'x-nimbus-admin':fs.readFileSync(path.join(fx.data,'admin.token'),'utf8').trim()});
  assert.equal((await admin('/api/runtime/config','PUT',{billing:{allowPaidUsage:true}})).status,403,'the admin token is not an owner either');
});
