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

// Real server entry point on a loopback port with a temporary data directory. The
// public origin is a fixture host, reached through spoofed proxy headers like security-http.test.mjs.
const repository=fileURLToPath(new URL('../',import.meta.url));
const password='Nimbus-passkey-login-fixture!'+randomBytes(12).toString('hex');
const ownerOrigin='https://nimbus.fixture.invalid';
const remoteHeaders={host:'nimbus.fixture.invalid',origin:ownerOrigin,'x-forwarded-proto':'https','cf-connecting-ip':'198.51.100.77','cf-ray':'passkey-login-fixture'};
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const setCookies=response=>response.headers['set-cookie']||[];
const sessionCookie=response=>setCookies(response).find(value=>/^(?:__Host-)?nimbus_session=/.test(value));
const preauthCookie=response=>setCookies(response).find(value=>value.startsWith('__Host-nimbus_preauth='));
const pair=cookie=>cookie.split(';')[0];
const attributes=cookie=>cookie.split(';').slice(1).map(part=>part.trim()).filter(part=>!part.startsWith('Max-Age=')).sort();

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

async function fixture(t){
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'nimbus-passkey-login-')),data=path.join(directory,'data'),configFile=path.join(directory,'config.json');
  fs.writeFileSync(configFile,JSON.stringify({cloud:{enabled:false},local:{enabled:false,managed:{enabled:false}},browser:{enabled:false},mcpServers:{}}));
  const port=await unusedPort(),env={...process.env};
  for(const name of Object.keys(env))if(/^NIMBUS_/i.test(name)||/^(HOST|PORT)$/i.test(name))delete env[name];
  Object.assign(env,{HOST:'127.0.0.1',PORT:String(port),NIMBUS_HTTPS_PORT:'0',NIMBUS_DATA:data,NIMBUS_CONFIG:configFile,NIMBUS_PASSWORD:password,NIMBUS_ALLOWED_EMAILS:'',NIMBUS_ALLOW_NO_PASSWORD:'0',NIMBUS_PUBLIC_ORIGIN:ownerOrigin,NIMBUS_USERNAME:'owner-example'});
  const child=spawn(process.execPath,['--no-warnings','server.js'],{cwd:repository,env,windowsHide:true,stdio:['ignore','pipe','pipe']});
  let output='',exited=false;const retain=bytes=>{output=(output+bytes.toString()).slice(-8000);};
  child.stdout.on('data',retain);child.stderr.on('data',retain);
  const closed=new Promise(resolve=>{child.once('exit',()=>{exited=true;resolve();});child.once('error',()=>{exited=true;resolve();});});
  const server={data,port,request:(route,options)=>request(port,route,options)};
  t.after(async()=>{
    if(!exited){try{const token=fs.readFileSync(path.join(data,'admin.token'),'utf8').trim();await server.request('/api/admin/shutdown',{method:'POST',headers:{'x-nimbus-admin':token},body:{}});}catch{}await Promise.race([closed,wait(5000)]);}
    if(!exited){child.kill();await Promise.race([closed,wait(5000)]);}
    const resolved=path.resolve(directory);assert.equal(path.dirname(resolved),path.resolve(os.tmpdir()));
    fs.rmSync(resolved,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  });
  for(let attempt=0;attempt<100&&!exited;attempt++){try{if((await server.request('/health')).status===200)return server;}catch{}await wait(100);}
  assert.fail('Fixture server did not start: '+output);
}

// First enrollment through the existing username+password path, which also yields a full session.
async function enroll(server){
  const device=new PasskeyAuthenticator(),login=await server.request('/api/login',{method:'POST',headers:remoteHeaders,body:{username:'owner-example',password}});
  assert.equal(login.status,200);assert.equal(login.json.enrollmentRequired,true);
  const headers={...remoteHeaders,cookie:pair(preauthCookie(login))},ticket=login.json.ticket;
  const options=await server.request('/api/passkeys/registration/options',{method:'POST',headers,body:{ticket}});
  assert.equal(options.json.authenticatorSelection.residentKey,'required','New registrations must create discoverable credentials');
  const verified=await server.request('/api/passkeys/registration/verify',{method:'POST',headers,body:{ticket,response:device.register(options.json,{origin:ownerOrigin})}});
  assert.equal(verified.status,200);return{device,fullSession:sessionCookie(verified)};
}
async function begin(server,headers=remoteHeaders){
  const result=await server.request('/api/passkeys/login/options',{method:'POST',headers,body:{}});
  return{result,ticket:result.json?.ticket,options:result.json?.options,headers:{...headers,cookie:result.headers['set-cookie']?pair(preauthCookie(result)):''}};
}
const verify=(server,ceremony,response)=>server.request('/api/passkeys/login/verify',{method:'POST',headers:ceremony.headers,body:{ticket:ceremony.ticket,response}});

