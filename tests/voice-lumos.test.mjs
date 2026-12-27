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
