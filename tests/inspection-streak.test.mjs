import test from 'node:test';
import assert from 'node:assert/strict';
import {observeAssignment,observeInspection,historyShortened} from '../runtime/inspection-streak.js';

test('mixed inspection loops fail despite changing scripts, plan updates and process IDs',()=>{
  let state={};
  const commands=['Get-Content server.js','node -e "console.log(fs.readFileSync(path))"','git -C project diff','Get-FileHash runtime.js'];
  const inspect=i=>observeAssignment(state,'exec_command',{command:commands[i%4]+' # '+i},{pid:i,exitCode:0});
  for(let i=0;i<59;i++){
    if(i%6===0)observeAssignment(state,'exec_command',{command:'unknown probe '+i},{exitCode:1});
    observeAssignment(state,'update_plan',{},{});
    observeAssignment(state,'write_stdin',{},{status:'running'});
    const result=inspect(i);
    if(i===19)assert.match(result.notice,/fail_task/);
    state=JSON.parse(JSON.stringify(state));
  }
  assert.throws(()=>inspect(59),e=>e.code==='assignment_stalled' && e.pause);
});
test('reading again what Nimbus left out is not held against a worker, but an endless reader is still stopped',()=>{
  const state={},read=(i,limit=24)=>observeAssignment(state,'read_file',{path:'F:/w/f'+i+'.py'},{content:'x'},limit);
  assert.equal(historyShortened(state),false,'nothing was read yet');
  for(let i=0;i<16;i++)read(i);
  assert.equal(historyShortened(state),true);
  for(let i=0;i<23;i++)read(i);
  assert.equal(historyShortened(state),false,'only once until the next change');
  assert.throws(()=>read(99),error=>error.code==='assignment_stalled');
  // A change that worked opens a new window, also for this.
  const next={};for(let i=0;i<10;i++)observeAssignment(next,'read_file',{path:'F:/w/f'+i},{content:'x'},24);historyShortened(next);
  observeAssignment(next,'write_file',{path:'F:/w/a.py'},{path:'F:/w/a.py',bytes:3},24);for(let i=0;i<10;i++)observeAssignment(next,'read_file',{path:'F:/w/f'+i},{content:'x'},24);
  assert.equal(historyShortened(next),true);
});

test('completed writes and checks allow productive work across multiple inspection windows',()=>{
  const state={};
  for(const [name,args,result] of [['exec_command',{command:'node -e "fs.writeFileSync(file,data)"'},{exitCode:0}],['write_file',{},{saved:true}],['run_checks',{},{pass:true}]]){
    for(let i=0;i<55;i++)observeAssignment(state,'list_files',{path:'src/'+i},{});
    observeAssignment(state,name,args,result);
    assert.equal(state.assignmentInspections,undefined);
  }
});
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

// Paging past the end of a file returns the same empty result with ever-changing
// arguments (task 2936 did this 668 times): no new information, yet no exact repeat.
import {observeSameResult,readOnlyShell,resultHint} from '../runtime/inspection-streak.js';
const empty={exitCode:0,output:'',stderr:'',cwd:'F:\\x'};
test('calls that keep returning the identical result get a notice at 5 and pause at 12',()=>{
  const state={};let note='';
  for(let i=1;i<=4;i++)note=observeSameResult(state,'shell',{command:'Get-Content a | Select-Object -Skip '+(i*2)},empty).notice;
  assert.equal(note,'');
  assert.match(observeSameResult(state,'shell',{command:'x5'},empty).notice,/last 5 calls returned exactly the same result/);
  assert.throws(()=>{for(let i=6;i<=20;i++)observeSameResult(state,'shell',{command:'x'+i},empty);},e=>e.pause===true&&e.code==='no_progress'&&/12 calls in a row/.test(e.message));
  assert.equal(state.noProgress,true);
});
test('a different result, volatile ids, polling tools and errors are handled sensibly',()=>{
  const state={};
  for(let i=0;i<30;i++)observeSameResult(state,'shell',{command:'c'+i},{exitCode:0,output:'line '+i});
  assert.equal(state.noProgress,undefined);
  const s2={};let threw=false;
  try{for(let i=0;i<12;i++)observeSameResult(s2,'exec_command',{command:'node --test x'},{id:'session-'+i,pid:100+i,status:'done',exitCode:1,output:'not ok 1'});}catch{threw=true;}
  assert.equal(threw,true,'a new session id each run does not hide an identical outcome');
  const s3={};for(let i=0;i<30;i++){observeSameResult(s3,'worker_result',{runId:5},{status:'running'});observeSameResult(s3,'write_stdin',{sessionId:'s'},{status:'running',output:''});}
  assert.equal(s3.noProgress,undefined,'waiting on a child task or a running process is not a loop');
});
test('read-only shell commands are recognized; anything that writes or runs code is not',()=>{
  for(const c of ['Get-Content a.txt | Select-Object -Skip 10 -First 5','Select-String -Path x.js -Pattern foo','rg -n foo src','git status --short','git log -3','cat a | head -5','Get-ChildItem -Recurse','Test-Path x','type a.txt'])assert.equal(readOnlyShell(c),true,c);
  for(const c of ['Get-Content a > b','Set-Content a b','node test.mjs','npm test','git commit -m x','Remove-Item x','Get-Content a | Out-File b','python x.py','git checkout main','Get-Content a; node b.js'])assert.equal(readOnlyShell(c),false,c);
});
test('read-only shell commands count toward the read-only streak',()=>{
  const state={};for(let i=0;i<14;i++)observeInspection(state,'shell',{command:'Get-Content f | Select-Object -Skip '+i});
  assert.match(observeInspection(state,'shell',{command:'rg foo'}).notice,/15 read-only inspection calls/);
  observeInspection(state,'shell',{command:'npm test'});assert.equal(state.inspectionStreak,0);
});
test('a shell command that printed nothing says so, so the model can tell it is past the end',()=>{
  assert.match(resultHint('shell',empty).note,/printed nothing/);
  assert.equal(resultHint('shell',{exitCode:0,output:'x',stderr:''}),null);
  assert.equal(resultHint('shell',{exitCode:1,output:'',stderr:''}),null);
  assert.equal(resultHint('read_file',empty),null);
});

