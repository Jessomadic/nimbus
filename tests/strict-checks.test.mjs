// Nimbus checks its own work strictly (runtime/strict-checks.js): the check runs before the work, and a
// coordinator does not report changed code before somebody else has checked it. Scripted answers, real host.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {registerHooks} from 'node:module';

const own=fs.mkdtempSync(path.join(os.tmpdir(),'nimbus-strict-'));process.env.NIMBUS_DATA=own+'/data';process.env.NIMBUS_CONFIG=own+'/config.json';
const settings={claude:{enabled:false},cloud:{enabled:false},local:{enabled:true,autoStart:false,model:'fixture'},browser:{enabled:false},workers:{maxConcurrent:1,permissionMode:'all'},connectors:[]};
fs.writeFileSync(process.env.NIMBUS_CONFIG,JSON.stringify(settings));
const urlFor=rel=>new URL('../'+rel,import.meta.url).href,mocked=new Map(['runtime/local.js','runtime/router.js','runtime/codex.js'].map(r=>[urlFor(r),r]));
registerHooks({load(url,ctx,next){
 const rel=mocked.get(url);if(!rel)return next(url,ctx);let source=fs.readFileSync(fileURLToPath(url),'utf8');
 const swap=(name,body)=>{source=source.replace(`export async function ${name}(`,`async function unused_${name}(`)+`\nexport async function ${name}${body}\n`;};
 if(rel==='runtime/local.js'){swap('localChat','(messages,options){return globalThis.strictProvider(messages,options);}');swap('localAvailability','(){return {available:true,reason:"fixture"};}');}
 if(rel==='runtime/router.js')swap('chooseRoute','(){return {tier:"local",effort:"low",reason:"fixture"};}');
 if(rel==='runtime/codex.js')swap('cloudStatus','(){return {available:false};}');
 return{format:'module',source,shortCircuit:true};
}});
const {db,q}=await import('../db.js'),runner=await import('../runner.js');
const {checkOutcome,startNote,reviewGaps,gapMessage,gapNote,testSummary,withoutDumps}=await import('../runtime/strict-checks.js');
const {localBrief}=await import('../runtime/prompts.js');
const {buildTools}=await import('../runtime/tools.js');
test.after(async()=>{await runner.drainRuntime();db.close();try{fs.rmSync(own,{recursive:true,force:true,maxRetries:5,retryDelay:100});}catch{/* temporary */}});

