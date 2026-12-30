import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {observePlan,openSteps,closingNotice} from '../runtime/plan-watch.js';
import {madeChange,observeAssignment} from '../runtime/inspection-streak.js';
import {applyEdits} from '../runtime/workbench.js';
const sleep=ms=>new Promise(r=>setTimeout(r,ms)),steps=(...status)=>({steps:status.map((s,i)=>({step:'Step '+(i+1),status:s}))});
const temp=(t,name)=>{const dir=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),name)));t.after(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:10,retryDelay:200}));return dir;};

test('the worker is reminded soon after a change or after many actions, and not at every action',()=>{
  const state={plan:steps('in_progress','pending')},seen=[];observePlan(state,'update_plan',false);
  for(let i=1;i<=14;i++)if(observePlan(state,'read_file',i===1).notice)seen.push(i);assert.deepEqual(seen,[2,8,14]);
  const quiet={plan:steps('in_progress')};seen.length=0;for(let i=1;i<=9;i++)if(observePlan(quiet,'read_file',false).notice)seen.push(i);assert.deepEqual(seen,[8]);
  assert.match(observePlan({plan:steps('completed','in_progress'),planWatch:{actions:7,changes:0,at:-6}},'x',false).notice,/"Step 2"/);
  observePlan(state,'update_plan',false);assert.equal(observePlan(state,'read_file',false).notice,'','an update starts over');
  for(const plan of [undefined,steps('completed','completed')])for(let i=0;i<20;i++)assert.equal(observePlan({plan},'write_file',true).notice,'');
  assert.match(closingNotice(steps('completed','in_progress','pending')),/"Step 2", "Step 3"/);assert.equal(openSteps(null).length,0);
});
test('copying with robocopy counts as progress; real failures do not',()=>{
  const copy=exitCode=>madeChange('exec_command',{command:'robocopy "F:\\a" "F:\\b" /E'},{status:'done',exitCode}).succeeded;
  assert.deepEqual([0,1,3,7,8,16].map(copy),[true,true,true,true,false,false]);assert.equal(madeChange('exec_command',{command:'node --test x'},{exitCode:1}).succeeded,false);
  const state={assignmentInspections:'111'};observeAssignment(state,'exec_command',{command:'robocopy a b /E'},{status:'done',exitCode:1},24);assert.equal(state.assignmentInspections,undefined);
});
test('a failed test run is not a success because another command came after it',()=>{
  const run=output=>madeChange('exec_command',{command:'node --test dev/*.test.mjs; Get-Date'},{status:'done',exitCode:0,output}).succeeded;
  assert.equal(run('ℹ tests 73\nℹ pass 70\nℹ fail 3\n'),false);assert.equal(run('# tests 73\n# fail 12\n'),false);assert.equal(run('ℹ tests 73\nℹ pass 73\nℹ fail 0\n'),true);
});
test('an edit quoted from memory is answered with the lines that are really there',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nimbus-near-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'content.js');fs.writeFileSync(file,['const A = 1;','  const reasons = [];','  if (req.allowDisclosure === true) {','    let clicked = 0;','  }','  annotate(root);',''].join('\r\n'));
  const attempt=oldText=>{try{applyEdits([{operation:'update',path:file,oldText,newText:'x'}],dir);return'';}catch(error){return error.message;}};
  const message=attempt('  if (req.allowDisclosure === true) {\n    click(everything);\n  }');
  assert.match(message,/lines 3 to 7, which are now:/);assert.match(message,/let clicked = 0;/);assert.doesNotMatch(message,/const A = 1/);
  assert.doesNotMatch(attempt('nothing like this is in there'),/most similar/);assert.match(fs.readFileSync(file,'utf8'),/let clicked = 0;/);
});
test('an edit finds its lines whatever the line endings are, and the file keeps its own',t=>{
  const dir=temp(t,'nimbus-eol-'),put=(name,text)=>{const f=path.join(dir,name);fs.writeFileSync(f,text);return f;},edit=(file,oldText,newText)=>applyEdits([{operation:'update',path:file,oldText,newText}],dir),read=f=>fs.readFileSync(f,'utf8');
  const windows=put('w.js','a\r\nb\r\nc\r\n');edit(windows,'a\nb\n','A\nB\nB2\n');assert.equal(read(windows),'A\r\nB\r\nB2\r\nc\r\n');
  edit(windows,'c','c1\nc2');assert.equal(read(windows),'A\r\nB\r\nB2\r\nc1\r\nc2\r\n','new lines in a one-line edit too');
  const unix=put('u.js','a\nb\nc\n');edit(unix,'a\r\nb','A\r\nB');assert.equal(read(unix),'A\nB\nc\n');
  const mixed=put('m.js','a\r\nb\nc\r\n');edit(mixed,'b\nc','B\nC');assert.equal(read(mixed),'a\r\nB\nC\r\n','an exact match is left exactly as asked');
  const twice=put('t.js','x\r\ny\r\nx\r\ny\r\n');assert.throws(()=>edit(twice,'x\ny','z'),/exactly once.*more than once/);assert.throws(()=>edit(twice,'q\nr','z'),/exactly once.*not found/);assert.equal(read(twice),'x\r\ny\r\nx\r\ny\r\n');
});