test('usernameless options have an empty allow-list, required user verification and a pre-auth binding',async t=>{
  const server=await fixture(t);await enroll(server);
  const methods=await server.request('/api/auth-methods',{headers:remoteHeaders});assert.equal(methods.json.passkeySignIn,true);
  const ceremony=await begin(server);
  assert.equal(ceremony.result.status,200);
  assert.deepEqual(ceremony.options.allowCredentials,[]);assert.equal(ceremony.options.userVerification,'required');assert.equal(ceremony.options.rpId,'nimbus.fixture.invalid');
  assert.equal(sessionCookie(ceremony.result),undefined,'Options must never grant a session');
  const cookie=preauthCookie(ceremony.result);assert.match(cookie,/HttpOnly/);assert.match(cookie,/Secure/);assert.match(cookie,/SameSite=Strict/);
  assert.equal((await begin(server,{...remoteHeaders,origin:'https://evil.invalid'})).result.status,403,'Only the passkey origin may start the ceremony');
});

test('a valid passkey signs in with the same session cookie attributes as the full password+passkey path',async t=>{
  const server=await fixture(t),{device,fullSession}=await enroll(server);
  const ceremony=await begin(server),result=await verify(server,ceremony,device.authenticate(ceremony.options,{origin:ownerOrigin,counter:1}));
  assert.equal(result.status,200,result.text);assert.equal(result.json.method,'passkey');
  const session=sessionCookie(result);assert.ok(session);assert.match(session,/^__Host-nimbus_session=[a-f0-9]{64};/);
  assert.deepEqual(attributes(session),attributes(fullSession),'Cookie flags must match the existing sign-in');
  assert.equal((await server.request('/api/state',{headers:{...remoteHeaders,cookie:pair(session)}})).status,200);
  assert.match(preauthCookie(result),/Max-Age=0/,'The pre-auth cookie is cleared');
  const replay=await verify(server,ceremony,device.authenticate(ceremony.options,{origin:ownerOrigin,counter:2}));
  assert.equal(replay.status,401);assert.equal(sessionCookie(replay),undefined,'A challenge is single use');
});

test('unknown credential, missing user handle and cross-ceremony tickets are rejected without a session',async t=>{
  const server=await fixture(t),{device}=await enroll(server);
  const stranger=new PasskeyAuthenticator();stranger.userHandle=device.userHandle;
  let ceremony=await begin(server),result=await verify(server,ceremony,stranger.authenticate(ceremony.options,{origin:ownerOrigin}));
  assert.equal(result.status,401);assert.equal(sessionCookie(result),undefined);
  ceremony=await begin(server);result=await verify(server,ceremony,device.authenticate(ceremony.options,{origin:ownerOrigin,userHandle:null}));
  assert.ok(result.status>=400&&result.status<500);assert.equal(sessionCookie(result),undefined);
  // The passwordless ticket cannot be spent on the password-step verify route, and vice versa.
  ceremony=await begin(server);
  const crossed=await server.request('/api/passkeys/authentication/verify',{method:'POST',headers:ceremony.headers,body:{ticket:ceremony.ticket,response:device.authenticate(ceremony.options,{origin:ownerOrigin})}});
  assert.equal(crossed.status,401);assert.equal(sessionCookie(crossed),undefined);
  const pw=await server.request('/api/login',{method:'POST',headers:remoteHeaders,body:{username:'owner-example',password}});
  const pwHeaders={...remoteHeaders,cookie:pair(preauthCookie(pw))};
  const pwOptions=await server.request('/api/passkeys/authentication/options',{method:'POST',headers:pwHeaders,body:{ticket:pw.json.ticket}});
  const reverse=await server.request('/api/passkeys/login/verify',{method:'POST',headers:pwHeaders,body:{ticket:pw.json.ticket,response:device.authenticate(pwOptions.json,{origin:ownerOrigin})}});
  assert.equal(reverse.status,401);assert.equal(sessionCookie(reverse),undefined);
});

test('failed passwordless verifications consume the existing eight-attempt passkey lockout',async t=>{
  const server=await fixture(t),{device}=await enroll(server);
  for(let attempt=0;attempt<8;attempt++){
    const ceremony=await begin(server),result=await verify(server,ceremony,device.authenticate(ceremony.options,{origin:ownerOrigin,counter:1,badSignature:true}));
    assert.equal(result.status,400,'attempt '+attempt+': '+result.text);
  }
  const ceremony=await begin(server),good=await verify(server,ceremony,device.authenticate(ceremony.options,{origin:ownerOrigin,counter:1}));
  assert.equal(good.status,429);assert.equal(sessionCookie(good),undefined);assert.ok(good.headers['retry-after']);
});

