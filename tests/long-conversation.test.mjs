import test from 'node:test';
import assert from 'node:assert/strict';
import {fitInferenceMessages,dropFinishedTurns} from '../runtime/inference-context.js';
const user=(n,size=300)=>({role:'user',content:'request '+n+' '+'x'.repeat(size)}),reply=(n,size=900)=>({role:'assistant',content:'answer '+n+' '+'y'.repeat(size)});
const call=(n,result={ok:true},size=0)=>[{role:'assistant',content:'',tool_calls:[{id:'c'+n,type:'function',function:{name:'look',arguments:'{}'}}]},{role:'tool',tool_call_id:'c'+n,content:JSON.stringify({...result,data:'z'.repeat(size)})}];
const system={role:'system',content:'rules '+'s'.repeat(4000)},has=(view,text)=>JSON.stringify(view).includes(text);
test('a conversation that outgrew the window still gets an answer; the current request and its work stay whole',()=>{
  const old=[system];for(let i=1;i<=60;i++)old.push(user(i),...call(i,{ok:true},400),reply(i));
  const earlier=old.length,all=[...old,user('NOW'),...call('now',{fresh:'evidence'})],before=JSON.stringify(all);
  assert.throws(()=>fitInferenceMessages(all,{maxChars:20000}),{code:'inference_context_capacity'});
  const view=fitInferenceMessages(all,{maxChars:20000,earlier});
  assert.ok(JSON.stringify(view).length<=20000);assert.equal(view[0],view.find(m=>m.role==='system'));assert.ok(has(view,'request NOW')&&has(view,'evidence'));
  assert.ok(has(view,'answer 60')&&has(view,'answer 59'),'the newest finished turns stay');assert.ok(!has(view,'request 1 '));assert.equal(view.filter(m=>String(m.content).startsWith('Nimbus host note: older')).length,1);
  assert.equal(JSON.stringify(all),before,'the retained history is not touched');
});
test('an unanswered request and one with an uncertain action never leave the view',()=>{
  const old=[system,user('UNANSWERED'),user('RISKY'),...call('r',{uncertain:true}),reply('r')];for(let i=1;i<=40;i++)old.push(user(i),reply(i));
  const view=fitInferenceMessages([...old,user('NOW')],{maxChars:16000,earlier:old.length});
  for(const text of ['request UNANSWERED','request RISKY','request NOW'])assert.ok(has(view,text),text);
});
test('nothing changes while it fits, or for tasks that are not a conversation',()=>{
  const all=[system,user(1),reply(1),user(2)];
  assert.deepEqual(fitInferenceMessages(all,{maxChars:50000,earlier:3}),all);assert.equal(dropFinishedTurns(all,{earlier:0,maxChars:300}),all);
  const long=[system];for(let i=1;i<=60;i++)long.push(user(i),reply(i));assert.throws(()=>fitInferenceMessages(long,{maxChars:20000}),{code:'inference_context_capacity'});
});
test('the start of the prompt stays the same over several turns, so its cache is reused',()=>{
  const all=[system];let last,changes=0;for(let i=1;i<=80;i++){all.push(user(i));const view=JSON.stringify(fitInferenceMessages(all,{maxChars:30000,cut:0.6,earlier:all.length-1})).slice(0,7000);if(last&&view!==last)changes++;last=view;all.push(reply(i));}
  assert.ok(changes<=12,changes+' changes in 80 turns');
});
