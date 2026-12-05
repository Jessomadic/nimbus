import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {PasskeyAuthenticator} from './helpers/passkey-authenticator.mjs';
import {unprotectWindows} from '../runtime/credentials.js';

// Real server entry point (owner mode, temporary data directory) plus a fake Unsloth API.
const repository=fileURLToPath(new URL('../',import.meta.url));
const password='Nimbus-local-key-fixture!'+randomBytes(12).toString('hex');
const ownerOrigin='https://nimbus.fixture.invalid';
const remoteHeaders={host:'nimbus.fixture.invalid',origin:ownerOrigin,'x-forwarded-proto':'https','cf-connecting-ip':'198.51.100.78','cf-ray':'local-key-fixture'};
const KEY='sk-unsloth-TESTTESTTESTTESTTEST';
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const setCookies=response=>response.headers['set-cookie']||[];
const pair=cookie=>cookie.split(';')[0];

async function unusedPort(){
  const server=http.createServer();await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const {port}=server.address();await new Promise(resolve=>server.close(resolve));return port;
}
function request(port,route,{method='GET',headers={},body}={}){
  return new Promise((resolve,reject)=>{
    const payload=body===undefined?undefined:JSON.stringify(body);
    const req=http.request({hostname:'127.0.0.1',port,path:route,method,agent:false,headers:{...(payload===undefined?{}:{'content-type':'application/json','content-length':Buffer.byteLength(payload)}),...headers}},res=>{
      const chunks=[];res.on('data',chunk=>chunks.push(chunk));res.on('error',reject);
      res.on('end',()=>{const text=Buffer.concat(chunks).toString('utf8');let json;try{json=JSON.parse(text);}catch{}resolve({status:res.statusCode,headers:res.headers,text,json});});
    });
    req.setTimeout(10000,()=>req.destroy(new Error('request timed out')));req.on('error',reject);req.end(payload);
  });
}
// Fake Unsloth: /v1/models answers 200 only for the accepted key, otherwise 401.
async function fakeUnsloth(t,accepted){
  const port=await unusedPort();
  const server=http.createServer((req,res)=>{
    const ok=req.url==='/v1/models'&&req.headers.authorization==='Bearer '+accepted;
    res.writeHead(ok?200:401,{'content-type':'application/json'});res.end(JSON.stringify(ok?{data:[]}:{error:'bad key'}));
  });
  await new Promise(resolve=>server.listen(port,'127.0.0.1',resolve));
  t.after(()=>server.close());
  return {port,close:()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections?.();})};
}
async function fixture(t,unslothPort){
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'nimbus-local-key-')),data=path.join(directory,'data'),configFile=path.join(directory,'config.json');
  fs.writeFileSync(configFile,JSON.stringify({cloud:{enabled:false},local:{enabled:false,managed:{enabled:false},baseUrl:`http://127.0.0.1:${unslothPort}/v1`},browser:{enabled:false},mcpServers:{}}));
  const port=await unusedPort(),env={...process.env};
  for(const name of Object.keys(env))if(/^NIMBUS_/i.test(name)||/^(HOST|PORT)$/i.test(name))delete env[name];
  Object.assign(env,{HOST:'127.0.0.1',PORT:String(port),NIMBUS_HTTPS_PORT:'0',NIMBUS_DATA:data,NIMBUS_CONFIG:configFile,NIMBUS_PASSWORD:password,NIMBUS_ALLOWED_EMAILS:'',NIMBUS_ALLOW_NO_PASSWORD:'0',NIMBUS_PUBLIC_ORIGIN:ownerOrigin,NIMBUS_USERNAME:'owner-example'});
  const child=spawn(process.execPath,['--no-warnings','server.js'],{cwd:repository,env,windowsHide:true,stdio:['ignore','pipe','pipe']});
  let output='',exited=false;const retain=bytes=>{output=(output+bytes.toString()).slice(-8000);};
  child.stdout.on('data',retain);child.stderr.on('data',retain);
  const closed=new Promise(resolve=>{child.once('exit',()=>{exited=true;resolve();});child.once('error',()=>{exited=true;resolve();});});
  const server={data,configFile,port,getOutput:()=>output,request:(route,options)=>request(port,route,options),admin:()=>fs.readFileSync(path.join(data,'admin.token'),'utf8').trim()};
  t.after(async()=>{
    if(!exited){try{await server.request('/api/admin/shutdown',{method:'POST',headers:{'x-nimbus-admin':server.admin()},body:{}});}catch{}await Promise.race([closed,wait(5000)]);}
    if(!exited){child.kill();await Promise.race([closed,wait(5000)]);}
    const resolved=path.resolve(directory);assert.equal(path.dirname(resolved),path.resolve(os.tmpdir()));
    fs.rmSync(resolved,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  });
  for(let attempt=0;attempt<100&&!exited;attempt++){try{if((await server.request('/health')).status===200)return server;}catch{}await wait(100);}
  assert.fail('Fixture server did not start: '+output);
}
async function ownerSession(server){
  const device=new PasskeyAuthenticator(),login=await server.request('/api/login',{method:'POST',headers:remoteHeaders,body:{username:'owner-example',password}});
  assert.equal(login.status,200);
  const preauth=setCookies(login).find(v=>v.startsWith('__Host-nimbus_preauth=')),headers={...remoteHeaders,cookie:pair(preauth)},ticket=login.json.ticket;
  const options=await server.request('/api/passkeys/registration/options',{method:'POST',headers,body:{ticket}});
  const verified=await server.request('/api/passkeys/registration/verify',{method:'POST',headers,body:{ticket,response:device.register(options.json,{origin:ownerOrigin})}});
  assert.equal(verified.status,200);
  return {...remoteHeaders,cookie:pair(setCookies(verified).find(v=>/^(?:__Host-)?nimbus_session=/.test(v)))};
}

