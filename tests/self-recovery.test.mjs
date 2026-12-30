import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createSelfRecovery,WAITS} from '../runtime/self-recovery.js';

function fixture(extra={}){
  const db=new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE bots(id INTEGER PRIMARY KEY,template TEXT);
    CREATE TABLE runs(id INTEGER PRIMARY KEY,bot_id INTEGER,thread TEXT,source TEXT,status TEXT,parent_run INTEGER,checkpoint TEXT,last_error TEXT);
    CREATE TABLE tool_calls(id INTEGER PRIMARY KEY,run_id INTEGER,name TEXT,state TEXT,result TEXT);
    CREATE TABLE task_events(run_id INTEGER,type TEXT,created_at INTEGER);CREATE TABLE task_questions(run_id INTEGER,status TEXT);CREATE TABLE approvals(run_id INTEGER,status TEXT);CREATE TABLE ob_outbox(run_id INTEGER,state TEXT);
    INSERT INTO bots VALUES(22,'orchestrator'),(2,'builder'),(45,'')`);
  const f={db,resumed:[],events:[],time:1e12,ready:true};
  const q=sql=>db.prepare(sql);
  f.make=()=>createSelfRecovery({db,q,now:()=>f.time,sourceReady:async()=>f.ready,event:(id,type,body)=>f.events.push([id,type,body]),
    resume:(id,options)=>{q("UPDATE runs SET status='queued',last_error=NULL WHERE id=?").run(id);f.resumed.push([id,options]);},...extra});
  f.r=f.make();
  f.run=(id,{bot=22,source='lumos',status='interrupted',parent=null,state={},thread='bot:'+bot,error=null}={})=>q('INSERT INTO runs VALUES(?,?,?,?,?,?,?,?)').run(id,bot,thread,source,status,parent,JSON.stringify({messages:[],...state}),error);
  f.call=(run,state='done',result={ok:true})=>q('INSERT INTO tool_calls(run_id,name,state,result) VALUES(?,?,?,?)').run(run,'run_checks',state,JSON.stringify(result));
  f.set=(id,status,error=null)=>q('UPDATE runs SET status=?,last_error=? WHERE id=?').run(status,error,id);
  f.ids=()=>f.resumed.splice(0).map(x=>x[0]);
  return f;
}

test('after a restart a coordinator goes on together with the worker it was waiting for, whoever asked for the work',()=>{
  for(const source of ['user','the user','lumos','api']){
    const f=fixture();f.run(1,{source});f.run(2,{bot:2,source:'Orchestrator',parent:1});f.call(1);f.call(2);
    // What ended before the restart has no say: a failed and a stopped assignment are settled.
    f.run(3,{bot:2,source:'Orchestrator',parent:1,status:'error',state:{noProgress:true,assignmentFailure:{code:'no_progress'}}});
    f.run(4,{bot:2,source:'Orchestrator',parent:1,status:'stopped'});
    assert.deepEqual(f.r.continueAfterRestart([2,1]),[1,2],source);
    assert.match(f.resumed[0][1].continuation,/never repeat a completed or uncertain effect/);
    assert.deepEqual(f.events.map(e=>e[1]),['coordinator.recovered','task.recovered']);
  }
});
test('after a restart nothing goes on whose last action is unknown, or that was refused, stopped or stuck',()=>{
  const f=fixture();
  f.run(1);f.call(1,'uncertain');
  f.run(2,{state:{noProgress:true}});f.run(3,{state:{hostDenied:true}});f.run(4,{status:'stopped'});
  f.run(5);f.call(5,'done',{denied:true});
  f.run(6);f.db.exec("INSERT INTO approvals VALUES(6,'denied')");
  f.run(7);f.db.exec("INSERT INTO task_questions VALUES(7,'pending')");
  f.run(8);f.db.exec("INSERT INTO ob_outbox VALUES(8,'uncertain')");
  f.run(9,{state:{explicitStop:true}});f.run(10,{state:{refusal:'no'}});
  assert.deepEqual(f.r.continueAfterRestart([1,2,3,4,5,6,7,8,9,10]),[]);
  assert.equal(f.events.filter(e=>e[1]==='task.recovery_held').length,9,'each one says why, the stopped one is not even asked');
});
test('messages of Lumos, scheduled checks, rooms and workers without a coordinator that goes on stay as they are',()=>{
  const f=fixture();f.run(1,{bot:45});f.run(2,{source:'schedule'});f.run(3,{thread:'room:4'});
  f.run(4,{state:{noProgress:true}});f.run(5,{bot:2,source:'Orchestrator',parent:4});
  assert.deepEqual(f.r.continueAfterRestart([1,2,3,4,5]),[]);
});
test('a worker goes on when its coordinator only waits for an answer of the owner',()=>{
  const f=fixture();f.run(1,{status:'waiting_input'});f.run(2,{bot:2,source:'Orchestrator',parent:1});
  assert.deepEqual(f.r.continueAfterRestart([2]),[2]);
});
test('a task that never gets one action further is not taken up at every start for ever',()=>{
  const f=fixture();f.run(1);f.call(1);
  for(let n=0;n<3;n++){f.set(1,'interrupted');assert.deepEqual(f.make().continueAfterRestart([1]),[1]);}
  f.set(1,'interrupted');assert.deepEqual(f.make().continueAfterRestart([1]),[]);
  f.call(1);assert.deepEqual(f.make().continueAfterRestart([1]),[1],'one new action and it may go on again');
});
test('a task that found no model goes on when one is there again, and waits longer each time without giving up',async()=>{
  const f=fixture();f.run(1,{status:'paused',error:'No source'});f.ready=false;
  assert.equal(f.r.paused(1,'waterfall_exhausted'),true);assert.equal(f.r.goesOn(1),true);
  assert.deepEqual(await f.r.tick(),[]);
  f.time+=WAITS[0];assert.deepEqual(await f.r.tick(),[],'still none');
  f.ready=true;f.time+=60000;assert.deepEqual(await f.r.tick(),[1]);
  for(let n=1;n<12;n++){
    f.set(1,'paused');f.r.paused(1,'waterfall_exhausted');const wait=WAITS[Math.min(n,WAITS.length-1)];
    f.time+=wait-1;assert.deepEqual(await f.r.tick(),[],'attempt '+n);f.time+=1;assert.deepEqual(await f.r.tick(),[1],'attempt '+n);
  }
  f.call(1);f.set(1,'paused');f.r.paused(1,'waterfall_exhausted');f.time+=WAITS[0];assert.deepEqual(await f.r.tick(),[1],'after an action the short time counts again');
});
test('a loop gets a second look that names the cause; the same place again stays stopped',async()=>{
  const f=fixture();f.run(1,{status:'paused',error:'Local model kept repeating ask_worker without new evidence',state:{noProgress:true}});f.call(1);
  f.r.paused(1,'no_progress');f.time+=WAITS[0];assert.deepEqual(await f.r.tick(),[1]);
  assert.match(f.resumed[0][1].continuation,/kept repeating ask_worker[\s\S]*take a different step/);
  f.set(1,'paused','the same');assert.equal(f.r.paused(1,'no_progress'),false);assert.equal(f.r.goesOn(1),false);
  f.time+=1e9;assert.deepEqual(await f.r.tick(),[]);
  assert.equal(f.events.at(-1)[1],'task.recovery_held');
});
test('loops with new actions in between are taken up three times at most',async()=>{
  const f=fixture();f.run(1,{status:'paused'});let times=0;
  for(let n=0;n<6;n++){f.call(1);f.set(1,'paused','loop');f.r.paused(1,'no_progress');f.time+=WAITS[0];times+=(await f.r.tick()).length;}
  assert.equal(times,3);
});
test('a paused worker waits for its coordinator, and goes on with it',async()=>{
  const f=fixture();f.run(1,{status:'running'});f.run(2,{bot:2,source:'Orchestrator',parent:1,status:'paused'});
  f.r.paused(2,'waterfall_exhausted');f.time+=WAITS[0];assert.deepEqual(await f.r.tick(),[]);
  f.set(1,'paused');f.r.paused(1,'waterfall_exhausted');f.time+=WAITS[0];assert.deepEqual(await f.r.tick(),[1,2]);
});
test('other pauses are not touched, and the word of the owner counts',async()=>{
  const f=fixture();f.run(1,{status:'paused'});
  for(const code of ['child_context_hold','provider_disabled',undefined])assert.equal(f.r.paused(1,code),false);
  assert.equal(f.r.goesOn(1),false);
  // Stopped by the owner while Nimbus was asking whether a model is there.
  const g=fixture({sourceReady:async()=>{g.set(1,'stopped');return true;}});g.run(1,{status:'paused'});g.r.paused(1,'waterfall_exhausted');g.time+=WAITS[0];assert.deepEqual(await g.r.tick(),[]);
  // All work paused by the owner; a policy of its own.
  const h=fixture({held:()=>true});h.run(1,{status:'paused'});h.r.paused(1,'waterfall_exhausted');h.run(2);h.time+=WAITS[0];assert.deepEqual(await h.r.tick(),[]);assert.deepEqual(h.r.continueAfterRestart([2]),[]);
  const a=fixture({armed:()=>true});a.run(1);assert.deepEqual(a.r.continueAfterRestart([1]),[]);
});
test('two passes never overlap',async()=>{
  let open;const f=fixture({sourceReady:()=>new Promise(r=>{open=()=>r(true);})});f.run(1,{status:'paused'});f.r.paused(1,'waterfall_exhausted');f.time+=WAITS[0];
  const first=f.r.tick(),second=f.r.tick();assert.equal(first,second);open();await first;assert.deepEqual(f.ids(),[1]);
});
test('a message to Lumos goes on too: after a restart when it is fresh, and when a model is there again; a loop is told',async()=>{
  const f=fixture({messages:run=>run.bot_id===45&&run.source==='lumos'}),sign=(id,ago)=>f.db.prepare('INSERT INTO task_events VALUES(?,?,?)').run(id,'model.started',f.time/1000-ago);
  f.run(1,{bot:45,thread:'room:27'});sign(1,300);f.run(2,{bot:45,thread:'room:27'});sign(2,9*3600);f.db.prepare("INSERT INTO task_events VALUES(2,'task.interrupted',?)").run(f.time/1000);
  f.run(3,{bot:45,source:'schedule',thread:'room:27'});sign(3,300);
  assert.deepEqual(f.r.continueAfterRestart([1,2,3]),[1],'nine hours old: he is told instead');
  f.set(1,'paused');assert.equal(f.r.paused(1,'waterfall_exhausted'),true);assert.equal(f.r.goesOn(1),true);f.time+=WAITS[1];assert.deepEqual(await f.r.tick(),[1]);
  f.set(1,'paused');assert.equal(f.r.paused(1,'no_progress'),false);
});
test('a task cut off by an orderly stop counts as going on until the start has looked at it, except while all work is paused',()=>{
  const f=fixture();f.run(1,{state:{resumeAtBoot:true}});f.run(2);assert.equal(f.r.goesOn(1),true);assert.equal(f.r.goesOn(2),false);
  const h=fixture({held:()=>true});h.run(1,{state:{resumeAtBoot:true}});assert.equal(h.r.goesOn(1),false);assert.equal(h.r.held(),true);
});
test('nothing is taken up without a saved state that can be read, nor while another part of Nimbus holds the task',async()=>{
  const f=fixture({withheld:id=>id===1});f.run(1);f.run(2);f.run(3);f.run(4);
  f.db.exec("UPDATE runs SET checkpoint='not json' WHERE id=2;UPDATE runs SET checkpoint=NULL WHERE id=3;UPDATE runs SET checkpoint='{}' WHERE id=4");
  assert.deepEqual(f.r.continueAfterRestart([1,2,3,4]),[]);assert.deepEqual(f.events.map(e=>e[1]),Array(4).fill('task.recovery_held'));
  assert.deepEqual(f.events.map(e=>/handoff/.test(e[2].reason)),[true,false,false,false]);
});
test('a paused task with an unknown action is not taken up when a model is there again, and the wait for it ends',async()=>{
  const f=fixture();f.run(1,{status:'paused'});f.r.paused(1,'waterfall_exhausted');f.call(1,'uncertain');f.time+=WAITS[0];
  assert.deepEqual(await f.r.tick(),[]);assert.equal(f.r.goesOn(1),false);assert.match(f.events.at(-1)[2].reason,/unknown result/);
  // A question about the sources that fails is no yes.
  const g=fixture({sourceReady:async()=>{throw new Error('no answer');}});g.run(1,{status:'paused'});assert.equal(g.r.paused(1,'waterfall_exhausted'),true);g.time+=WAITS[0];assert.deepEqual(await g.r.tick(),[]);assert.equal(g.r.goesOn(1),true);
  const h=fixture();h.run(1,{status:'paused',state:{noProgress:true}});assert.equal(h.r.paused(1,'no_progress'),true);
});
test('the passes that keep the memory go on after a restart, however old; other scheduled checks come again by themselves',()=>{
  const f=fixture({background:run=>run.source==='schedule'&&run.bot_id===46});f.db.exec("INSERT INTO bots VALUES(46,'')");
  f.run(1,{bot:46,source:'schedule'});f.run(2,{bot:45,source:'schedule'});assert.deepEqual(f.r.continueAfterRestart([1,2]),[1]);
});
