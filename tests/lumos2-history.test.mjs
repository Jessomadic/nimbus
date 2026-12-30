// Lumos 2.0: the context store is built from Lumos's own history, and using it costs Lumos nothing
// it can do today (sending photos and reactions, always answering, explaining failures).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {load,lumosFixture,tempDir,SCHEMA,ROUTE,CHAT,OWNER,guid} from './helpers/lumos2-fixture.mjs';
const DAY=86400,FLAGS={oneChat:true,oneChatDatabaseContext:true,ownerName:'Jesse'};
const secs=()=>Math.floor(Date.now()/1000);

async function setup(t,{flags=FLAGS,dir=tempDir(t),db,history=true,route=ROUTE,start=true}={}){
  const {createLumosContext}=await load('lumos-provision.mjs');
  const own=!db;db??=new DatabaseSync(':memory:');if(own){db.exec(SCHEMA);t.after(()=>db.close());}
  const errors=[],conf={lumos:{enabled:true,botId:7,...flags}};
  const context=createLumosContext({db,getConfig:()=>conf,loadRoute:()=>route,dataDir:dir,redact:s=>s.replaceAll('hunter2-secret','[redacted]'),log:{error:(...a)=>errors.push(a.join(' ')),warn(){}}});
  const f=await lumosFixture(t,{db,dir,host:context.host,flags});
  if(history&&own){
    db.exec("INSERT INTO rooms VALUES(27,'Lumos: Garden',7,0),(28,'Lumos: Older',7,0);INSERT INTO ob_topic VALUES('lumos',1,'topic-old','room:28'),('lumos',1,'topic-now','room:27');");
    db.exec("INSERT INTO lumos_topics(id,label,anchor,updated_at) VALUES('topic-old','Older','x',1),('topic-now','Garden','x',2);INSERT INTO lumos_state VALUES('current','topic-now');");
    const said=(n,ageDays,text,reply)=>{const at=secs()-ageDays*DAY,run=1000+n;
      db.prepare("INSERT INTO runs(id,bot_id,thread,prompt,status,source) VALUES(?,7,'room:28',?,'done','lumos')").run(run,text);
      db.prepare("INSERT INTO lumos_inbox(guid,received_at,payload,state,run_id) VALUES(?,?,?,'ingested',?)").run(guid(900+n),at,JSON.stringify({data:{text}}),run);
      db.prepare("INSERT INTO messages(thread,author,kind,body,run_id) VALUES('room:28','7','text',?,?)").run(reply,run);
      db.prepare("INSERT INTO lumos_delivery(run_id,guid,state,outcome,complete_state,updated_at) VALUES(?,?,'replied','success','done',?)").run(run,guid(900+n),at);};
    said(1,10,'We planted tomatoes along the back fence','Noted. Tomatoes are along the back fence.');
    said(2,20,'The garage door code is hunter2-secret','I will not repeat that code.');
    said(3,90,'My ancient canoe is in the barn','Canoe noted.');
  }
  const first=start?await context.start({everyMs:3600000}):null;t.after(()=>context.stop());
  return {...f,context,first,errors,dir,db,conf};
}
const answer=async(f,run,text)=>{f.finishRun(run.id,text);await f.lumos.deliver();};
const last=f=>f.runs().at(-1);
const indexText=dir=>{const folder=join(dir,'lumos','context'),name=fs.readdirSync(folder).filter(n=>/^index-.*\.db$/.test(n));assert.equal(name.length,1,'one index is kept');
  const d=new DatabaseSync(join(folder,name[0]),{readOnly:true});try{return d.prepare('SELECT body FROM docs').all().map(r=>r.body).join('\n');}finally{d.close();}};

