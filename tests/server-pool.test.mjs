import test from 'node:test';
import assert from 'node:assert/strict';
import {createPool,poolBusy,catalogWhenReady} from '../runtime/server-pool.js';
import {DatabaseSync} from 'node:sqlite';

const c={local:{external:true,serverIdleMinutes:20}};
test('idle clock resets on a decision and on release, sleeps once, then wakes both for concurrent work',async()=>{
  const log=[];let time=0;
  const pool=createPool({now:()=>time,check:async()=>false,command:async a=>log.push(a)});
  const tick=(minutes,busy=false)=>{time=minutes*60000;return pool.tick(c,()=>busy);};
  await tick(19.9); await tick(20,true); await tick(39.99);
  assert.deepEqual(log,[]);
  await tick(40);await tick(75);
  assert.deepEqual(log,['sleep']);
  const [first,second]=await Promise.all([pool.acquire(c),pool.acquire(c)]);
  first();await tick(110);second();await tick(129.9);
  assert.deepEqual(log,['sleep','wake']);
  await tick(130);assert.deepEqual(log,['sleep','wake','sleep']);
});
test('work arriving while parking waits for the stop before waking, and cancellation releases the lease',async()=>{
  const log=[];let time=0;
  const stop=Promise.withResolvers();
  const pool=createPool({now:()=>time,check:async()=>false,command:async a=>{log.push(a);if(a==='sleep')await stop.promise;}});
  time=1200000;
  const parked=pool.tick(c,()=>false),wake=pool.acquire(c);
  assert.deepEqual(log,['sleep']);
  stop.resolve();await parked; (await wake)();
  await assert.rejects(pool.acquire(c,AbortSignal.abort()),/abort/i);
  time+=1200000;await pool.tick(c,()=>false);
  assert.deepEqual(log,['sleep','wake','sleep']);
});
test('real pending decisions, delegated jobs and active requests prevent parking, historical failures do not',()=>{
  const db=new DatabaseSync(':memory:');
  try{
    db.exec("CREATE TABLE runs(status);CREATE TABLE task_questions(status);CREATE TABLE approvals(status);CREATE TABLE tool_calls(state);CREATE TABLE ob_outbox(state);INSERT INTO runs VALUES('needs_review'),('done'),('error')");
    const busy=(n=0)=>poolBusy({q:s=>db.prepare(s),queues:()=>({workers:{active:0,queued:0},fast:{active:n,queued:0}}),terminals:{active:()=>[]}});
    assert.equal(busy(),false);assert.equal(busy(1),true);
    for(const [table,status] of [['approvals','pending'],['runs','queued'],['runs','waiting_tool'],['runs','waiting_input'],['tool_calls','running'],['ob_outbox','dispatching']]){
      db.prepare('INSERT INTO '+table+' VALUES(?)').run(status);assert.equal(busy(),true);db.exec('DELETE FROM '+table);
    }
  }finally{db.close();}
});

test('an open question to the owner does not keep the models awake, other waiting work does',()=>{
  const db=new DatabaseSync(':memory:');
  try{
    db.exec("CREATE TABLE runs(id INTEGER,status);CREATE TABLE task_questions(status);CREATE TABLE approvals(status);CREATE TABLE tool_calls(run_id INTEGER,name,state);CREATE TABLE ob_outbox(state);INSERT INTO runs VALUES(7,'waiting_input');INSERT INTO task_questions VALUES('pending');INSERT INTO tool_calls VALUES(7,'request_user_input','running')");
    const busy=parked=>poolBusy({q:s=>db.prepare(s),queues:()=>({workers:{active:0,queued:0}}),terminals:{active:()=>[]},parked});
    assert.equal(busy(()=>[7]),false);assert.equal(busy(()=>[]),true,'a waiting task that no question explains still counts');
    db.exec("INSERT INTO runs VALUES(8,'running')");assert.equal(busy(()=>[7]),true);
  }finally{db.close();}
});

test('a healthy but cold Studio must finish loading before dispatch and respects cancellation',async()=>{
  let reads=0;
  const load=async()=>({loadInFlight:++reads===2,models:reads>1?[{loaded:true}]:[]});
  const catalog=await catalogWhenReady(c,load,undefined,async()=>{});
  assert.equal(catalog.models[0].loaded,true);assert.equal(reads,3);
  await assert.rejects(catalogWhenReady(c,load,AbortSignal.abort()),/abort/i);
  assert.equal(reads,3);
});

test('the pool tells the settings window when it sleeps and why a start failed', async () => {
  let up = false, broken = true, time = 0;
  const pool = createPool({now: () => time, check: async () => up, command: async action => { if (action === 'sleep') { up = false; return; } if (broken) throw new Error('could not wake'); up = true; }});
  const c = {local: {external: true, serverIdleMinutes: 1}};
  await assert.rejects(pool.acquire(c), /could not wake/); assert.equal(pool.state().failure, 'could not wake'); assert.equal(pool.state().waking, false);
  broken = false; (await pool.acquire(c))(); assert.deepEqual(pool.state(), {asleep: false, waking: false, failure: null});
  time = 61_000; await pool.tick(c, () => false); assert.equal(pool.state().asleep, true);
  broken = true; await assert.rejects(pool.acquire(c)); up = true; time = 200_000; await pool.tick(c, () => false);
  assert.deepEqual(pool.state(), {asleep: true, waking: false, failure: null}, 'parking the models clears an old failure');
});