test('end to end: a finished task leaves a true checklist and its own answer',{timeout:90000},async t=>{
  let app,model,db;t.after(async()=>{db?.close();if(app&&app.exitCode===null){app.kill();await new Promise(r=>app.once('exit',r));}model?.closeAllConnections();model?.close();});
  const repo=fileURLToPath(new URL('..',import.meta.url)),dir=temp(t,'nimbus-plan-'),data=path.join(dir,'data');fs.mkdirSync(data,{recursive:true});
  const port=()=>new Promise(r=>{const s=http.createServer().listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});}),modelPort=await port(),appPort=await port(),turns=[];
  const call=(name,args)=>({tool_calls:[{index:0,id:'c'+Math.random().toString(36).slice(2,9),type:'function',function:{name,arguments:JSON.stringify(args)}}]}),plan=(...status)=>call('update_plan',{steps:['Write the note','Check the note'].map((step,i)=>({step,status:status[i]}))});
  const decide=messages=>{const text=JSON.stringify(messages),used=name=>messages.some(m=>m.tool_calls?.some(c=>c.function.name===name));
    if(text.includes('your final answer is saved')){turns.push('closing');return plan('completed','pending');}
    if(!used('update_plan')){turns.push('plan');return plan('in_progress','pending');}if(!used('write_file')){turns.push('write');return call('write_file',{path:'note.txt',content:'hello'});}
    if(!used('read_file')){turns.push('read');return call('read_file',{path:'note.txt'});}turns.push(text.includes('still shows \\"Write the note\\"')||text.includes('still shows \\\\\\"Write the note')?'answer after a reminder':'answer');return{content:'The note is written.'};};
  model=http.createServer(async(req,res)=>{let raw='';for await(const c of req)raw+=c;const json=v=>{res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(v));};
    if(req.url==='/v1/models')return json({data:[{id:'m',loaded:true,context_length:131072}]});if(req.url==='/v1/status')return json({active_model:'m',loaded:['m'],context_length:131072});if(req.url==='/api/health')return json({status:'ok'});
    if(req.url!=='/v1/chat/completions'){res.writeHead(404);return res.end('{}');}
    const delta=decide(JSON.parse(raw).messages);res.writeHead(200,{'content-type':'text/event-stream'});res.write('data: '+JSON.stringify({model:'m',choices:[{index:0,delta}]})+'\n\n');res.write('data: '+JSON.stringify({choices:[{index:0,delta:{},finish_reason:delta.tool_calls?'tool_calls':'stop'}],usage:{prompt_tokens:10,completion_tokens:5}})+'\n\n');res.end('data: [DONE]\n\n');});
  await new Promise(r=>model.listen(modelPort,'127.0.0.1',r));
  const config=path.join(dir,'config.json');fs.writeFileSync(config,JSON.stringify({cloud:{enabled:false},claude:{enabled:false},browser:{enabled:false},mcpServers:{},workers:{permissionMode:'all'},local:{enabled:true,external:true,baseUrl:`http://127.0.0.1:${modelPort}/v1`,healthUrl:`http://127.0.0.1:${modelPort}/api/health`,model:'m',approvedModels:['m'],contextTokens:131072,managed:{enabled:false,autoStart:false}}}));
  const env={};for(const k of ['PATH','Path','SYSTEMROOT','SystemRoot','SystemDrive','TEMP','TMP','COMSPEC','APPDATA','LOCALAPPDATA','PROGRAMFILES','USERPROFILE','HOME'])if(process.env[k])env[k]=process.env[k];
  let out='';app=spawn(process.execPath,['--no-warnings','server.js'],{cwd:repo,env:{...env,HOST:'127.0.0.1',PORT:String(appPort),NIMBUS_HTTPS_PORT:'0',NIMBUS_DATA:data,NIMBUS_CONFIG:config,NIMBUS_PASSWORD:'x'.repeat(40)},windowsHide:true,stdio:['ignore','pipe','pipe']});app.stdout.on('data',d=>out+=d);app.stderr.on('data',d=>out+=d);
  const base='http://127.0.0.1:'+appPort;for(let i=0;;i++){try{if((await fetch(base+'/health')).ok)break;}catch{}if(i>200||app.exitCode!==null)throw new Error('server: '+out.slice(-1500));await sleep(100);}
  const admin=fs.readFileSync(path.join(data,'admin.token'),'utf8').trim(),api=async(method,route,body)=>{const r=await fetch(base+route,{method,headers:{'content-type':'application/json','x-nimbus-admin':admin},body:body&&JSON.stringify(body)});const v=await r.json();if(!r.ok)throw new Error(route+' '+r.status+' '+JSON.stringify(v));return v;};
  const bot=await api('POST','/api/bots',{name:'Writer',role:'Writes notes'});await api('PATCH','/api/bots/'+bot.id,{tools:['read_file','write_file','update_plan']});await api('POST','/api/threads/bot:'+bot.id+'/messages',{text:'Please write the note.'});
  const {DatabaseSync}=await import('node:sqlite');db=new DatabaseSync(path.join(data,'nimbus.db'),{readOnly:true});let run;
  for(let i=0;i<200;i++){run=db.prepare('SELECT id,status,last_error FROM runs ORDER BY id LIMIT 1').get();if(run&&['done','error','paused','needs_review','stopped'].includes(run.status))break;await sleep(150);}
  assert.equal(run?.status,'done',JSON.stringify(run)+' '+turns+' '+out.slice(-400));assert.deepEqual(turns,['plan','write','read','answer after a reminder','closing']);
  const trace=JSON.parse(db.prepare("SELECT body FROM messages WHERE run_id=? AND kind='trace'").get(run.id).body);assert.deepEqual(trace.plan.steps.map(s=>s.status),['completed','pending'],'what the worker says it did not do stays open');
  assert.deepEqual(db.prepare("SELECT body FROM messages WHERE run_id=? AND kind='text'").all(run.id).map(m=>m.body),['The note is written.']);
  const history=db.prepare('SELECT messages FROM worker_history WHERE bot_id=?').get(bot.id).messages;assert.ok(!history.includes('your final answer is saved'),'the closing step leaves no trace in the conversation');assert.ok(history.endsWith('The note is written."}]'),history.slice(-200));
});
