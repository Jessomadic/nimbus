// Step 14: a request spoken to the screen is the owner's message like an iMessage;
// only the way back differs (the short part is spoken, a list goes to iMessage).
import test from 'node:test';
import assert from 'node:assert/strict';
import {lumosFixture,mapPrimary} from './helpers/lumos2-fixture.mjs';

const id=n=>'cccccccc-bbbb-4ccc-8ddd-'+String(n).padStart(12,'0');
const make=async(t,o={})=>{
  const spoken=[],f=await lumosFixture(t,{flags:{oneChat:true,ownerName:'Jesse',...o.flags},
    extra:{memory:{prefetch:async()=>['Likes short answers']},voiceReply:o.voiceReply||(x=>{spoken.push(x);return true;})}});
  if(o.map!==false)mapPrimary(f.db);
  return {...f,spoken};
};

test('heard refuses what is not the owner speaking from the screen',async t=>{
  const f=await make(t);
  await assert.rejects(()=>f.lumos.heard({id:'x',text:'hi'}),e=>e.code==='invalid');
  await assert.rejects(()=>f.lumos.heard({id:id(1),text:'  '}),e=>e.code==='invalid');
  const off=await make(t,{flags:{oneChat:false}});
  await assert.rejects(()=>off.lumos.heard({id:id(3),text:'hi'}),e=>e.code==='lumos_off');
  const none=await make(t,{map:false});
  await assert.rejects(()=>none.lumos.heard({id:id(3),text:'hi'}),e=>e.code==='lumos_off');
  assert.equal(none.runs().length,0);
});

test('a spoken request is the owner message in the one conversation, once',async t=>{
  const f=await make(t);
  await f.post('Hello by iMessage');
  const {runId}=await f.lumos.heard({id:id(1).toUpperCase(),text:'pay number one',earlier:'\n\n<x>before</x>'});
  const run=f.runs().find(r=>r.id===runId);
  assert.equal(run.source,'lumos');
  assert.equal(run.thread,'room:900');
  assert.equal(run.origin_request_id,'lumos:voice:'+id(1));
  assert.ok(run.prompt.startsWith('pay number one'));
  for(const part of ['<spoken-request>','Jesse said this aloud','three short sentences','<x>before</x>','Likes short answers','<remembered-facts>'])assert.ok(run.prompt.includes(part),part);
  const row=f.inbox('voice:'+id(1));
  assert.equal(row.state,'ingested');
  assert.equal(row.run_id,runId);
  assert.equal(JSON.parse(row.payload).data.text,'pay number one');
  assert.equal(f.delivery(runId).state,'waiting');
  assert.deepEqual(await f.lumos.heard({id:id(1),text:'pay number one'}),{runId},'the same request is never started twice');
  assert.equal(f.runs().length,2);
  assert.equal(f.net.filter(n=>/typing/.test(n.p)).length,1,'the typing sign only for iMessage');
  const after=await f.post('And by iMessage again');
  assert.equal(after.status,200);
  assert.equal(f.runs().length,3);
});

test('the short part is spoken, the list goes to iMessage, nothing goes twice',async t=>{
  const f=await make(t);
  const a=(await f.lumos.heard({id:id(1),text:'what do I owe'})).runId;
  f.finishRun(a,'You have two payments. I sent you the list.\n---\n1 Bookshop $10.00\n2 Toy store $20.00');
  await f.lumos.deliver();
  await f.lumos.deliver();
  assert.deepEqual(f.spoken,[{runId:a,say:'You have two payments. I sent you the list.'}]);
  assert.equal(f.texts().length,1);
  assert.match(JSON.stringify(f.texts()[0]),/1 Bookshop \$10\.00/);
  assert.doesNotMatch(JSON.stringify(f.texts()[0]),/You have two payments|---/);
  assert.equal(f.delivery(a).state,'replied');
  const out=f.db.prepare('SELECT state,plan FROM ob_outbox WHERE run_id=?').all(a);
  assert.equal(out.length,1);
  assert.equal(out[0].state,'submitted');
  assert.match(out[0].plan,/Bookshop/,'the payment rules find the list where they look for it');
  const b=(await f.lumos.heard({id:id(2),text:'how are you'})).runId;
  f.finishRun(b,'I am fine.');
  await f.lumos.deliver();
  assert.equal(f.texts().length,1,'nothing for iMessage');
  assert.equal(f.delivery(b).state,'replied');
});

test('without the screen the whole reply goes to iMessage',async t=>{
  for(const voiceReply of [()=>false,()=>{throw new Error('gone');},()=>'yes']){
    const f=await make(t,{voiceReply});
    const a=(await f.lumos.heard({id:id(1),text:'what do I owe'})).runId;
    f.finishRun(a,'You have one payment.\n---\n1 Amazon');
    await f.lumos.deliver();
    const all=f.texts().map(x=>JSON.stringify(x)).join(' ');
    assert.match(all,/You have one payment/);
    assert.match(all,/1 Amazon/);
    assert.doesNotMatch(all,/---/);
    assert.equal(f.delivery(a).state,'replied');
  }
});

test('an iMessage is answered as before, also with a line of dashes',async t=>{
  const f=await make(t);
  await f.post('hi');
  f.finishRun(1,'Hello.\n---\nMore.');
  await f.lumos.deliver();
  assert.deepEqual(f.spoken,[]);
  assert.match(f.texts().map(x=>JSON.stringify(x)).join(' '),/---/);
});