const sha=file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex'),slash=p=>p.replaceAll('\\','/');
const bot=(name,template,tools)=>Number(q("INSERT INTO bots(name,model,template,tools) VALUES(?,'local',?,?)").run(name,template,JSON.stringify(tools)).lastInsertRowid);
const WORK=['read_file','write_file','run_checks'],lead=bot('Lead','orchestrator',['ask_worker']),author=bot('Author','builder',WORK),reviewer=bot('Checker','qa-engineer',WORK);
const call=(name,args,id)=>({content:null,tool_calls:[{id:id||name+'-'+Math.random().toString(36).slice(2),function:{name,arguments:JSON.stringify(args)}}]});
let plan=[];const prompts=[];
globalThis.strictProvider=async messages=>{prompts.push(messages.map(m=>m.content||'').join('\n'));let message=plan.shift()||{content:'nothing left to say'};if(typeof message==='function')message=message(prompts.at(-1));return{message,model:'fixture',usage:{prompt_tokens:0,completion_tokens:0},contextTokens:60000};};
const settled=async id=>{for(let i=0;i<1500;i++){const r=q('SELECT * FROM runs WHERE id=?').get(id);if(['done','paused','error','needs_review','stopped'].includes(r.status))return r;await new Promise(r=>setTimeout(r,20));}throw Error('did not settle: '+JSON.stringify(q('SELECT id,status,last_error FROM runs ORDER BY id').all()));};
const events=(id,type)=>q('SELECT body FROM task_events WHERE run_id=? AND type=? ORDER BY id').all(id,type).map(e=>JSON.parse(e.body));
const BROKEN='export function mayPay(amount){\n  return amount>0;\n}\n',GOOD='export function mayPay(amount){\n  if(amount>100)return false;\n  return amount>0;\n}\n';
// A small program in the folder of its author, a check for one change, and the assignment that goes with it.
function work(name,{program=BROKEN,check}={}){
 const root=path.join(own,'data','bots',String(author),'artifacts',name),shared=path.join(own,'data','shared',name);fs.mkdirSync(root+'/tests',{recursive:true});fs.mkdirSync(shared,{recursive:true});
 fs.writeFileSync(root+'/pay.mjs',program);fs.writeFileSync(root+'/tests/pay.test.mjs',"import test from 'node:test';import assert from 'node:assert/strict';import {mayPay} from '../pay.mjs';\ntest('limits',()=>{assert.equal(mayPay(1),true);assert.equal(mayPay(0),false);assert.equal(mayPay(100),true);assert.equal(mayPay(101),false);});\n");
 fs.writeFileSync(shared+'/step.md','Nobody may pay more than 100.');
 fs.writeFileSync(shared+'/step.test.mjs',check||`import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';\nconst ROOT=${JSON.stringify(slash(root))};\ntest('the report is there',()=>assert.equal(JSON.parse(fs.readFileSync(ROOT+'/report.json','utf8')).done,true));\ntest('more than 100 is refused',async()=>{const {mayPay}=await import('file:///'+ROOT+'/pay.mjs');assert.equal(mayPay(101),false,'101 must be refused');});\ntest('small amounts still work',async()=>{const {mayPay}=await import('file:///'+ROOT+'/pay.mjs');assert.equal(mayPay(5),true);});\n`);
 const args={runner:'node_test',path:shared,files:[shared+'/step.test.mjs']},output=path.join(root,'report.json'),pin=file=>({path:file,sha256:sha(file)});
 return{root,shared,args,output,ask:call('ask_worker',{to:String(author),task:'Refuse more than 100 in '+slash(root)+'/pay.mjs.',executionScope:'execution',completionDescriptor:{version:2,outputRoot:root,inputPins:[pin(shared+'/step.md')],sourcePins:[pin(shared+'/step.test.mjs')],outputs:[output],steps:[{id:'check-1',check:{args,assertions:[{path:'pass',equals:true}]}}]}}),
  build:[call('write_file',{path:path.join(root,'pay.mjs'),content:GOOD}),call('write_file',{path:output,content:'{"done":true}'}),call('run_checks',args),call('read_file',{path:output}),{content:'The limit is built.'}]};
}
function review(w,name){
 const root=path.join(own,'data','bots',String(reviewer),'artifacts',name),shared=path.join(own,'data','shared',name);fs.mkdirSync(root,{recursive:true});fs.mkdirSync(shared,{recursive:true});const output=path.join(root,'receipt.json');
 fs.writeFileSync(shared+'/review.md','Review only.');fs.writeFileSync(shared+'/review.test.mjs',`import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';\ntest('the verdict is stated',()=>{const r=JSON.parse(fs.readFileSync(${JSON.stringify(slash(output))},'utf8'));assert.ok(['approved','rejected'].includes(r.verdict));});\n`);
 const args={runner:'node_test',path:shared,files:[shared+'/review.test.mjs']},pin=file=>({path:file,sha256:sha(file)});
 return{ask:call('ask_worker',{to:String(reviewer),task:'Review the finished code in '+slash(w.root)+'. Change nothing.',executionScope:'execution',completionDescriptor:{version:2,outputRoot:root,inputPins:[pin(shared+'/review.md')],sourcePins:[pin(shared+'/review.test.mjs')],outputs:[output],steps:[{id:'check-1',check:{args,assertions:[{path:'pass',equals:true}]}}]}}),
  look:[call('try_faults',{path:w.root,sources:['pay.mjs'],testFiles:['tests/pay.test.mjs']}),call('write_file',{path:output,content:'{"verdict":"approved"}'}),call('run_checks',args),call('read_file',{path:output}),{content:'Approved.'}]};
}
const start=()=>runner.runBot({botId:lead,thread:'bot:'+lead,prompt:'Refuse payments of more than 100.',source:'user'});

