import test from 'node:test';
import assert from 'node:assert/strict';
import {observeInspection} from '../runtime/inspection-streak.js';

// A model that keeps reading without concluding (the leader read a worker's history in
// pieces for an hour) gets told to wrap up, and is paused if it still does not.
const read=(state,n,name='task_history',args={})=>{let note='';for(let i=0;i<n;i++)note=observeInspection(state,name,{callId:'c'+i,...args}).notice||note;return note;};
test('a long run of read-only calls produces a wrap-up notice at 15, then every 15 calls',()=>{
  const state={};
  assert.equal(read(state,14),'');
  assert.match(observeInspection(state,'task_history',{}).notice,/15 read-only inspection calls in a row/);
  assert.equal(read(state,14),'');
  assert.match(observeInspection(state,'read_file',{path:'x'}).notice,/30 read-only inspection calls in a row/);
});
test('any action or question resets the streak, and planning does not count',()=>{
  const state={};read(state,14);
  observeInspection(state,'update_plan',{});assert.equal(state.inspectionStreak,14);
  observeInspection(state,'write_file',{path:'x',content:'y'});assert.equal(state.inspectionStreak??0,0);
  assert.equal(read(state,14),'');
  read(state,14);observeInspection(state,'shared_note',{key:'k',content:'saved'});assert.equal(state.inspectionStreak??0,0,'writing a note is an action');
  observeInspection(state,'shared_note',{key:'k'});assert.equal(state.inspectionStreak,1,'reading a note is inspection');
});
test('waiting for delegated results is not inspection',()=>{
  const state={};for(let i=0;i<40;i++)observeInspection(state,'worker_result',{runId:1});
  assert.equal(state.inspectionStreak??0,0);
});
test('the task pauses with a clear reason after 90 read-only calls in a row',()=>{
  const state={};
  assert.throws(()=>read(state,120),e=>e.pause===true&&e.code==='no_progress'&&/90 read-only inspection calls in a row/.test(e.message));
  assert.equal(state.noProgress,true);
});

// Re-applying a change that is already in place (the same patch, the same file hash) is
// not progress. Task 2761 applied one identical patch 7 times and reran one test 15 times
// in 17 minutes; the test's result changed every run (a new session id) so the exact
// cycle detector never saw a repeat.
import {observeRepeatedChange} from '../runtime/inspection-streak.js';
const patch=(path='a.mjs')=>({edits:[{operation:'update',path,oldText:'x',newText:'y'}]});
const applied={files:[{path:'a.mjs',operation:'updated',sha256:'abc'}]};
test('an identical change with an identical outcome is flagged on the 3rd time and pauses on the 5th',()=>{
  const state={};
  assert.equal(observeRepeatedChange(state,'apply_patch',patch(),applied).notice,'');
  assert.equal(observeRepeatedChange(state,'apply_patch',patch(),applied).notice,'');
  assert.match(observeRepeatedChange(state,'apply_patch',patch(),applied).notice,/identical change 3 times/);
  assert.equal(observeRepeatedChange(state,'apply_patch',patch(),applied).notice,'');
  assert.throws(()=>observeRepeatedChange(state,'apply_patch',patch(),applied),e=>e.pause===true&&e.code==='no_progress'&&/5 times/.test(e.message));
  assert.equal(state.noProgress,true);
});
test('different changes, a different outcome, errors and non-edit tools never count',()=>{
  const state={};
  for(let i=0;i<10;i++)observeRepeatedChange(state,'apply_patch',patch('f'+i+'.mjs'),{files:[{sha256:'h'+i}]});
  for(let i=0;i<10;i++)observeRepeatedChange(state,'write_file',{path:'a',content:'x'},{path:'a',bytes:1,sha256:'v'+i});
  for(let i=0;i<10;i++)observeRepeatedChange(state,'apply_patch',patch(),{error:'no match'});
  for(let i=0;i<10;i++)observeRepeatedChange(state,'exec_command',{command:'node --test'},{id:'s'+i});
  assert.equal(state.noProgress,undefined);
});
test('a change that was repeated long ago, with other edits in between, is forgotten',()=>{
  const state={};
  observeRepeatedChange(state,'apply_patch',patch(),applied);observeRepeatedChange(state,'apply_patch',patch(),applied);
  for(let i=0;i<45;i++)observeRepeatedChange(state,'apply_patch',patch('other'+i),{files:[{sha256:'o'+i}]});
  assert.equal(observeRepeatedChange(state,'apply_patch',patch(),applied).notice,'');
});