// Task 2761 patched and reran a failing test 20 times, filtering the output down to one
// assertion line, so the outcome never changed and it never saw which test failed.
import {observeSameOutcome} from '../runtime/inspection-streak.js';
const failed=(id,output='  AssertionError [ERR_ASSERTION]: The expression evaluated to a falsy value:\n')=>({id,pid:1,status:'failed',exitCode:1,output});
test('the same failure after changes gets a notice every 4 failed runs, never a pause',()=>{
  const state={};let notes=[];
  for(let i=0;i<12;i++){observeSameOutcome(state,'apply_patch',{edits:[i]},{files:[{sha256:'h'+i}]});observeSameOutcome(state,'exec_command',{command:'Get-Content x'},{id:'r'+i,status:'done',exitCode:0,output:'line'});notes.push(observeSameOutcome(state,'write_stdin',{sessionId:'s'+i},failed('s'+i)).notice);}
  assert.deepEqual(notes.map(n=>!!n),[false,false,false,true,false,false,false,true,false,false,false,true]);
  assert.match(notes[3],/last 4 failed commands ended with exactly the same output/);assert.match(notes[3],/do not filter/);
  assert.equal(state.noProgress,undefined);
});
test('a different failure, or a passing check, restarts the count',()=>{
  const state={};
  for(let i=0;i<3;i++)observeSameOutcome(state,'exec_command',{},failed('a'+i));
  observeSameOutcome(state,'exec_command',{},failed('b','not ok 3 - something else'));
  for(let i=0;i<3;i++)assert.equal(observeSameOutcome(state,'exec_command',{},failed('c'+i)).notice,'');
  observeSameOutcome(state,'run_checks',{},{pass:true,exitCode:0,command:{executable:'node'}});
  for(let i=0;i<3;i++)assert.equal(observeSameOutcome(state,'exec_command',{},failed('d'+i)).notice,'');
});

// Busy but not converging: every call different, yet the tests never get better. Task 2761
// went 7/2 -> 9/1 -> 10/0 over an hour, which is progress and must not be stopped.
import {observeTestProgress} from '../runtime/inspection-streak.js';
const run=(pass,fail)=>({status:'done',exitCode:fail?1:0,output:`noise\nℹ tests ${pass+fail}\nℹ pass ${pass}\nℹ fail ${fail}\n`});
test('test runs that never beat the best result get a notice at 6 and pause at 15',()=>{
  const state={};observeTestProgress(state,'exec_command',{},run(9,1));
  let note='';for(let i=1;i<=5;i++)note=observeTestProgress(state,'exec_command',{},run(9,1)).notice;
  assert.equal(note,'');
  assert.match(observeTestProgress(state,'exec_command',{},run(8,2)).notice,/6 test runs in a row have not improved on your best result \(9 passed, 1 failed\)/);
  assert.throws(()=>{for(let i=0;i<20;i++)observeTestProgress(state,'exec_command',{},run(9,1));},e=>e.pause===true&&e.code==='no_progress'&&/15 test runs/.test(e.message));
});
test('the real 2761 history keeps going: fewer failures or more passes count as progress',()=>{
  const state={};const history=[[7,2],[8,2],[8,2],[9,1],[9,1],[9,1],[9,1],[9,1],[9,1],[9,1],[9,1],[10,0]];
  for(const [p,f] of history)observeTestProgress(state,'exec_command',{},run(p,f));
  assert.equal(state.noProgress,undefined);
  assert.equal(state.testProgress?.since??0,0,'all passing resets the count');
});
test('outputs without a test summary, and nested summaries, use only the last summary',()=>{
  const state={};
  for(let i=0;i<30;i++)observeTestProgress(state,'exec_command',{},{status:'done',exitCode:0,output:'no summary here'});
  assert.equal(state.noProgress,undefined);
  const nested={status:'done',exitCode:1,output:'# pass 0\n# fail 0\n...\nℹ pass 9\nℹ fail 1\n'};
  observeTestProgress(state,'exec_command',{},nested);assert.deepEqual(state.testProgress.best,{pass:9,fail:1});
});

test('paging through one file version is one inspection; reading pages again still stalls',()=>{
  let state={};
  const page=(file,offset,extra={})=>observeAssignment(state,'read_file',{path:file,offset},{path:file,sha256:'a'.repeat(64),offset,content:'x'.repeat(4000),hasMore:true,...extra},24);
  for(const file of ['lumos.js','ingress.mjs','store.mjs'])for(let i=0;i<30;i++){page(file,i*4000);state=JSON.parse(JSON.stringify(state));}
  assert.equal(state.assignmentInspections,'111');
  assert.throws(()=>{for(let i=0;i<24;i++)page('lumos.js',i*4000);},e=>e.code==='assignment_stalled');
  state={};
  assert.throws(()=>{for(let i=0;i<40;i++)page('lumos.js',i,{content:'x'});},e=>e.code==='assignment_stalled','tiny pages are not free');
  state={};page('lumos.js',0);observeAssignment(state,'write_file',{},{saved:true},24);
  assert.equal(state.assignmentPages,undefined);
});