// --- Step 40: no spoken reply gets lost ---------------------------------------
const REPLY='I paid Amazon, but Nike failed.\n---\n1 Nike $20',SAY='I paid Amazon, but Nike failed.';
const notes=f=>f.db.prepare("SELECT id,text,state FROM lumos_notes WHERE id LIKE 'cmd-spoken-%'").all().map(x=>({...x}));
const all=f=>f.texts().map(x=>JSON.stringify(x)).filter(x=>x.includes('Nike failed'));
const spoken=async(t,n,o={})=>{const f=await make(t,o),run=(await f.lumos.heard({id:id(n),text:'pay all'})).runId;f.finishRun(run,REPLY);await f.lumos.deliver();return{f,run};};

test('the text is saved before he speaks and gone when he does not',async t=>{
  const box={},f=await make(t,{voiceReply:()=>{box.at=notes(f).length;return true;}});
  const run=(await f.lumos.heard({id:id(1),text:'pay all'})).runId;
  f.finishRun(run,REPLY);
  await f.lumos.deliver();
  assert.equal(box.at,1,'the note is there before voiceReply is called');
  assert.deepEqual(notes(f),[{id:'cmd-spoken-'+run,text:SAY,state:'speaking'}]);
  const g=await make(t,{voiceReply:()=>false});
  const r=(await g.lumos.heard({id:id(2),text:'pay all'})).runId;
  g.finishRun(r,REPLY);
  await g.lumos.deliver();
  assert.deepEqual(notes(g),[],'not spoken: the note is deleted and iMessage gets the whole reply');
  assert.match(g.texts().map(x=>JSON.stringify(x)).join(' '),/Nike failed/);
});

test('heard completely: nothing goes to iMessage',async t=>{
  const {f,run}=await spoken(t,1);
  f.lumos.voiceHeard({runId:run,heard:true});
  assert.deepEqual(notes(f),[]);
  await f.lumos.tick();await f.lumos.tick();
  assert.equal(all(f).length,0);
  f.lumos.voiceHeard({runId:run,heard:false});
  await f.lumos.tick();
  assert.equal(all(f).length,0,'a second report sends something');
});

test('not heard: it goes to iMessage, once',async t=>{
  for(const heard of [false,undefined,'yes']){
    const {f,run}=await spoken(t,1);
    f.lumos.voiceHeard({runId:run,heard});
    assert.equal(all(f).length,0,'voiceHeard itself sends nothing');
    await f.lumos.tick();await f.lumos.tick();
    assert.equal(all(f).length,1);
    assert.equal(notes(f)[0].state,'sent');
    assert.equal(f.delivery(run).state,'replied');
    f.lumos.voiceHeard({runId:run,heard:false});
    await f.lumos.tick();
    assert.equal(all(f).length,1);
  }
});

test('nobody waits any more: only the usual way',async t=>{
  const {f,run}=await spoken(t,1,{voiceReply:()=>false});
  assert.deepEqual(notes(f),[]);
  await f.lumos.tick();
  assert.equal(all(f).length,1);
  f.lumos.voiceHeard({runId:run,heard:false});f.lumos.voiceHeard({});f.lumos.voiceHeard();
  await f.lumos.tick();
  assert.equal(all(f).length,1);
});

test('no report comes for 15 minutes',async t=>{
  const {f,run}=await spoken(t,1),age=s=>f.db.prepare('UPDATE lumos_notes SET updated_at=unixepoch()-? WHERE id=?').run(s,'cmd-spoken-'+run);
  age(840);
  await f.lumos.tick();
  assert.equal(all(f).length,0,'too early');
  age(960);
  f.db.prepare("UPDATE lumos_delivery SET state='waiting' WHERE run_id=?").run(run);
  f.db.prepare("UPDATE runs SET status='running' WHERE id=?").run(run);
  await f.lumos.tick();
  assert.equal(all(f).length,0,'the delivery itself is still open and would send it a second time');
  f.db.prepare("UPDATE lumos_delivery SET state='replied' WHERE run_id=?").run(run);
  await f.lumos.tick();
  assert.equal(all(f).length,1);
});

test('Nimbus ended while he spoke',async t=>{
  const {f,run}=await spoken(t,1);
  f.conf.lumos.ingressPort=0;
  await f.lumos.start();
  try{
    await f.lumos.tick();await f.lumos.tick();
    assert.equal(all(f).length,1,'the reply is lost with the start');
    assert.equal(notes(f)[0].state,'sent');
  }finally{await f.lumos.stop();}
});

test('the next request does not get it as a message of its own',async t=>{
  const {f,run}=await spoken(t,1);
  f.lumos.voiceHeard({runId:run,heard:false});
  await f.lumos.tick();
  const next=(await f.lumos.heard({id:id(3),text:'and now?'})).runId;
  assert.ok(!f.runs().find(r=>r.id===next).prompt.includes('Nike failed'));
});

test('the search for uncertain messages begins at a number of the bridge',async t=>{
  const f=await make(t);
  await f.post('hi');
  for(let i=0;i<80;i++)await f.lumos.heard({id:id(100+i),text:'hello '+i});
  assert.ok(f.db.prepare('SELECT cursor FROM ob_binding').get().cursor>=181);
  f.finishRun(1,'Hello.');
  await f.lumos.deliver();
  f.db.prepare("UPDATE ob_outbox SET state='uncertain'").run();
  f.net.length=0;
  await f.lumos.deliver().catch(()=>{});
  assert.ok(f.net.find(n=>n.p.startsWith('/api/v1/events')),'it looks in the bridge');
});