test('switched off, nothing is created and nothing changes',async t=>{
  const f=await setup(t,{flags:{}});
  assert.equal(f.first.ready,false);assert.equal(f.context.status().enabled,false);
  assert.equal(fs.existsSync(join(f.dir,'lumos','context')),false);
  assert.equal(f.db.prepare("SELECT count(*) n FROM lumos_state WHERE key='one_chat_primary'").get().n,0);
});
test('the store holds two months of both sides, redacted, and the current conversation becomes the one conversation',async t=>{
  const f=await setup(t);
  assert.equal(f.first.ready,true,f.first.reason+' '+f.errors);assert.equal(f.first.messages,4);
  const text=indexText(f.dir);
  assert.match(text,/planted tomatoes/);assert.match(text,/Tomatoes are along/);assert.doesNotMatch(text,/hunter2/);assert.match(text,/\[redacted\]/);assert.doesNotMatch(text,/canoe/i);
  assert.equal(f.db.prepare("SELECT value FROM lumos_state WHERE key='one_chat_primary'").get().value,'topic-now');
});
test('two calendar months, also across short months and years',async()=>{
  const {twoMonthsBefore}=await load('lumos-provision.mjs');const at=(...a)=>new Date(...a).getTime();
  assert.equal(twoMonthsBefore(at(2026,11,22,9,30)),at(2026,9,22,9,30));
  assert.equal(twoMonthsBefore(at(2027,0,15,8)),at(2026,10,15,8));
  assert.equal(twoMonthsBefore(at(2026,3,30,8)),at(2026,1,28,8));
});
test('an ordinary sentence finds the earlier conversation and the answer is delivered once',async t=>{
  const f=await setup(t);
  await f.post('hey do you remember where we put the tomatoes this year?');
  const run=last(f);assert.equal(run.thread,'room:27');assert.match(run.prompt,/<one-chat-context>[\s\S]*back fence/);
  await answer(f,run,'Along the back fence.');await f.lumos.deliver();
  assert.deepEqual(f.texts().map(x=>x.message),['Along the back fence.']);
  await f.post('ok thanks');assert.doesNotMatch(last(f).prompt,/garage|\[redacted\]/,'unrelated history is not added');
});
test('a run that used history can still send files, and not after the authority is revoked',async t=>{
  const f=await setup(t);
  const {runAuthority,dispatchOpenBubbles}=await load('openbubbles-dispatch.js');
  await f.post('send me the tomatoes picture');const run=last(f),bot=f.db.prepare('SELECT * FROM bots WHERE id=7').get();
  assert.equal(f.db.prepare('SELECT count(*) n FROM lumos_context_stamp WHERE run_id=?').get(run.id).n,1);
  assert.ok(runAuthority(run.id),'the run has its bridge tools');
  const photo=join(f.dir,'garden.png');fs.writeFileSync(photo,Buffer.from('89504e470d0a1a0a','hex'));
  const send=n=>dispatchOpenBubbles(bot,{operationId:'photo-'+n,kind:'attachments',files:[{path:photo}]},{runId:run.id,openBubblesAuthority:runAuthority(run.id)});
  const sent=()=>f.net.filter(n=>n.p.startsWith('/api/v1/message/')).length,before=sent();
  await send(1);assert.equal(sent(),before+1);
  const a=new DatabaseSync(join(f.dir,'lumos','context','authority.db'));a.exec('UPDATE lumos_context_authority SET active=0');a.close();
  await assert.rejects(send(2));assert.equal(sent(),before+1,'nothing is sent after revocation');
});
test('when the store is not usable the owner still gets an answer, without history',async t=>{
  const f=await setup(t);
  for(const breakIt of [()=>fs.writeFileSync(join(f.dir,'lumos','context','policy.db'),'broken'),()=>{const a=new DatabaseSync(join(f.dir,'lumos','context','authority.db'));a.exec('UPDATE lumos_context_authority SET active=0');a.close();}]){
    breakIt();const count=f.runs().length;
    const {guid:id}=await f.post('where are the tomatoes');
    assert.equal(f.runs().length,count+1,String(f.inbox(id)?.error));assert.equal(last(f).thread,'room:27');assert.doesNotMatch(last(f).prompt,/one-chat-context/);
    const n=f.texts().length;await answer(f,last(f),'Let me look.');assert.equal(f.texts().length,n+1);
  }
  // Maintenance never switches a revoked store back on.
  assert.equal((await f.context.refresh()).ready,false);
  const a=new DatabaseSync(join(f.dir,'lumos','context','authority.db'),{readOnly:true});assert.equal(a.prepare('SELECT active FROM lumos_context_authority').get().active,0);a.close();
});
test('a run that used history and then fails is explained to the owner',async t=>{
  const f=await setup(t);await f.post('where are the tomatoes');const run=last(f);
  f.db.prepare("UPDATE runs SET status='error',last_error='model stopped' WHERE id=?").run(run.id);
  await f.lumos.deliver();assert.equal(f.texts().length,1);assert.notEqual(f.delivery(run.id).state,'withheld');
});
test('new messages join the store only when no reply depends on the current one',async t=>{
  const f=await setup(t);const now=()=>f.context.host.currentAuthority({account:ROUTE.bot,owner:OWNER,chat:CHAT})?.generation;
  const before=now();assert.ok(before);
  await f.post('the zucchini are next to the shed');const run=last(f);
  await f.context.refresh();assert.equal(now(),before,'unchanged while a reply is open');
  await answer(f,run,'Got it, zucchini by the shed.');assert.equal(f.texts().length,1);
  assert.equal((await f.context.refresh()).ready,true);assert.notEqual(now(),before);assert.match(indexText(f.dir),/zucchini/);
  const same=now();await f.context.refresh();assert.equal(now(),same,'no rebuild without new messages');
  await f.post('where are the zucchini');await answer(f,last(f),'Next to the shed.');assert.equal(f.texts().length,2);
});
test('messages arriving while the store is being rebuilt are all answered',async t=>{
  const f=await setup(t);await f.post('the beans are in the raised bed');await answer(f,last(f),'Beans, raised bed.');
  const building=f.context.refresh(),posts=[];for(let i=0;i<4;i++){posts.push(f.post('where are the beans '+i));await new Promise(r=>setImmediate(r));}
  await building;await Promise.all(posts);const runs=f.runs().filter(r=>/^where are the beans/.test(r.prompt));
  assert.equal(runs.length,4);const n=f.texts().length;for(const r of runs)await answer(f,r,'Raised bed.');
  assert.equal(f.texts().length,n+4);
});
test('a restart keeps the store and still delivers a reply that was in progress',async t=>{
  const f=await setup(t);await f.post('where are the tomatoes');const run=last(f);
  await f.lumos.stop();await f.context.stop();
  const g=await setup(t,{dir:f.dir,db:f.db});assert.equal(g.first.ready,true,g.first.reason);
  const {runAuthority}=await load('openbubbles-dispatch.js');assert.ok(runAuthority(run.id));
  await answer(g,run,'By the back fence.');assert.deepEqual(g.texts().map(x=>x.message),['By the back fence.']);
});
test('an unverified chat is never used, and a first install gets a conversation',async t=>{
  const bad=await setup(t,{route:{...ROUTE,direct:false}});assert.equal(bad.first.ready,false);assert.match(bad.first.reason,/private chat/);
  const fresh=await setup(t,{history:false});assert.equal(fresh.first.ready,true,fresh.first.reason+' '+fresh.errors);
  await fresh.post('hello');assert.equal(fresh.runs().length,1);await answer(fresh,last(fresh),'Hi.');assert.equal(fresh.texts().length,1);
});
