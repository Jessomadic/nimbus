import test from 'node:test';
import assert from 'node:assert/strict';
import {chatProgress} from '../public/chat-progress.js';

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
