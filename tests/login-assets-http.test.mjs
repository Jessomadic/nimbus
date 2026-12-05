import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';


test('everything the sign-in page loads is reachable while signed out',async t=>{
  const root=fileURLToPath(new URL('../',import.meta.url)),directory=fs.mkdtempSync(path.join(os.tmpdir(),'nimbus-login-assets-')),data=path.join(directory,'data');
  const config=path.join(directory,'config.json');fs.writeFileSync(config,JSON.stringify({cloud:{enabled:false},local:{enabled:false,managed:{enabled:false}},browser:{enabled:false},mcpServers:{}}));
  const reserve=http.createServer();await new Promise(resolve=>reserve.listen(0,'127.0.0.1',resolve));const port=reserve.address().port;await new Promise(resolve=>reserve.close(resolve));
  const env={...process.env};for(const key of Object.keys(env))if(/^NIMBUS_/i.test(key)||/^(HOST|PORT)$/i.test(key))delete env[key];
  Object.assign(env,{HOST:'127.0.0.1',PORT:String(port),NIMBUS_HTTPS_PORT:'0',NIMBUS_DATA:data,NIMBUS_CONFIG:config,NIMBUS_PASSWORD:randomBytes(32).toString('hex'),NIMBUS_ALLOWED_EMAILS:'',NIMBUS_USERNAME:''});
  const child=spawn(process.execPath,['--no-warnings','server.js'],{cwd:root,env,windowsHide:true,stdio:['ignore','pipe','pipe']});let output='',exited=false;const retain=b=>{output=(output+b.toString()).slice(-12000);};child.stdout.on('data',retain);child.stderr.on('data',retain);const exit=new Promise(resolve=>child.once('exit',()=>{exited=true;resolve();}));
  t.after(async()=>{if(!exited)child.kill('SIGTERM');await exit;assert.equal(path.dirname(path.resolve(directory)),path.resolve(os.tmpdir()));assert.match(path.basename(directory),/^nimbus-login-assets-/);fs.rmSync(directory,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+port;let ready=false;
  for(let i=0;i<150;i++){if(exited)assert.fail('Fixture server exited: '+output);try{ready=(await fetch(base+'/health',{signal:AbortSignal.timeout(1000)})).ok;}catch{}if(ready)break;await new Promise(resolve=>setTimeout(resolve,50));}assert.ok(ready,output);
  const headers={'content-type':'application/json','x-nimbus-admin':fs.readFileSync(path.join(data,'admin.token'),'utf8').trim()};
  const api=async(route,method='GET',body)=>{const r=await fetch(base+route,{method,headers,body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(10000)});return{status:r.status,ok:r.ok,value:await r.json()};};
  // Everything the sign-in page loads must be reachable while signed out (phones lost their layout when mobile.css redirected to /login).
  const login=await (await fetch(base+'/login')).text();
  const assets=[...login.matchAll(/(?:href|src)="(\/[^"#?]*)"/g)].map(m=>m[1]);assert.ok(assets.includes('/mobile.css'));
  for(const asset of assets)assert.equal((await fetch(base+asset,{redirect:'manual'})).status,200,asset+' is reachable on the sign-in page');
});
