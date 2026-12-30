import test from 'node:test';
import assert from 'node:assert/strict';
import {BotQueue} from '../runtime/bot-queue.js';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));

// A direct message from the owner must not wait behind every task another agent
// delegated to the same worker earlier.
test("a user's task goes ahead of queued delegated tasks for the same worker, but never interrupts the running one",async()=>{
  const ran=[];const queue=new BotQueue(async item=>{ran.push(item.id);await sleep(15);});
  queue.add(2,{id:'delegated-running',priority:0});await sleep(2);
  queue.add(2,{id:'delegated-2',priority:0});queue.add(2,{id:'delegated-3',priority:0});queue.add(2,{id:'user-question',priority:1});
  await queue.settled();
  assert.deepEqual(ran,['delegated-running','user-question','delegated-2','delegated-3']);
});
test('tasks of the same priority keep their order, and different workers run independently',async()=>{
  const ran=[];const queue=new BotQueue(async item=>{ran.push(item.id);await sleep(10);});
  for(const id of ['a1','a2','a3'])queue.add(1,{id,priority:0});queue.add(2,{id:'b1',priority:0});
  await queue.settled();
  assert.deepEqual(ran.filter(id=>id[0]==='a'),['a1','a2','a3']);assert.ok(ran.indexOf('b1')<ran.indexOf('a3'));
});
test('a failing task does not stop the queue and settled waits for everything',async()=>{
  const ran=[];const queue=new BotQueue(async item=>{ran.push(item.id);if(item.id==='bad')throw new Error('boom');});
  queue.add(1,{id:'bad',priority:0});queue.add(1,{id:'good',priority:0});
  await queue.settled();assert.deepEqual(ran,['bad','good']);
});
test("tasks added in the same instant are ordered by priority, as when a restart re-queues everything",async()=>{
  const ran=[];const queue=new BotQueue(async item=>{ran.push(item.id);await sleep(5);});
  queue.add(2,{id:'delegated-1',priority:0});queue.add(2,{id:'delegated-2',priority:0});queue.add(2,{id:'user-question',priority:1});
  await queue.settled();
  assert.deepEqual(ran,['user-question','delegated-1','delegated-2']);
});
