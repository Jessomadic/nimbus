// Lumos 2.0: the Lumos 2.0 pipeline is in the runtime, off by default, and accepts the real kind of
// chat id (a bare UUID) only through the host's one-chat allowlist.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load,lumosFixture,handProvision,mapPrimary,tempDir,OWNER,CHAT,ACCOUNT,IDENTITY} from './helpers/lumos2-fixture.mjs';
const DOCS=[{sourceId:'lumos-imessage',nativeId:'msg-1',revision:1,kind:'message',title:'Garden',locator:'lumos://imessage/msg-1',body:'We planted tomatoes along the back fence'}];
const files=(owner={},bridge={})=>({owner:JSON.stringify({chat_guid:CHAT,owner_handle:OWNER,bot_handle:ACCOUNT,...owner}),
  bridge:JSON.stringify({bind_host:'127.0.0.1',bind_port:12345,api_token:'t'.repeat(32),sender_handle:ACCOUNT,allowed_chats:{[CHAT]:{address:OWNER.slice(4)}},...bridge})});

test('the approved one-chat route is marked direct, and a mismatched allowlist is still refused',async()=>{
  const {loadLumosRoute}=await load('lumos-config.js');
  const route=f=>loadLumosRoute({bridgeConfigPath:'bridge',ownerConfigPath:'owner'},{read:n=>f[n]});
  assert.equal(route(files()).direct,true);
  assert.throws(()=>route(files({}, {allowed_chats:{[CHAT]:{address:'+15559999999'}}})),/allowlist/);
  assert.throws(()=>route(files({}, {allowed_chats:{[CHAT]:{address:OWNER.slice(4)},other:{address:OWNER.slice(4)}}})),/allowlist/);
});
test('the context host accepts a bare UUID only when the host says the route is direct',async t=>{
  const {composeOneChatContextHost}=await load('lumos-context/host-compose.mjs');
  const dir=tempDir(t),base={enabled:true,authorityFile:dir+'/a.db',storage:{publicationFile:dir+'/p.db',policyFile:()=>dir+'/l.db',indexFile:()=>dir+'/i.db'},account:ACCOUNT,owner:OWNER,chat:CHAT,thread:()=>'room:1',serializeAdmission:(_o,run)=>run()};
  for(const direct of [undefined,false,'true',1])assert.throws(()=>composeOneChatContextHost({...base,direct}),/verified direct identity/);
  const host=composeOneChatContextHost({...base,direct:true});
  assert.equal(host.resolveBinding(IDENTITY).chat,CHAT);
  assert.equal(host.resolveBinding({...IDENTITY,chat:'99999999-2222-4333-8444-555555555555'}),null);
  assert.equal(host.resolveBinding({...IDENTITY,owner:'tel:+15559999999'}),null);
  assert.ok(composeOneChatContextHost({...base,chat:'iMessage;-;+15550000001'}),'the classic direct form still works');
  assert.throws(()=>composeOneChatContextHost({...base,chat:'iMessage;+;chat1'}),/verified direct identity/);
});
test('with the new settings absent, a message behaves exactly as before',async t=>{
  const f=await lumosFixture(t);
  assert.equal((await f.post('hello there')).status,200);
  const [run]=f.runs();assert.equal(run.prompt,'hello there');assert.equal(run.status,'queued');
  f.finishRun(run.id,'Hi!');await f.lumos.deliver();
  assert.deepEqual(f.texts().map(x=>[x.chatGuid,x.message]),[[CHAT,'Hi!']]);
  assert.equal(f.db.prepare("SELECT count(*) n FROM sqlite_master WHERE name='lumos_context_stamp'").get().n,0);
});
test('switched on, a message on the real kind of chat gets cited history and its reply is delivered once',async t=>{
  let thread=null;const dir=tempDir(t),ctx=await handProvision(dir,{thread:()=>thread,docs:DOCS});t.after(()=>ctx.close());
  const f=await lumosFixture(t,{dir,host:ctx.host,flags:{oneChat:true,oneChatDatabaseContext:true}});
  thread=mapPrimary(f.db);
  const {guid,status}=await f.post('tomatoes');
  assert.equal(status,200);assert.equal(f.inbox(guid).error,null);
  const [run]=f.runs();assert.equal(run.thread,thread);
  assert.match(run.prompt,/^tomatoes/);assert.match(run.prompt,/<one-chat-context>[\s\S]*back fence/);
  f.finishRun(run.id,'They are by the back fence.');await f.lumos.deliver();await f.lumos.deliver();
  assert.deepEqual(f.texts().map(x=>[x.chatGuid,x.message]),[[CHAT,'They are by the back fence.']]);
  assert.equal(f.delivery(run.id).state,'replied');
  await f.post('and what else');assert.equal(f.runs()[1].thread,thread,'a second message stays in the one conversation');
});
test('another chat or sender is refused, and a revoked policy sends nothing',async t=>{
  let thread=null;const dir=tempDir(t),ctx=await handProvision(dir,{thread:()=>thread,docs:DOCS});t.after(()=>ctx.close());
  const f=await lumosFixture(t,{dir,host:ctx.host,flags:{oneChat:true,oneChatDatabaseContext:true}});
  thread=mapPrimary(f.db);
  assert.equal((await f.post('x',{chat:'99999999-2222-4333-8444-555555555555'})).status,422);
  assert.equal((await f.post('x',{sender:'tel:+15559999999'})).status,422);
  assert.equal(f.runs().length,0);
  await f.post('tomatoes');const [run]=f.runs();ctx.revoke();
  f.finishRun(run.id,'late answer');await f.lumos.deliver();
  assert.equal(f.texts().length,0);assert.equal(f.delivery(run.id).state,'withheld');
});
