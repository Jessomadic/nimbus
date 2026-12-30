import test from 'node:test';
import assert from 'node:assert/strict';
import {Slots} from '../runtime/slots.js';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const order=[];
const step=(slots,key,tag,ms=5)=>slots.use(null,async()=>{order.push(tag);await sleep(ms);},key);

// A prompt cache holds one conversation. With one slot, alternating two agents' steps
// makes every step re-read its whole prompt; an agent keeps the slot between its own
// steps for a short grace period instead.
test('an agent that comes back within the grace period goes ahead of another waiting agent',async()=>{
  order.length=0;const slots=new Slots(1,{sticky:{graceMs:300,maxStreak:50}});
  const a1=step(slots,'A','A1',20);await sleep(5);
  const b1=step(slots,'B','B1');           // B queues while A holds the slot
  await a1;await sleep(40);                // A's tool call takes a moment
  const a2=step(slots,'A','A2');           // A returns inside the grace period
  await Promise.all([b1,a2]);
  assert.deepEqual(order,['A1','A2','B1']);
});
test('the waiting agent gets the slot once the grace period passes without the holder returning',async()=>{
  order.length=0;const slots=new Slots(1,{sticky:{graceMs:80,maxStreak:50}});
  await step(slots,'A','A1');
  const b=step(slots,'B','B1');
  const started=Date.now();await b;
  assert.deepEqual(order,['A1','B1']);assert.ok(Date.now()-started>=60,'B waited for the grace period');
});
test('finishing a session hands the slot on immediately',async()=>{
  order.length=0;const slots=new Slots(1,{sticky:{graceMs:5000,maxStreak:50}});
  await step(slots,'A','A1');
  const b=step(slots,'B','B1');await sleep(20);assert.deepEqual(order,['A1'],'B is held back for A');
  slots.finish('A');await b;assert.deepEqual(order,['A1','B1']);
});
test('one agent cannot hold the slot forever while another keeps asking',async()=>{
  order.length=0;const slots=new Slots(1,{sticky:{graceMs:300,maxStreak:3}});
  const agent=async key=>{for(let i=1;i<=9;i++){await step(slots,key,key+i);await sleep(2);}};
  await Promise.all([agent('A'),agent('B')]);
  const turns=[];for(const tag of order){const key=tag[0];if(turns.at(-1)?.key!==key)turns.push({key,n:0});turns.at(-1).n++;}
  assert.equal(order.length,18);
  assert.ok(turns.slice(0,-1).every(t=>t.n<=3),'no agent kept the slot beyond maxStreak while the other waited: '+order.join(','));
  assert.ok(turns.length>=4,'both agents got turns: '+order.join(','));
});
test('callers without a session key and a plain Slots keep the original first-in-first-out behavior',async()=>{
  order.length=0;const sticky=new Slots(1,{sticky:{graceMs:300,maxStreak:50}});
  const first=step(sticky,null,'N1',10);await sleep(2);const second=step(sticky,null,'N2');await Promise.all([first,second]);
  assert.deepEqual(order,['N1','N2']);
  order.length=0;const plain=new Slots(1);
  const x=step(plain,'A','A1',10);await sleep(2);const y=step(plain,'B','B1');await x;const z=step(plain,'A','A2');await Promise.all([y,z]);
  assert.deepEqual(order,['A1','B1','A2']);
});
test('a stopped task leaves the queue and a held reservation does not block a cancelled waiter',async()=>{
  const slots=new Slots(1,{sticky:{graceMs:300,maxStreak:50}});const controller=new AbortController();
  await slots.use(null,async()=>{},'A');
  const waiting=slots.use(controller.signal,async()=>{},'B');controller.abort(new Error('stopped'));
  await assert.rejects(waiting,/stopped/);assert.equal(slots.snapshot().queued,0);
});
