import test from 'node:test';
import assert from 'node:assert/strict';
import {createConfigUpdater} from '../runtime/local-service-config.js';
test('ordinary configuration validation errors are not marked as startup unavailable',async()=>{
  const invalid=new Error('invalid context config');let starts=0,saves=0;
  const update=createConfigUpdater({read:()=>({local:{enabled:false}}),save:()=>{saves++;throw invalid;},start:async()=>{starts++;}});
  await assert.rejects(update({context:{maxHistoryChars:10}}),error=>error===invalid&&error.statusCode===undefined);
  assert.equal(starts,0);assert.equal(saves,1);
});
test('config updates serialize and a failed enable is disabled with a 503',async()=>{
  let c={local:{enabled:false}};
  let active=0,max=0;
  const update=createConfigUpdater({read:()=>structuredClone(c),save:p=>{c.local={...c.local,...p.local};return structuredClone(c);},
    start:async next=>{active++;max=Math.max(active,max);await new Promise(r=>setTimeout(r,5));active--;if(next.local.enabled)throw Error('bind failed');}});
  const results=await Promise.allSettled([update({local:{enabled:true}}),update({local:{enabled:false}})]);
  assert.equal(results[0].status,'rejected');assert.equal(results[0].reason.statusCode,503);assert.match(results[0].reason.message,/bind failed/);assert.equal(results[1].value.local.enabled,false);
  assert.equal(max,1);assert.equal(c.local.enabled,false);
});
