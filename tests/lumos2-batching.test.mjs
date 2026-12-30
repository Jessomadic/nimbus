// Lumos 2.0: messages sent together become one request with one reply; nothing is lost or delayed long.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {load,lumosFixture,tempDir,SCHEMA,ROUTE} from './helpers/lumos2-fixture.mjs';
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function setup(t,{flags={batchMessages:true},db,dir=tempDir(t)}={}){
  const own=!db;db??=new DatabaseSync(':memory:');if(own){db.exec(SCHEMA);t.after(()=>db.close());}
  const {createLumosContext}=await load('lumos-provision.mjs');
  const context=createLumosContext({db,getConfig:()=>({lumos:{enabled:true,botId:7,...flags}}),loadRoute:()=>ROUTE,dataDir:dir,log:{error(){},warn(){}}});
  const f=await lumosFixture(t,{db,dir,flags,host:context.host});await context.start({everyMs:3600000});t.after(()=>context.stop());
  return {...f,context,db,dir,done:()=>f.net.filter(n=>n.p==='/complete').map(n=>n.body)};
}
const inOne={batchMessages:true,oneChat:true,oneChatDatabaseContext:true};
for(const [name,flags] of [['today\'s conversations',{batchMessages:true}],['one conversation with history',inOne]])
test('three quick messages become one ordered request, one reply, and every message is reported handled ('+name+')',async t=>{
  const f=await setup(t,{flags}),ids=[];
  for(const text of ['look at these','https://example.test/a','https://example.test/b']){ids.push((await f.post(text)).guid);await wait(150);}
  assert.equal(f.runs().length,0,'it waits for the rest');
  await wait(1200);await f.lumos.processInbox();
  assert.equal(f.runs().length,1);const [run]=f.runs();
  assert.match(run.prompt,/^look at these\nhttps:\/\/example\.test\/a\nhttps:\/\/example\.test\/b/);
  assert.deepEqual(ids.map(g=>f.inbox(g).run_id),[run.id,run.id,run.id]);
  f.finishRun(run.id,'Both read.');await f.lumos.deliver();await f.lumos.deliver();
  assert.deepEqual(f.texts().map(x=>x.message),['Both read.']);
  assert.deepEqual(f.done().map(b=>b.guid).sort(),[...ids].sort());assert.ok(f.done().every(b=>b.outcome==='success'));
});
test('messages further apart stay separate, and a steady stream is cut off after three seconds',async t=>{
  const f=await setup(t);
  await f.post('first');await wait(1200);await f.lumos.processInbox();assert.equal(f.runs().length,1);
  await f.post('second');await wait(1200);await f.lumos.processInbox();assert.equal(f.runs().length,2);
  const from=Date.now();let n=0;while(Date.now()-from<4200){await f.post('stream '+(++n));await wait(300);}
  await wait(1200);await f.lumos.processInbox();
  const streams=f.runs().slice(2);assert.equal(streams.length,2);
  assert.equal(streams.flatMap(r=>r.prompt.match(/stream \d+/g)).length,n,'every message is in exactly one request');
});
test('a command is never delayed and never merged',async t=>{
  const f=await setup(t);await f.post('do something long');const {guid:stop}=await f.post('/stop');
  assert.equal(f.inbox(stop).state,'command');assert.equal(f.runs().length,1);assert.equal(f.runs()[0].prompt.startsWith('do something long'),true);
});
test('a restart during the wait loses nothing',async t=>{
  const f=await setup(t);const a=await f.post('one'),b=await f.post('two');assert.equal(f.runs().length,0);await f.lumos.stop();await f.context.stop();
  const g=await setup(t,{db:f.db,dir:f.dir});await g.lumos.processInbox();
  assert.ok(g.runs().length>=1);for(const m of [a,b])assert.equal(g.inbox(m.guid).state,'ingested');
  const all=g.runs().map(r=>r.prompt).join('\n');assert.match(all,/one/);assert.match(all,/two/);
});
test('photos and text sent together arrive in the same request, and off means no waiting',async t=>{
  const f=await setup(t);await f.post('what is this plant');
  f.db.prepare("UPDATE lumos_inbox SET payload=json_set(payload,'$.data.attachments',json('[{\"guid\":\"att-1\",\"mimeType\":\"image/png\",\"transferName\":\"plant.png\"}]'))").run();
  await f.post('found it by the shed');await wait(1200);await f.lumos.processInbox();
  assert.equal(f.runs().length,1);assert.match(f.runs()[0].prompt,/what is this plant\nfound it by the shed[\s\S]*plant\.png/);
  const off=await setup(t,{flags:{}});await off.post('hello');assert.equal(off.runs().length,1);
});
