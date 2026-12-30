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

// --- Step 43: what was spoken is remembered -----------------------------------
const vid=n=>'voice-'+id(n);
const on=async t=>{
  const f=await make(t);
  f.db.prepare("INSERT OR IGNORE INTO bots(id, name) VALUES(8, 'reviewer'), (9, 'validator')").run();
  Object.assign(f.conf.lumos,{reviewerBotId:8,validatorBotId:9,reviewEvery:3});
  return f;
};
const say=(f,n,text)=>f.lumos.recordSent(vid(n),'A quick answer by voice. Jesse asked: "'+text+'" You said: "Good to know."');
const reviews=f=>f.db.prepare('SELECT * FROM lumos_reviews ORDER BY id').all();

test('step 43: three quick exchanges are looked at for the memory',async t=>{
  const f=await on(t);
  say(f,1,'my car is a blue Honda');
  say(f,2,'how far is Mars');
  assert.equal(reviews(f).length,0,'two together are not enough');
  say(f,3,'I get up at six');
  assert.equal(reviews(f).length,1,'the third one starts the review');
  const x=JSON.parse(reviews(f)[0].exchanges);
  assert.equal(x.length,3);
  assert.match(JSON.stringify(x),/blue Honda.*Mars.*up at six/,'in order of time');
  const p=f.runs().find(r=>r.id===reviews(f)[0].reviewer_run).prompt;
  assert.match(p,/blue Honda/,'the reviewer sees what was spoken');
});

test('step 43: the review keeps the last six, and a quick answer is at most 3000',async t=>{
  const f=await on(t);
  const base=f.db.prepare('SELECT unixepoch() t').get().t-100;
  const add=(n,text,at)=>f.db.prepare("INSERT INTO lumos_notes(id,text,state,updated_at) VALUES(?,?,'sent',?)").run(vid(n),text,at);
  for(let i=1;i<=5;i++)add(i,'A quick answer by voice. Jesse asked: "q" You said: "thing number '+i+'"',base+i);
  add(6,'A quick answer by voice. Jesse asked: "q" You said: "'+'x'.repeat(4000)+'"',base+6);
  say(f,7,'last one');
  assert.equal(reviews(f).length,1);
  const x=JSON.parse(reviews(f)[0].exchanges);
  assert.equal(x.length,6,'only the last six count');
  assert.ok(x[0].spoken.includes('thing number 2'),'the oldest kept is number 2');
  assert.ok(!x[0].spoken.includes('thing number 1'),'the oldest is pushed out');
  assert.ok(x[5].spoken.includes('last one'));
  assert.ok(x.every(e=>e.spoken.length<=3000),'a quick answer is at most 3000 characters');
  assert.equal(x[4].spoken.length,3000,'the long one is cut');
});

test('step 43: a review error is logged and never breaks the note',async t=>{
  const f=await on(t);
  f.db.exec('DROP TABLE lumos_reviews');
  f.lumos.recordSent('sched:1','A scheduled check');
  assert.deepEqual(f.logs,[],'other notes start no review');
  f.lumos.recordSent(vid(1),'A quick answer by voice. Jesse asked: "x" You said: "y"');
  assert.ok(f.db.prepare('SELECT text FROM lumos_notes WHERE id=?').get(vid(1)),'the note is there');
  assert.ok(f.logs.some(l=>l.includes('Lumos review:')),'the error is logged');
});

test('step 43: a spoken-only reply counts for the memory review',async t=>{
  const f=await on(t);
  say(f,1,'first thing');
  f.db.prepare('UPDATE lumos_notes SET updated_at=updated_at-10').run();
  const a=(await f.lumos.heard({id:id(2),text:'pay all'})).runId;
  f.finishRun(a,'Everything is paid.');
  await f.lumos.deliver();
  assert.equal(reviews(f).length,0,'two together are not enough');
  const b=(await f.lumos.heard({id:id(3),text:'remind me of the third thing'})).runId;
  f.finishRun(b,'I will.');
  await f.lumos.deliver();
  assert.equal(reviews(f).length,1,'the spoken-only replies count too');
  assert.match(reviews(f)[0].exchanges,/first thing.*pay all.*Everything is paid.*third thing/,'quick and spoken turns in order');
});