test('the Unsloth key is validated, stored as raw DPAPI bytes, never returned, and checked against Unsloth',async t=>{
  const unsloth=await fakeUnsloth(t,KEY),server=await fixture(t,unsloth.port),owner=await ownerSession(server);
  const file=path.join(server.data,'credentials','unsloth.token');
  const key=(method,body,headers=owner)=>server.request('/api/local/key',{method,headers,body});

  const initial=await key('GET');
  assert.equal(initial.status,200);assert.deepEqual({configured:initial.json.configured,source:initial.json.source,valid:initial.json.valid},{configured:false,source:'none',valid:null});

  for(const bad of [undefined,'','sk-unsloth-short','sk-other-TESTTESTTESTTESTTEST','sk-unsloth-TESTTESTTEST TESTTEST',KEY+'!',123]){
    const rejected=await key('POST',{key:bad});
    assert.equal(rejected.status,400,String(bad));assert.match(rejected.json.error,/Unsloth API key/);
  }
  assert.ok(!fs.existsSync(file),'a rejected key must not create a file');

  const saved=await key('POST',{key:KEY});
  assert.equal(saved.status,200);assert.equal(saved.json.valid,true);assert.equal(saved.json.source,'file');
  assert.ok(!saved.text.includes('TESTTEST'),'POST response must not contain the key');
  const bytes=fs.readFileSync(file);
  assert.ok(bytes.length>KEY.length&&!bytes.includes(Buffer.from(KEY))&&!bytes.includes(Buffer.from('TESTTEST')),'file must be encrypted');
  assert.equal(await unprotectWindows(file),KEY,'round-trips through unprotectWindows');
  assert.equal(JSON.parse(fs.readFileSync(server.configFile,'utf8')).local.tokenDpapiFile.replaceAll('\\','/'),file.replaceAll('\\','/'));
  assert.equal(fs.readdirSync(path.dirname(file)).filter(name=>name.endsWith('.part')).length,0);

  const read=await key('GET');
  assert.equal(read.status,200);assert.equal(read.json.valid,true);assert.equal(read.json.configured,true);
  assert.ok(!read.text.includes('TESTTEST')&&!JSON.stringify(read.json).includes('sk-unsloth'),'GET must never contain the key');
  assert.ok(!server.getOutput().includes('TESTTEST'),'the key must not reach the server log');

  // Local administration (agents) may read the status but never change the key.
  const adminHeaders={'x-nimbus-admin':server.admin()};
  assert.equal((await key('GET',undefined,adminHeaders)).status,200);
  assert.equal((await key('POST',{key:'sk-unsloth-ADMINADMINADMINADMIN'},adminHeaders)).status,403);
  assert.equal((await key('DELETE',{},adminHeaders)).status,403);
  assert.equal(await unprotectWindows(file),KEY,'admin attempts leave the key unchanged');
  assert.equal((await key('POST',{key:KEY},{...remoteHeaders})).status,401,'unauthenticated callers are refused');

  // A different key that Unsloth rejects is saved but reported invalid.
  const rejectedKey=await key('POST',{key:'sk-unsloth-REJECTEDREJECTED1234'});
  assert.equal(rejectedKey.status,200);assert.equal(rejectedKey.json.valid,false);assert.equal(rejectedKey.json.message,'Unsloth rejected this key');
  assert.equal(await unprotectWindows(file),'sk-unsloth-REJECTEDREJECTED1234','the cache is invalidated on rewrite');

  // Unsloth down: valid is null.
  await unsloth.close();
  const down=await key('POST',{key:KEY});
  assert.equal(down.status,200);assert.equal(down.json.valid,null);assert.equal(down.json.message,"Saved. Unsloth isn't running, so the key couldn't be checked yet.");

  const removed=await key('DELETE',{});
  assert.equal(removed.status,200);assert.equal(removed.json.configured,false);assert.ok(!fs.existsSync(file));
  assert.equal(JSON.parse(fs.readFileSync(server.configFile,'utf8')).local.tokenDpapiFile,'');
  assert.equal((await key('GET')).json.source,'none');
});
