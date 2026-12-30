import test from 'node:test';
import assert from 'node:assert/strict';
import {chatProgress,taskCompletion} from '../public/chat-progress.js';

const trace = (steps, plan) => ({status:'running', steps, plan});
test('a long activity log becomes a small window around the current milestone', () => {
  const steps = Array.from({length:1060}, () => ({tool:'exec_command', label:'Running a command: $env:SECRET', state:'done'}));
  steps.push({tool:'run_checks', state:'running'});
  const plan = {steps:[
    {step:'Gather reports',status:'completed'},
    {step:'Edit F:/temp/app.js',status:'completed'},
    {step:'Run node --test tests/thing.test.mjs',status:'in_progress'},
    {step:'Save the report',status:'pending'},
    {step:'Share a summary',status:'pending'}
  ]};
  const result = chatProgress(trace(steps,plan));
  assert.equal(result.title,'Running checks');
  assert.deepEqual(result.rows,[
    {label:'Make the changes',status:'completed'},
    {label:'Run the tests',status:'in_progress'},
    {label:'Save the results',status:'pending'}
  ]);
  assert.doesNotMatch(JSON.stringify(result), /SECRET|temp|node|thing/);
  assert.equal(steps.length,1061);
});

test('repeated work is counted once and errors never become completed milestones', () => {
  const steps = [{tool:'write_file',state:'error'},{tool:'run_checks',state:'done'},
    ...Array(16).fill({tool:'read_file',state:'done'}),{tool:'team_status',state:'running'}];
  const result = chatProgress(trace(steps));
  assert.deepEqual(result.rows.map(row => row.label),['Ran checks','Reviewed project files']);
  assert.equal(result.title,'Checking team progress');
  const done = chatProgress({status:'done',steps});
  assert.deepEqual(done,{title:'Finished',waiting:false,rows:[]});
});

test('waiting, paused and failed work take precedence over ordinary activity', () => {
  const steps = [{tool:'worker_result',state:'waiting'},{tool:'request_user_input',state:'waiting'},{tool:'update_plan',state:'done'}];
  assert.equal(chatProgress(trace(steps)).title,'Waiting for your answer');
  steps.push({tool:'shell',state:'waiting',waitReason:'approval'});
  assert.equal(chatProgress(trace(steps)).title,'Waiting for your approval');
  assert.equal(chatProgress({status:'paused',steps}).title,'Paused');
  assert.equal(chatProgress({status:'needs_review',steps}).title,'Needs your review');
  assert.equal(chatProgress({status:'error',steps}).title,'Task failed');
  assert.equal(chatProgress(trace([{tool:'unknown',state:'error'}])).title,'Reviewing a problem');
});

test('the entire assignment counts equally regardless of history size, tokens or other workers',()=>{
  const steps=Array.from({length:8},(_,i)=>({step:'Review the files',status:i<5?'completed':i===5?'in_progress':'pending'}));
  const t={...trace(Array(1500).fill({tool:'team_status',state:'done'}),{steps}),tokens:{tps:42},delegations:[{status:'done'}],parent_run:5};
  assert.equal(chatProgress(t).rows.length,1);
  assert.equal(taskCompletion(t).percent,63);
  assert.match(taskCompletion(t).reason,/5 of 8/);
  steps.push({step:'Review again',status:'pending'});
  assert.equal(taskCompletion(t).percent,56);
  t.status='paused';
  assert.equal(taskCompletion(t).percent,56);
  t.status='done';
  assert.equal(taskCompletion(t).percent,100);
});

test('unknown scope has no invented estimate and an open assignment cannot reach 100%',()=>{
  for(const status of ['running','paused','stopped','interrupted','error','needs_review']){
    for(const steps of [undefined,[],[null],[{status:'unknown'}]])assert.equal(taskCompletion({status,plan:{steps}}).percent,null);
    assert.equal(taskCompletion({status,plan:{steps:[{status:'completed'}]}}).percent,99);
  }
  assert.equal(taskCompletion({status:'running',plan:{steps:[{status:'pending'}]}}).percent,0);
  assert.equal(taskCompletion({status:'done'}).percent,100);
});