test('step 43: the prompt keeps the last eight quick answers and the notices, in time order',async t=>{
  const f=await make(t);
  const base=f.db.prepare('SELECT unixepoch() t').get().t-200;
  const add=(id_,text,at)=>f.db.prepare("INSERT INTO lumos_notes(id,text,state,updated_at) VALUES(?,?,'sent',?)").run(id_,text,at);
  for(let i=1;i<11;i++)add(vid(i),'A quick answer by voice. Jesse asked: "q" You said: "thing number '+i+'."',base+2*i);
  add('sched:1','The garage door is open',base+13);
  const run=(await f.lumos.heard({id:id(50),text:'and now?'})).runId;
  const p=f.runs().find(r=>r.id===run).prompt;
  assert.match(p,/garage door/,'the notice is not pushed out');
  for(const n of [3,6,10])assert.ok(p.includes('thing number '+n+'.'),'number '+n+' is missing');
  assert.ok(!p.includes('thing number 2.'),'only the last eight quick answers');
  assert.ok(p.indexOf('garage door')>p.indexOf('thing number 6.')&&p.indexOf('garage door')<p.indexOf('thing number 7.'),'together in order of time');
});

// --- Step 44: the feeling word never leaves the screen -------------------------
test('step 44: the reply goes to the voice without the word, with the mood',async t=>{
  const f=await make(t);
  const run=(await f.lumos.heard({id:id(1),text:'how did it go'})).runId;
  f.finishRun(run,'[proud] Everything is paid.');
  await f.lumos.deliver();
  assert.deepEqual(f.spoken,[{runId:run,say:'Everything is paid.',mood:'proud'}]);
  assert.deepEqual(notes(f),[{id:'cmd-spoken-'+run,text:'Everything is paid.',state:'speaking'}],'the note keeps the spoken text without the word');
  assert.equal(f.delivery(run).state,'replied');
});

test('step 44: without a feeling the voice call stays as it was',async t=>{
  const f=await make(t);
  const run=(await f.lumos.heard({id:id(1),text:'how are you'})).runId;
  f.finishRun(run,'I am fine.');
  await f.lumos.deliver();
  assert.deepEqual(f.spoken,[{runId:run,say:'I am fine.'}],'no mood key when there is none');
});

test('step 44: the prompt tells the model about the six feelings',async t=>{
  const f=await make(t);
  const run=(await f.lumos.heard({id:id(1),text:'hello'})).runId;
  const p=f.runs().find(r=>r.id===run).prompt;
  assert.match(p,/Your body can show a feeling/);
  for(const m of ['happy','excited','proud','confused','sorry','surprised'])assert.ok(p.includes('['+m+']'),m);
  assert.ok(p.includes('It is not read aloud'));
});

test('step 44: the word never reaches iMessage or the memory',async t=>{
  const f=await on(t);
  const replies=['[Sorry] Nike has failed.\n---\n1 Nike $20','[Happy] All done.','[Proud] Look at this.'];
  for(let i=1;i<=3;i++){
    const run=(await f.lumos.heard({id:id(i),text:'question '+i})).runId;
    f.finishRun(run,replies[i-1]);
    await f.lumos.deliver();
  }
  const all=f.texts().map(x=>JSON.stringify(x)).join(' ');
  assert.doesNotMatch(all,/sorry|happy|proud/i,'the word is never sent by iMessage');
  assert.equal(reviews(f).length,1,'the third reply starts the review');
  const x=JSON.parse(reviews(f)[0].exchanges);
  const lumos=x.map(e=>e.lumos||'').join(' ');
  assert.doesNotMatch(lumos,/sorry|happy|proud/i,'the memory keeps the reply without the word');
  assert.match(lumos,/Nike has failed/,'the reply is still remembered');
});