const passkeyOnly=(server,cookie,body,headers={})=>server.request('/api/auth/passkey-only',{method:'PUT',headers:{...remoteHeaders,...(cookie?{cookie:pair(cookie)}:{}),...headers},body});

test('passkey-only sign-in is on by default and the generic settings API no longer exposes it',async t=>{
  const server=await fixture(t),{fullSession}=await enroll(server);
  const owner={...remoteHeaders,cookie:pair(fullSession)};
  const status=await server.request('/api/auth/passkey-only',{headers:owner});
  assert.equal(status.status,200,status.text);assert.deepEqual(status.json,{enabled:true,default:true,passkeys:1});
  assert.equal((await server.request('/api/auth/passkey-only',{headers:remoteHeaders})).status,401,'Reading requires a signed-in session');
  const settings=await server.request('/api/settings',{headers:owner});
  assert.equal(settings.status,200);assert.equal('auth.passkeyOnlySignIn' in settings.json,false);
  assert.equal((await server.request('/api/settings',{method:'PUT',headers:owner,body:{'auth.passkeyOnlySignIn':'false'}})).status,200);
  assert.equal((await server.request('/api/auth/passkey-only',{headers:owner})).json.enabled,true,'The generic settings API cannot change it');
  assert.equal((await begin(server)).result.status,200);
});

test('passkey-only switch refuses missing sessions, wrong passwords and the local admin token',async t=>{
  const server=await fixture(t),{fullSession}=await enroll(server);
  const owner={...remoteHeaders,cookie:pair(fullSession)};
  assert.equal((await passkeyOnly(server,null,{enabled:false,password})).status,401,'No session');
  assert.equal((await server.request('/api/auth/passkey-only',{headers:remoteHeaders,method:'PUT',body:{enabled:false,password}})).status,401);
  // Local admin token (direct loopback request, no proxy headers) is rejected even with the right password.
  const token=fs.readFileSync(path.join(server.data,'admin.token'),'utf8').trim();
  const admin=await server.request('/api/auth/passkey-only',{method:'PUT',headers:{'x-nimbus-admin':token},body:{enabled:false,password}});
  assert.equal(admin.status,403,admin.text);
  assert.equal((await server.request('/api/auth/passkey-only',{headers:{'x-nimbus-admin':token}})).status,403);
  assert.equal((await server.request('/api/auth/passkey-only',{headers:owner})).json.enabled,true);
  // Wrong passwords are refused and consume the sign-in budget (eight per client, then 429).
  for(let attempt=0;attempt<8;attempt++){
    const wrong=await passkeyOnly(server,fullSession,{enabled:false,password:'wrong-'+attempt});
    assert.equal(wrong.status,401,'attempt '+attempt+': '+wrong.text);
  }
  const locked=await passkeyOnly(server,fullSession,{enabled:false,password});
  assert.equal(locked.status,429,locked.text);assert.ok(locked.headers['retry-after']);
  assert.equal((await server.request('/api/auth/passkey-only',{headers:owner})).json.enabled,true,'Still on');
});

test('passkey-only switch with a fresh session and the current password changes the login routes',async t=>{
  const server=await fixture(t),{device,fullSession}=await enroll(server);
  const owner={...remoteHeaders,cookie:pair(fullSession)};
  assert.equal((await passkeyOnly(server,fullSession,{enabled:'false',password})).status,400,'enabled must be a boolean');
  const off=await passkeyOnly(server,fullSession,{enabled:false,password});
  assert.equal(off.status,200,off.text);assert.deepEqual(off.json,{enabled:false,default:true,passkeys:1});
  assert.equal((await server.request('/api/auth/passkey-only',{headers:owner})).json.enabled,false);
  assert.equal((await server.request('/api/auth-methods',{headers:remoteHeaders})).json.passkeySignIn,false);
  assert.equal((await begin(server)).result.status,403);
  const response=device.authenticate({challenge:Buffer.alloc(32).toString('base64url'),rpId:'nimbus.fixture.invalid'},{origin:ownerOrigin});
  const blocked=await server.request('/api/passkeys/login/verify',{method:'POST',headers:remoteHeaders,body:{ticket:'a'.repeat(64),response}});
  assert.equal(blocked.status,403);assert.equal(sessionCookie(blocked),undefined);
  const pw=await server.request('/api/login',{method:'POST',headers:remoteHeaders,body:{username:'owner-example',password}});
  assert.equal(pw.status,200);assert.equal(pw.json.passkeyRequired,true,'The existing path still works');
  const on=await passkeyOnly(server,fullSession,{enabled:true,password});
  assert.equal(on.status,200,on.text);assert.equal(on.json.enabled,true);
  assert.equal((await begin(server)).result.status,200);
});
