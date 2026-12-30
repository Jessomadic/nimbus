import test from 'node:test';
import assert from 'node:assert/strict';
import {observeLocalStep as step,refuseLocalReplay as skip} from '../runtime/local-progress.js';
import {observeTestProgress} from '../runtime/inspection-streak.js';

test('changing Node inspection scripts prompt a return to the task without blocking new evidence',()=>{
  const state={};
  for(let i=0;i<15;i++)step(state,'exec_command',{command:'node -e "console.log(fs.readFileSync(path).slice('+i+'))"'},{exitCode:0,output:String(i)});
  assert.match(state.localProgress.notice,/15 inspection/);
  assert.equal(state.localProgress.next,undefined);
  step(state,'exec_command',{command:'node -e "fs.writeFileSync(path, fs.readFileSync(other))"'},{exitCode:0});
  assert.equal(state.localProgress.reads,0);
});
test('the native run_checks stdout field supplies the test progress baseline',()=>{
  const state={};
  observeTestProgress(state,'run_checks',{}, {stdout:'# pass 5\n# fail 2\n',pass:false,exitCode:1});
  assert.deepEqual(state.testProgress.best,{pass:5,fail:2});
});

test('timing and receipt changes do not hide a repeated passing test, but changed outputs matter',()=>{
  const args={runner:'node_test',files:['gate.mjs']}, state={};
  const check=(time,sha)=>step(state,'run_checks',args,{exitCode:0,pass:true,durationMs:time,
    stdout:'ok 1\n  duration_ms: '+time+'\n# pass 1\n# fail 0\n# duration_ms '+time,
    freshOutputObservation:{files:[['report',sha]],callId:String(time)}});
  assert.equal(check(11,'a'),undefined);
  assert.equal(check(12,'b'),undefined);
  assert.match(check(13,'b'),/check passed/);
  assert.equal(skip(state,'run_checks',{...args,files:['other.mjs']}),false);
  assert.equal(skip(state,'run_checks',args),true);
  assert.throws(()=>skip(structuredClone(state),'run_checks',args),e=>e.pause&&e.code==='no_progress');
});

test('a cycle can span multiple tools, command process IDs and argument key ordering',()=>{
  const state={};
  for(let i=0;i<2;i++){
    step(state,'read_file',{path:'file',offset:0},{content:'a',sha256:'unchanged'});
    step(state,'exec_command',{command:'Get-Content file'},{id:i,pid:i,sessionId:String(i),output:'a',exitCode:0});
  }
  assert.equal(state.localProgress.period,2);
  assert.equal(skip(state,'read_file',{offset:1,path:'file'}),false);
  assert.equal(skip(state,'read_file',{offset:0,path:'file'}),true);
});

test('empty reads past EOF converge even if offsets keep moving',()=>{
  const state={};
  const page=i=>step(state,'shell',{command:'Get-Content file | Select-Object -Skip '+i+' -First 3'},{exitCode:0,output:'',stderr:''});
  page(100);assert.match(page(103),/empty output/);page(106);page(109);
  assert.throws(()=>page(112),e=>e.code==='no_progress'&&e.pause);
});

test('new pages, changed files, live processes and waiting on children do not imply a loop',()=>{
  const state={};
  for(let i=0;i<100;i++)assert.equal(step(state,'read_file',{path:'x',offset:i},{content:'x',offset:i}),undefined);
  for(let i=0;i<12;i++)assert.equal(step(state,'read_file',{path:'x'},{content:String(i)}),undefined);
  for(const name of ['worker_result','write_stdin','exec_command']){
    for(let i=0;i<15;i++)assert.equal(step(state,name,{}, {status:'running'}),undefined);
  }
  assert.equal(state.noProgress,undefined);
});
test('assignments of one answer that are refused for one reason are one step; the same refusal in answer after answer is a loop',()=>{
  const refused={status:'setup_hold',hold:true,knownNonexecution:true,code:'folder_in_work',error:'Task #5 is still running'};
  const state={};let notice;
  for(let n=0;n<10;n++)notice=step(state,'ask_worker',{to:'30',task:'review part '+n},refused,7);
  assert.equal(notice,undefined);assert.equal(state.noProgress,undefined);assert.equal(state.localProgress.history.length,1);
  assert.throws(()=>{for(let n=0;n<10;n++)step(state,'ask_worker',{to:'30',task:'reworded '+n},refused,8+n);},e=>/kept repeating ask_worker/.test(e.message)&&e.pause===true&&e.code==='no_progress');assert.equal(state.noProgress,true);
  // Word for word the same call in one answer is still caught.
  const same={};let caught=false;for(let n=0;n<4;n++)caught||=!!step(same,'ask_worker',{to:'30',task:'the same'},refused,7);assert.equal(caught,true);
});