test('the result of a check tells what fails, what waits for a file and what passes',()=>{
 const stdout="TAP version 13\n# Subtest: report\nnot ok 1 - report\n  ---\n  duration_ms: 1\n  error: \"ENOENT: no such file or directory, open 'F:\\\\work\\\\report.json'\"\n  code: 'ENOENT'\n  ...\n# Subtest: every example\nnot ok 2 - every example\n  ---\n  duration_ms: 4\n  error: |-\n    101 must be refused\n    true !== false\n  code: 'ERR_ASSERTION'\n  ...\n# Subtest: old\nok 3 - old\n  ---\n  duration_ms: 1\n  ...\n1..3\n";
 const o=checkOutcome({pass:false,stdout},['F:/work/report.json']);
 assert.deepEqual(o.waiting,['report']);assert.deepEqual(o.passing,['old']);assert.deepEqual(o.failing.map(f=>f.name),['every example']);assert.match(o.failing[0].message,/^101 must be refused\ntrue !== false$/);assert.equal(o.passedBefore,false);
 const mixed=checkOutcome({pass:false,stdout:"not ok 1 - reads\n  ---\n  error: \"ENOENT: no such file, open 'F:/other/x.json'\"\n  ...\nnot ok 2 - content\n  ---\n  error: 'F:/work/report.json has no tests'\n  ...\n"},['F:/work/report.json']);
 assert.deepEqual([mixed.waiting,mixed.failing.map(f=>f.name)],[[],['reads','content']],'only a declared output that is not there yet is waited for');
 assert.deepEqual([checkOutcome({pass:true,stdout:''}).passedBefore,checkOutcome({pass:true,stdout:''}).ran],[false,false]);
 const note=startNote([o]);assert.match(note,/fails now: every example\n {2}101 must be refused/);assert.match(note,/waits for a declared output that does not exist yet: report/);assert.match(note,/must stay so: old/);assert.ok(!note.includes('more; run the check'));
 assert.match(startNote([checkOutcome({pass:true,stdout:'ok 1 - all\n'})]),/passes already/);assert.equal(startNote([checkOutcome({pass:false,stdout:'crashed'})]),'');assert.equal(startNote([]),'');
 assert.match(startNote([{ran:true,passing:[],waiting:[],passedBefore:false,failing:Array.from({length:40},(_,i)=>({name:'t'+i,message:'x'.repeat(1400)}))}]),/- and 36 more; run the check to see them/);
 assert.ok(startNote([{ran:true,passing:[],waiting:[],passedBefore:false,failing:Array.from({length:40},(_,i)=>({name:'t'+i,message:'x'.repeat(1400)}))}]).length<7500);
});
test('a long output: the beginning and the end are read, and a hole is named',()=>{
 const block=(n,name,ok=false)=>`${ok?'':'not '}ok ${n} - ${name}\n  ---\n  error: 'wrong ${n}'\n  ...\n`,cut={pass:false,truncated:true,evidence:{stdoutTruncated:true}};
 const whole=checkOutcome({...cut,stdout:block(1,'dumps')+'x'.repeat(50),evidence:{stdoutTruncated:true,stdoutTail:'rest of it\n'+block(2,'every example')+block(3,'suite',true)}});
 assert.deepEqual([whole.failing.map(f=>f.name),whole.passing,whole.missing],[['dumps','every example'],['suite'],undefined]);
 assert.equal(checkOutcome({stdout:"not ok 1 - a\n  ---\n  error: |-\n    The input did not match the regular expression /x/. Input:\n    \n    'line of a file'\n  code: 'E'\n  ...\n"}).failing[0].message,'The input did not match the regular expression /x/. (the text is left out here)');
 const hole=checkOutcome({...cut,stdout:block(1,'dumps'),evidence:{stdoutTruncated:true,stdoutTail:block(3,'suite',true)}});assert.equal(hole.missing,true);assert.match(startNote([hole]),/too long to show every test/);
 assert.equal(checkOutcome({...cut,stdout:block(1,'a')+block(2,'b')+block(10,'j'),evidence:{}}).missing,true);assert.ok(!startNote([whole]).includes('too long'));
});
test('the author starts from what fails, and the task ends only after somebody else has checked the code',async()=>{
 const w=work('one'),r=review(w,'one-review');let gate='',first='';
 plan=[w.ask,{content:'Handed over.'},text=>{first=text;return w.build[0];},...w.build.slice(1),{content:'All finished.'},text=>{gate=text;return r.ask;},{content:'Handed over.'},...r.look,{content:'Finished and reviewed.'}];
 const id=start(),end=await settled(id);assert.equal(end.status,'done',end.last_error);
 assert.match(first,/Nimbus ran the declared check once before your first step/);assert.match(first,/fails now: more than 100 is refused\n {2}101 must be refused/);assert.match(first,/waits for a declared output that does not exist yet: the report is there/);assert.match(first,/must stay so: small amounts still work/);
 assert.match(gate,/Nimbus completion gate/);assert.match(gate,/no review by another worker since the last change/);assert.match(gate,/no deliberate faults were tried/);assert.ok(gate.includes(`${reviewer} (Checker)`)&&!gate.includes(`${author} (Author)`));
 const children=q('SELECT id,bot_id,status FROM runs WHERE parent_run=? ORDER BY id').all(id);assert.deepEqual(children.map(c=>[c.bot_id,c.status]),[[author,'done'],[reviewer,'done']]);
 assert.deepEqual(events(children[0].id,'assignment.start_check').map(e=>[e.passedBefore,e.failing]),[[false,['more than 100 is refused']]]);assert.equal(events(id,'coordinator.review_missing').length,1);
 const trial=JSON.parse(q("SELECT result FROM tool_calls WHERE run_id=? AND name='try_faults'").get(children[1].id).result);assert.equal(trial.pass,true,JSON.stringify(trial));assert.ok(trial.tried>=5);
 assert.equal(runner.taskResult(id).reply,'Finished and reviewed.');assert.equal(runner.taskResult(children[0].id).checkPassedBeforeWork,undefined);assert.deepEqual(reviewGaps(q,id),[]);
 // The start check is no evidence: the author still had to run the check itself.
 assert.equal(q("SELECT count(*) n FROM tool_calls WHERE run_id=? AND name='run_checks'").get(children[0].id).n,1);
});
test('a coordinator that does not get it reviewed says so in its report instead of looping',async()=>{
 const w=work('two');plan=[w.ask,{content:'Handed over.'},...w.build,{content:'All finished.'},{content:'All finished.'},{content:'All finished.'}];
 const id=start(),end=await settled(id);assert.equal(end.status,'done',end.last_error);assert.equal(events(id,'coordinator.review_missing').length,2);
 const reply=runner.taskResult(id).reply;assert.match(reply,/^All finished\./);assert.match(reply,/Not checked independently: two \(nobody but its author has reviewed the final code; no deliberate faults were tried\)/);assert.equal(plan.length,0);
});
test('a check that passes before the work is reported to everybody',async()=>{
 const w=work('three',{program:GOOD});fs.writeFileSync(w.output,'{"done":true}');let first='',gate='';
 plan=[w.ask,{content:'Handed over.'},text=>{first=text;return w.build[0];},...w.build.slice(1),{content:'All finished.'},text=>{gate=text;return{content:'All finished.'};},{content:'All finished.'}];
 const id=start();assert.equal((await settled(id)).status,'done');const child=q('SELECT id FROM runs WHERE parent_run=?').get(id).id;
 assert.match(first,/It passes already\. Either an earlier attempt did this work, or the check does not test it/);assert.match(runner.taskResult(child).checkPassedBeforeWork,/already passed before this task began/);assert.ok(gate.includes(`The check of task #${child} passed before the work began, so it proves nothing about it`));
});
test('the report of an earlier review does not count for a new one',async()=>{
 const w=work('five'),r=review(w,'five-review'),file=path.join(own,'data','bots',String(reviewer),'artifacts','five-review','receipt.json');fs.writeFileSync(file,'{"verdict":"approved"}');const old=Date.now()/1000-3600;fs.utimesSync(file,old,old);
 const look=r.look,fresh=m=>({...m,tool_calls:m.tool_calls.map(c=>({...c,id:c.id+'-'+Math.random().toString(36).slice(2)}))}),args=()=>fresh(look[2]),read=()=>fresh(look[3]);let first='',told='';
 plan=[r.ask,{content:'Handed over.'},text=>{first=text;return args();},read,{content:'Approved.'},text=>{told=text;return look[1];},args,read,{content:'Reviewed anew.'},{content:'Finished.'}];
 const id=start(),end=await settled(id);assert.equal(end.status,'done',end.last_error);const child=q('SELECT id,status FROM runs WHERE parent_run=?').get(id);assert.equal(child.status,'done');
 assert.match(first,/left from an earlier task: .*receipt\.json/);assert.match(first,/It passes already, because of old reports/);assert.match(told,/written before your task began/);
 assert.equal(runner.taskResult(child.id).reply,'Reviewed anew.');assert.equal(runner.taskResult(child.id).checkPassedBeforeWork,undefined,'an old report says nothing about the check');assert.ok(fs.statSync(file).mtimeMs>Date.now()-60000);
 assert.match(startNote([],{oldReports:['a.json']}),/left from an earlier task: a\.json/);
});
test('a new instruction reaches a coordinator that waits for a worker, without a restart, and replaces the older notes',async()=>{
 const {queueExplicitRunContext,hasRunContext}=await import('../runtime/run-context.js');const w=work('six');let seen='',release;const gate=new Promise(r=>release=r);
 plan=[w.ask,text=>call('worker_result',{runId:q('SELECT max(id) id FROM runs').get().id})];const usual=globalThis.strictProvider;
 globalThis.strictProvider=async(messages,options)=>{const text=messages.map(m=>m.content||'').join('\n');if(text.includes('Task from Lead')&&!text.includes('You are Lead')){await gate;}return usual(messages,options);};
 try{
  const id=start();q("UPDATE runs SET source='lumos' WHERE id=?").run(id);
  for(let i=0;i<500&&!q("SELECT 1 FROM tool_calls WHERE run_id=? AND name='worker_result' AND state='running'").get(id);i++)await new Promise(r=>setTimeout(r,20));
  plan=[...w.build,text=>{seen=text;return{content:'All finished.'};},{content:'All finished.'},{content:'All finished.'}];
  const sent=queueExplicitRunContext(id,{text:'Do it in another order.',requestId:'newer-1',supersede:true});assert.ok(sent.id);assert.equal(queueExplicitRunContext(id,{text:'Do it in another order.',requestId:'newer-1',supersede:true}).replayed,true);
  await new Promise(r=>setTimeout(r,600));release(); // the wait ended while the worker was still busy
  const end=await settled(id);assert.equal(end.status,'done',end.last_error);assert.match(seen,/A newer instruction for you has arrived/);assert.match(seen,/replaces the earlier ones\): Do it in another order\./);
  const state=JSON.parse(end.checkpoint);assert.equal(hasRunContext(id,state),false);
  assert.throws(()=>queueExplicitRunContext(id,{text:'x',requestId:'y',supersede:'yes'}),/true or false/);assert.throws(()=>queueExplicitRunContext(id,{text:'x',requestId:'y'}),/not eligible/);
 }finally{release();globalThis.strictProvider=usual;}
});
test('the failed tests stand in front of the raw output, and printed files are left out',()=>{
 const dump='x\n'.repeat(400),stdout=`not ok 1 - long\n  ---\n  error: |-\n    no match /x/. Input:\n${dump}  code: 'E'\n  actual: |-\n${'y\n'.repeat(1200)}  expected: 1\n  ...\nok 2 - fine\n`;
 const s=testSummary('node_test',{pass:false,stdout});assert.equal(s.passing,1);assert.deepEqual(s.failing.map(f=>f.name),['long']);assert.match(s.failing[0].message,/left out here/);
 const short=withoutDumps(stdout);assert.ok(short.length<1500,String(short.length));assert.match(short,/characters left out\)\n {2}code/);assert.match(short,/ok 2 - fine/);assert.equal(withoutDumps('ok 1 - a\n'),'ok 1 - a\n');
 const python='x'.repeat(5)+'\n'+'='.repeat(70)+'\nFAIL: test_a (dev.T.test_a)\n'+'-'.repeat(70)+'\nTraceback\n  line\nAssertionError: 1 != 2\n\n'+'='.repeat(70)+'\nERROR: test_b (dev.T.test_b)\n'+'-'.repeat(70)+'\nKeyError: 3\n\n'+'-'.repeat(70)+'\nRan 12 tests in 1.0s\n\nFAILED (failures=1, errors=1)\n';
 const p=testSummary('python_unittest',{stderr:python});assert.equal(p.ran,12);assert.deepEqual(p.failing.map(f=>f.name),['test_a (dev.T.test_a)','test_b (dev.T.test_b)']);assert.match(p.failing[0].message,/AssertionError: 1 != 2/);
 assert.equal(testSummary('python_unittest',{stderr:'crashed'}),null);assert.equal(testSummary('node_test',{stdout:''}),null);
});
test('a later change makes the review stale; reports, tests and other folders do not',()=>{
 const run=(botId,parent,prompt,root,status='done')=>{const id=Number(q("INSERT INTO runs(bot_id,thread,prompt,status,source,parent_run,delegation_scope) VALUES(?,'t',?,?,'api',?,'execution')").run(botId,prompt,status,parent).lastInsertRowid);if(root)q('INSERT INTO required_completion_bindings(run,binding) VALUES(?,?)').run(id,JSON.stringify({contract:{outputRoot:root}}));return id;};
 const did=(id,name,args,result,n)=>q("INSERT INTO tool_calls(id,run_id,name,args,state,result) VALUES(?,?,?,?,'done',?)").run(id+':'+n,id,name,JSON.stringify(args),JSON.stringify(result));
 const parent=Number(q("INSERT INTO runs(bot_id,thread,prompt,status,source) VALUES(?,'t','p','running','user')").run(lead).lastInsertRowid),root='F:\\w\\app',mine='F:\\w\\qa';
 const free=run(author,parent,'no declared folder');did(free,'write_file',{},{path:root+'\\free.mjs'},1);
 const a=run(author,parent,'change',root);did(a,'write_file',{},{path:root+'\\report.json'},1);did(a,'write_file',{},{path:root+'\\tests\\a.test.mjs'},2);did(a,'write_file',{},{path:'F:\\w\\other\\x.mjs'},3);did(a,'write_file',{},{path:root+'\\x.mjs',error:'no'},4);
 assert.deepEqual(reviewGaps(q,parent),[],'no program file was changed');
 did(a,'apply_patch',{},{files:[{path:root+'\\a.py'}]},5);let gaps=reviewGaps(q,parent);assert.equal(gaps.length,1);assert.deepEqual([gaps[0].files,gaps[0].needsReview,gaps[0].needsFaults],[['a.py'],true,true]);
 const trials=run(reviewer,parent,'other work',mine,'error');did(trials,'try_faults',{},{path:'F:\\w\\elsewhere',pass:true},1);did(trials,'try_faults',{},{path:root,pass:false,error:'The tests already fail without a fault'},2);did(trials,'try_faults',{},{error:'refused'},3);
 assert.equal(reviewGaps(q,parent)[0].needsFaults,true,'another folder, red tests and a refusal are no trial');
 const denied=run(author,parent,'x','F:\\w\\third');did(denied,'write_file',{},{path:'F:\\w\\third\\t.mjs',denied:true},1);did(denied,'write_file',{},{path:'F:\\w\\third\\u.mjs',notExecuted:true},2);assert.equal(reviewGaps(q,parent).length,1,'nothing was written');
 q("INSERT INTO task_events(run_id,type,body) VALUES(?,'assignment.start_check',?)").run(denied,JSON.stringify({passedBefore:true}));assert.deepEqual(reviewGaps(q,parent)[0].proofless,[],'the check of another folder');
 q("INSERT INTO task_events(run_id,type,body) VALUES(?,'assignment.start_check',?)").run(a,JSON.stringify({passedBefore:true}));assert.deepEqual(reviewGaps(q,parent)[0].proofless,[a]);
 const self=run(author,parent,'review F:/w/app',mine);did(self,'try_faults',{},{path:root,pass:true},1);gaps=reviewGaps(q,parent);assert.deepEqual([gaps[0].needsReview,gaps[0].needsFaults],[true,false],'the author cannot review itself');
 const failed=run(reviewer,parent,'review F:/w/app',mine,'error');assert.ok(failed);assert.equal(reviewGaps(q,parent)[0].needsReview,true,'a failed review does not count');
 run(reviewer,parent,'review F:/w/somewhere',mine);assert.equal(reviewGaps(q,parent)[0].needsReview,true,'another folder');
 run(reviewer,parent,'review F:/w/app',mine);assert.deepEqual(reviewGaps(q,parent),[]);
 const third=run(author,parent,'repair',root);did(third,'write_file',{},{path:root+'\\c.mjs'},1);const named=run(reviewer,parent,'see the metadata',mine);q('DELETE FROM task_events WHERE run_id=?').run(named);assert.equal(reviewGaps(q,parent)[0].needsReview,true);
 const inData=Number(q("INSERT INTO runs(bot_id,thread,prompt,status,source,parent_run,delegation_scope) VALUES(?,'t','see the metadata','done','api',?,'execution')").run(reviewer,parent).lastInsertRowid);q('INSERT INTO required_completion_bindings(run,binding) VALUES(?,?)').run(inData,JSON.stringify({contract:{outputRoot:mine,inputPins:[{path:root+'\\c.mjs'}]}}));assert.equal(reviewGaps(q,parent)[0].needsReview,false,'the folder may stand in the pinned files');
 const again=run(author,parent,'repair',root);did(again,'write_file',{},{path:root+'\\b.mjs'},1);gaps=reviewGaps(q,parent);assert.deepEqual([gaps[0].needsReview,gaps[0].needsFaults,gaps[0].lastRun],[true,true,again]);
 assert.match(gapMessage(gaps,[{id:author,name:'Author',template:'qa-engineer'},{id:reviewer,name:'Checker',template:'qa-engineer'}]),/Possible reviewers: \d+ \(Checker\)\./);assert.match(gapNote(gaps),/Not checked independently: app/);
});
test('everyone who may run the tests may try faults; coordinators learn what a check must do; it can be switched off',async()=>{
 const names=async id=>(await buildTools(q('SELECT * FROM bots WHERE id=?').get(id))).tools.map(t=>t.function.name);
 assert.ok((await names(reviewer)).includes('try_faults'));assert.ok(!(await names(lead)).includes('try_faults'));
 assert.match(localBrief({tools:[{function:{name:'ask_worker'}}],coordinator:true}),/a check that fails today and passes only with this change/);
 const {saveConfig}=await import('../runtime/config.js');assert.throws(()=>saveConfig({workers:{strictChecks:'no'}}),/strict check/);
 saveConfig({workers:{strictChecks:false}});try{const w=work('four');let first='';plan=[w.ask,{content:'Handed over.'},text=>{first=text;return w.build[0];},...w.build.slice(1),{content:'All finished.'}];const id=start();assert.equal((await settled(id)).status,'done');assert.ok(!first.includes('once before your first step'));assert.equal(runner.taskResult(id).reply,'All finished.');}finally{saveConfig({workers:{strictChecks:true}});}
});
