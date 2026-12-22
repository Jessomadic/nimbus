import test from 'node:test';
import assert from 'node:assert/strict';
import {fileQuestion,reviewFile,withFileReview,poolQueues} from '../runtime/local-pool.js';
import {observeAssignment} from '../runtime/inspection-streak.js';
import {inspectBlocker,offersRecovery,blockerGuidance} from '../runtime/coordinator-continuation.js';
import {defaults,validateConfig} from '../runtime/config.js';
import {DatabaseSync} from 'node:sqlite';

const c=structuredClone(defaults);
c.local.fast={enabled:true,model:'code',port:18890};
const result={path:'C:/src/module.js',content:'const x=1;\nreturn x;',sha256:'a'.repeat(64)};
const getConfig=()=>c,question='Check syntax';
test('fast review uses only completed authorized file content and its own loopback endpoint',async()=>{
  const tools=[{function:{name:'read_file',parameters:{properties:{path:{type:'string'}}}}}];
  assert.ok(withFileReview(tools,c)[0].function.parameters.properties.review);
  assert.equal(tools[0].function.parameters.properties.review,undefined);
  assert.ok(fileQuestion({},result,'Check the syntax',false));
  assert.ok(fileQuestion({},result,'Explain this file',true));
  assert.equal(fileQuestion({review:question},result,'',false),question);
  for(const extra of [{nextOffset:1},{error:'denied'},{truncated:true},{content:'x'.repeat(20001)}])
    assert.equal(fileQuestion({review:question},{...result,...extra},'',false),undefined);
  let called;
  const response=await reviewFile({c,getConfig,question,result,request:async({local},route,{body})=>{
    called={local,body,route};
    return {ok:true,json:async()=>({choices:[{finish_reason:'stop',message:{content:'Advice'}}]})};
  }});
  assert.equal(response.text,'Advice');assert.equal(called.local.baseUrl,'http://127.0.0.1:18890/v1');
  assert.match(called.local.tokenDpapiFile,/pool-fast\.token$/);
  assert.equal(called.route,'/v1/chat/completions');assert.equal(called.body.tools,undefined);
  assert.deepEqual(JSON.parse(called.body.messages[1].content).source[1],[2,'return x;']);
  assert.equal(result.advisory,undefined);
});
test('off, cancellation and unavailable coder preserve the read without rerunning tools',async()=>{
  let calls=0;
  const request=async()=>{calls++;throw Error('offline')};
  assert.equal(await reviewFile({c,getConfig:()=>({local:{enabled:false}}),question,result,request}),undefined);
  assert.equal(await reviewFile({c,getConfig,question,result:{...result,content:'a\n'.repeat(7000)},request}),undefined);
  assert.equal(calls,0);
  assert.equal(await reviewFile({c,getConfig,question,result,request}),undefined);
  assert.equal(calls,1);
  await assert.rejects(reviewFile({c,getConfig,question,result,request,signal:AbortSignal.abort()}),/abort/i);
  assert.equal(calls,1);assert.equal(poolQueues().fast.active,0);
  assert.throws(()=>validateConfig({...c,local:{...c.local,fast:{...c.local.fast,port:8888}}}),/fast model/);
});
test('changing read commands and plan updates cannot avoid the configured inspection stop',()=>{
  const state={};
  for(let i=1;i<=23;i++){
    const r=observeAssignment(state,'exec_command',{command:'node -e "fs.readFileSync(path'+i+')" '},{status:'running'},24);
    if(i===8||i===18)assert.match(r.notice,/24 inspections/);
    observeAssignment(state,'update_plan',{},{},24);
  }
  assert.throws(()=>observeAssignment(state,'read_file',{path:'other'},{},24),e=>e.code==='assignment_stalled');
});
test('blocker review honors prior attempts, uncertain actions and denial holds',()=>{
  const db=new DatabaseSync(':memory:');
  try{
    db.exec("CREATE TABLE runs(id,parent_run,status,delegation_scope,last_error,checkpoint);CREATE TABLE task_questions(run_id,status);CREATE TABLE approvals(run_id,status);CREATE TABLE tool_calls(run_id,state);CREATE TABLE ob_outbox(run_id,state);INSERT INTO runs VALUES(1,NULL,'running','legacy',NULL,NULL),(2,1,'error','execution','stalled','{\"assignmentFailure\":{\"code\":\"assignment_stalled\"}}')");
    const check=(state={},deny=false)=>inspectBlocker(s=>db.prepare(s),1,state,{hasDenial:()=>deny});
    assert.equal(check().id,2);assert.equal(check({blockerReviews:[2]}),undefined);
    assert.equal(check({},true),undefined);assert.equal(check({explicitStop:true}),undefined);
    // Keeps going while the blocker changes, stops when the same one comes back, and has an end.
    const last=reason=>({code:'assignment_stalled',reason});
    assert.equal(check({blockerReviews:[8,9],lastBlocker:last('another cause')}).id,2);
    assert.equal(check({blockerReviews:[8,9],lastBlocker:last('stalled')}),undefined);
    assert.equal(check({blockerReviews:[4,5,6,7,8,9],lastBlocker:last('another cause')}),undefined);
    db.exec("INSERT INTO tool_calls VALUES(2,'uncertain')");
    assert.equal(check(),undefined);
  }finally{db.close()}
});

test('an offer to retry is recognized after a failure, and the review questions its own assignment',()=>{
  assert.ok(offersRecovery("If you want, I'll dispatch that corrected adapter build now, or if you'd rather I stop here and leave it blocked, say so."));
  assert.ok(offersRecovery('If you’d like I can retry with the narrower scope.'));
  for(const text of ['The build finished and all tests pass.','If you want the old layout, change the theme setting.','It is blocked: the API key is missing.'])assert.equal(offersRecovery(text),false,text);
  assert.match(blockerGuidance,/assignment itself caused it/);assert.match(blockerGuidance,/keep every limit the owner or the host set/);
});
