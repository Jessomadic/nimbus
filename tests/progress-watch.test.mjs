// A stuck worker is noticed by its coordinator early, and the coordinator can correct it although
// both use the one local model. Real server and runner; only the model's answers are scripted.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {Slots} from '../runtime/slots.js';
import {observeAssignment} from '../runtime/inspection-streak.js';
import {DatabaseSync as Db} from 'node:sqlite';
import {endedMeanwhile,reviewDue,reviewAnswered,reviewResumed,inspectionLimitFor,lookLimitFor,progressReport,assignmentPathNotes} from '../runtime/progress-watch.js';
const sleep=ms=>new Promise(r=>setTimeout(r,ms)),temp=(t,name)=>{const dir=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),name)));t.after(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:10,retryDelay:200}));return dir;};

test('a coordinator never waits for a worker that keeps the model; workers still get their turns',async()=>{
  const order=[],slots=new Slots(1,{sticky:{graceMs:300,maxStreak:3}}),step=(key,tag,priority=false,ms=10)=>slots.use(null,async()=>{order.push(tag);await sleep(ms);},key,priority);
  const w1=step('W','W1',false,30);await sleep(5);const c1=step('C','C1',true),w2=step('W','W2');await Promise.all([w1,c1]);
  assert.deepEqual(order.slice(0,2),['W1','C1'],'right after the running step, not after the worker is done');
  slots.finish('C');await w2;
  order.length=0;let more=6;const loop=(async()=>{while(more-->0)await step('C','C',true);})();await sleep(5);await step('W','W');await loop;
  assert.ok(order.indexOf('W')<=3,'a busy coordinator lets others go after its full turn: '+order.join(''));
});
test('a turn can be handed to the coordinator before it asks for it',async()=>{
  const order=[],slots=new Slots(1,{sticky:{graceMs:300,maxStreak:50}}),step=(key,tag)=>slots.use(null,async()=>{order.push(tag);},key);
  await step('W','W1');slots.yieldTo('C',500);const w2=step('W','W2');await sleep(20);await step('C','C1');slots.finish('C');await w2;assert.deepEqual(order,['W1','C1','W2']);
});
test('the look comes at half of the reads or after 12 quiet minutes, once per silence, and a success starts over',()=>{
  const read=(state,now)=>{observeAssignment(state,'read_file',{path:'x'},{content:'y'},24);return reviewDue(state,24,now);};
  let state={},now=0;const seen=[];for(let i=1;i<=14;i++)if(read(state,now+=1000))seen.push(i);assert.deepEqual(seen,[12]);
  reviewAnswered(state,now);assert.equal(state.assignmentInspections,undefined,'a corrected worker gets a fair try');seen.length=0;for(let i=1;i<=13;i++)if(read(state,now+=1000))seen.push(i);assert.deepEqual(seen,[12]);
  state={};for(let i=0;i<3;i++)read(state,now);observeAssignment(state,'write_file',{path:'x'},{ok:true},24);assert.equal(reviewDue(state,24,now),null);assert.equal(state.review.calls,0);
  state={};now=0;let due=null;for(let i=1;i<=7&&!due;i++){observeAssignment(state,'exec_command',{command:'node broken.mjs'},{exitCode:1},60);due=reviewDue(state,60,now+=130000);}assert.equal(due?.reason,'no_result_for_long');
});
test('the report names what the worker did and which required files are missing',t=>{
  const dir=temp(t,'nimbus-report-'),made=path.join(dir,'made.txt');fs.writeFileSync(made,'x');const calls=Array.from({length:14},(_,i)=>({name:'read_file',args:JSON.stringify({path:'F:/work/a.js',offset:i}),state:i===13?'error':'done'}));
  const r=progressReport(calls,{state:{assignmentInspections:'1111',review:{since:0}},limit:24,startedAt:0,outputs:[made,path.join(dir,'result.json')],now:600000});
  assert.equal(r.readsSinceLastResult,4);assert.equal(r.minutesSinceLastResult,10);assert.deepEqual(r.requiredOutputs.map(o=>o.exists),[true,false]);assert.deepEqual(r.mostUsedPaths,[{path:'F:/work/a.js',times:14}]);assert.equal(r.recentActions.length,10);assert.match(r.recentActions.at(-1),/\(failed\)$/);
});
test('everybody gets room for each further thing it reads, a reviewer more, and nobody for reading one thing again',()=>{
  const run=(template,path)=>{const state={};let asked=null;for(let i=1;i<=200;i++){const args={path:path(i),offset:i,limit:3},limit=inspectionLimitFor(template,24,state,'read_file',args);try{observeAssignment(state,'read_file',args,{content:'y'},limit);}catch(error){assert.equal(error.code,'assignment_stalled');return{asked,stopped:i};}if(reviewDue(state,limit,i,lookLimitFor(template,24,limit)))asked??=i;}};
  assert.deepEqual(run('builder',i=>'f'+i),{asked:12,stopped:48},'the look comes as early as before, the end later');assert.deepEqual(run('builder',()=>'same'),{asked:12,stopped:24});for(const role of ['security-reviewer','reviewer','qa-engineer']){assert.deepEqual(run(role,i=>'f'+i),{asked:36,stopped:72},role);assert.deepEqual(run(role,()=>'same'),{asked:12,stopped:24},role);}
  const some=run('security-reviewer',i=>'f'+(i%8));assert.ok(some.stopped>30&&some.stopped<45,JSON.stringify(some));
  const state={assignmentInspections:'11',readTargets:['a','b','c']};assert.equal(inspectionLimitFor('reviewer',24,state),28);delete state.assignmentInspections;assert.equal(inspectionLimitFor('reviewer',24,state),24,'a result starts over');assert.equal(inspectionLimitFor(undefined,24),24);assert.equal(inspectionLimitFor('reviewer',undefined),60,'nothing set');
});
test('a copied file is not taken for a result; only what the task changed counts',t=>{
  const root=temp(t,'nimbus-copied-'),started=Math.floor(Date.now()/1000)-600,old=started-86400,at=(name,time)=>{const file=path.join(root,name);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,'x');fs.utimesSync(file,time,time);return file;};
  const receipt=at('build-receipt.json',old);at('content.js',old);at('dev/edit.mjs',started+60);at('node_modules/x.js',started+60);
  const report=()=>progressReport([],{startedAt:started,outputs:[receipt,path.join(root,'result.json')],outputRoot:root});let r=report();
  assert.deepEqual(r.requiredOutputs.map(o=>[o.exists,o.madeByThisTask]),[[true,false],[false,undefined]]);assert.deepEqual(r.changedFiles,['dev/edit.mjs']);assert.equal(r.filesChangedByThisTask,1);
  at('build-receipt.json',started+120);r=report();assert.equal(r.requiredOutputs[0].madeByThisTask,true);assert.deepEqual(r.changedFiles,['build-receipt.json','dev/edit.mjs']);
  assert.equal(progressReport([],{startedAt:started}).changedFiles,undefined,'a task without a result folder gets no such list');
});
test('a night of pause is not time without a result, and a look lost in a restart can be asked for again',()=>{
  const read=(state,now)=>{observeAssignment(state,'read_file',{path:'x'},{content:'y'},24);return reviewDue(state,24,now);};
  const state={};for(let i=1;i<=12;i++)read(state,i);assert.equal(state.review.open,true);const night=9*3600000;
  reviewResumed(state,night);assert.equal(state.review.asked,1);const due=read(state,night+1000);assert.equal(due?.reason,'only_reading');assert.equal(due.minutesWithoutResult,0);
  const quiet={};for(let i=1;i<=5;i++)read(quiet,i);reviewResumed(quiet,night);assert.equal(read(quiet,night+1000),null);reviewResumed({});
});
test('a pattern that matches nothing is reported with the place where such files are; everything else is left alone',t=>{
  const dir=temp(t,'nimbus-paths-').replaceAll('\\','/');fs.mkdirSync(dir+'/dev');fs.writeFileSync(dir+'/dev/a.test.mjs','');fs.mkdirSync(dir+'/node_modules/x',{recursive:true});fs.writeFileSync(dir+'/node_modules/x/b.test.mjs','');
  const notes=assignmentPathNotes(`Copy ${dir}. Run node --test tests/*.test.mjs, not bare node --test.`);assert.equal(notes.length,1);assert.match(notes[0],/"tests\/\*\.test\.mjs" matches no file/);assert.match(notes[0],/dev\/\*\.test\.mjs \(1\)/);assert.doesNotMatch(notes[0],/node_modules/);
  for(const text of [`Run dev/*.test.mjs in ${dir}`,`Write new/*.png into ${dir}`,'Run tests/*.test.mjs',`Read ${dir}/dev/a.test.mjs`])assert.deepEqual(assignmentPathNotes(text),[],text);
});

test('end to end: the stuck worker is corrected by its coordinator and finishes',{timeout:120000},async t=>{
  let app,model,db;t.after(async()=>{db?.close();if(app&&app.exitCode===null){app.kill();await new Promise(r=>app.once('exit',r));}model?.closeAllConnections();model?.close();});
  const repo=fileURLToPath(new URL('..',import.meta.url)),dir=temp(t,'nimbus-watch-'),data=path.join(dir,'data'),shared=path.join(data,'shared','watch'),log=[];fs.mkdirSync(shared,{recursive:true});
  const port=()=>new Promise(r=>{const s=http.createServer().listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});}),modelPort=await port(),appPort=await port();
  const project=dir.replaceAll('\\','/');let workerId,outputRoot,check,checkHash;const says=(text)=>({content:text}),calls=(name,args)=>({reasoning_content:'my reason for '+name,tool_calls:[{index:0,id:'c'+Math.random().toString(36).slice(2,9),type:'function',function:{name,arguments:JSON.stringify(args)}}]});
  const last=(messages,name)=>{const ids=new Set(messages.flatMap(m=>m.tool_calls||[]).filter(c=>c.function.name===name).map(c=>c.id));const found=messages.filter(m=>m.role==='tool'&&ids.has(m.tool_call_id)).at(-1);try{return found&&JSON.parse(found.content);}catch{return null;}};
  const coordinator=messages=>{
    const asked=last(messages,'ask_worker'),result=last(messages,'worker_result'),sent=last(messages,'send_child_context');
    if(!asked?.runId)return calls('ask_worker',{to:String(workerId),executionScope:'execution',task:'WORKER_TASK write the result',completionDescriptor:{version:2,outputRoot,inputPins:[{path:check,sha256:checkHash}],sourcePins:[{path:check,sha256:checkHash}],outputs:[outputRoot+'/result.json'],steps:[{id:'check-1',check:{args:{runner:'node_test',path:project,files:[check]},assertions:[{path:'pass',equals:true}]}}]}});
    // The task goes on between the look and the correction: the first try must come back with the present state.
    if(result?.needsYourReview&&!sent?.queued){if(!sent){log.push({review:result});fs.mkdirSync(outputRoot,{recursive:true});fs.writeFileSync(outputRoot+'/late.txt','x');}else log.push({refused:sent});return calls('send_child_context',{childRunId:asked.runId,requestId:'fix-1',text:'CORRECTION: write result.json now'});}
    if(result&&!['queued','routing','running','waiting_local'].includes(result.status))return says('Finished: worker is '+result.status);
    return calls('worker_result',{runId:asked.runId});
  };
  const worker=messages=>{
    if(!JSON.stringify(messages).includes('CORRECTION: write result.json now')){const n=log.filter(x=>x.read).length;log.push({read:1});return calls('read_file',{path:path.join(shared,'note'+n+'.txt')});}
    if(!last(messages,'write_file'))return calls('write_file',{path:outputRoot+'/result.json',content:'{"ok":true}'});
    if(!last(messages,'run_checks'))return calls('run_checks',{runner:'node_test',path:project,files:[check]});
    // Finished only after reading back what was written.
    if(!String(last(messages,'read_file')?.path||'').endsWith('result.json'))return calls('read_file',{path:outputRoot+'/result.json'});
    return says('Result written and checked.');
  };
  model=http.createServer(async(req,res)=>{let raw='';for await(const c of req)raw+=c;const json=v=>{res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(v));};
    if(req.url==='/v1/models')return json({data:[{id:'m',loaded:true,context_length:131072}]});if(req.url==='/v1/status')return json({active_model:'m',loaded:['m'],context_length:131072});if(req.url==='/api/health')return json({status:'ok'});
    if(req.url==='/v1/chat/completions'){const body=JSON.parse(raw);for(const m of body.messages)if(m.tool_calls)log.push({thought:m.reasoning_content,tool:m.tool_calls[0].function.name});const isWorker=JSON.stringify(body.messages).includes('Task from ')&&!(body.tools||[]).some(x=>x.function.name==='send_child_context');log.push({turn:isWorker?'worker':'coordinator'});const delta=(isWorker?worker:coordinator)(body.messages);await sleep(30);
      if(!body.stream)return json({model:'m',choices:[{finish_reason:'stop',message:{role:'assistant',content:'',...delta}}],usage:{prompt_tokens:10,completion_tokens:5}});
      res.writeHead(200,{'content-type':'text/event-stream'});res.write('data: '+JSON.stringify({model:'m',choices:[{index:0,delta}]})+'\n\n');res.write('data: '+JSON.stringify({choices:[{index:0,delta:{},finish_reason:delta.tool_calls?'tool_calls':'stop'}],usage:{prompt_tokens:10,completion_tokens:5}})+'\n\n');return res.end('data: [DONE]\n\n');}
    res.writeHead(404);res.end('{}');});
  await new Promise(r=>model.listen(modelPort,'127.0.0.1',r));
  const config=path.join(dir,'config.json');fs.writeFileSync(config,JSON.stringify({cloud:{enabled:false},claude:{enabled:false},browser:{enabled:false},mcpServers:{},workers:{inspectionLimit:12,permissionMode:'all'},local:{enabled:true,external:true,baseUrl:`http://127.0.0.1:${modelPort}/v1`,healthUrl:`http://127.0.0.1:${modelPort}/api/health`,model:'m',approvedModels:['m'],contextTokens:131072,managed:{enabled:false,autoStart:false}}}));
  const env={};for(const k of ['PATH','Path','SYSTEMROOT','SystemRoot','SystemDrive','TEMP','TMP','COMSPEC','APPDATA','LOCALAPPDATA','PROGRAMFILES','USERPROFILE','HOME'])if(process.env[k])env[k]=process.env[k];
  let out='';app=spawn(process.execPath,['--no-warnings','server.js'],{cwd:repo,env:{...env,HOST:'127.0.0.1',PORT:String(appPort),NIMBUS_HTTPS_PORT:'0',NIMBUS_DATA:data,NIMBUS_CONFIG:config,NIMBUS_PASSWORD:'x'.repeat(40)},windowsHide:true,stdio:['ignore','pipe','pipe']});app.stdout.on('data',d=>out+=d);app.stderr.on('data',d=>out+=d);
  const base='http://127.0.0.1:'+appPort;for(let i=0;;i++){try{if((await fetch(base+'/health')).ok)break;}catch{}if(i>200||app.exitCode!==null)throw new Error('server: '+out.slice(-1500));await sleep(100);}
  const admin=fs.readFileSync(path.join(data,'admin.token'),'utf8').trim(),api=async(method,route,body)=>{const r=await fetch(base+route,{method,headers:{'content-type':'application/json','x-nimbus-admin':admin},body:body&&JSON.stringify(body)});const v=await r.json();if(!r.ok)throw new Error(route+' '+r.status+' '+JSON.stringify(v));return v;};
  const root=await api('POST','/api/templates/orchestrator/add',{}),made=await api('POST','/api/bots',{name:'Maker',role:'Makes files'});workerId=made.id;await api('PATCH','/api/bots/'+made.id,{tools:['read_file','write_file','list_files','run_checks'],parent_bot_id:root.id});
  outputRoot=path.join(data,'bots',String(made.id),'artifacts','w1').replaceAll('\\','/');check=path.join(shared,'check.test.mjs').replaceAll('\\','/');fs.writeFileSync(check,`import test from 'node:test';import fs from 'node:fs';test('result',()=>{JSON.parse(fs.readFileSync(${JSON.stringify(outputRoot+'/result.json')},'utf8'));});\n`);for(let i=0;i<30;i++)fs.writeFileSync(path.join(shared,'note'+i+'.txt'),'note '+i+' '+'text '.repeat(i+3));checkHash=createHash('sha256').update(fs.readFileSync(check)).digest('hex');
  await api('POST','/api/threads/bot:'+root.id+'/messages',{text:'Please get the result made.'});
  const {DatabaseSync}=await import('node:sqlite');db=new DatabaseSync(path.join(data,'nimbus.db'),{readOnly:true});let runs=[];
  for(let i=0;i<200;i++){runs=db.prepare('SELECT id,bot_id,status,last_error FROM runs ORDER BY id').all();if(runs[0]&&['done','error','paused','needs_review','stopped'].includes(runs[0].status))break;await sleep(200);}
  const why=JSON.stringify(runs)+' '+JSON.stringify(log.slice(-12)).slice(0,1500)+' '+db.prepare("SELECT name,substr(result,1,400) r FROM tool_calls ORDER BY rowid DESC LIMIT 4").all().map(x=>x.name+': '+x.r).join(' || ')+out.slice(-300);
  const child=runs.find(r=>r.bot_id===workerId);assert.equal(child?.status,'done',why);assert.equal(runs[0].status,'done',why);
  const review=log.find(x=>x.review)?.review;assert.match(review.needsYourReview,/nothing after 6 reads/);assert.equal(review.progress.requiredOutputs[0].exists,false);assert.ok(review.progress.recentActions.every(a=>a.startsWith('read_file')));
  assert.ok(log.filter(x=>x.read).length<=8,'corrected right away, long before the limit of 12: '+log.filter(x=>x.read).length);
  assert.equal(db.prepare("SELECT count(*) n FROM task_events WHERE type='assignment.review_requested'").get().n,1);
  const refused=log.filter(x=>x.refused).map(x=>x.refused);assert.equal(refused.length,1,'asked to look once, then delivered');assert.equal(refused[0].sent,false);assert.deepEqual(refused[0].changedSinceYouLooked,['late.txt']);assert.deepEqual(refused[0].progress.changedFiles,['late.txt']);
  const thoughts=log.filter(x=>x.tool);assert.ok(thoughts.length>10);for(const x of thoughts)assert.equal(x.thought,'my reason for '+x.tool,'every step still knows why it was made');
});

test('another task that has ended is news once: not when it was collected already, but when it was only looked at',()=>{
  const db=new Db(':memory:'),q=sql=>db.prepare(sql),at=1000;db.exec(`CREATE TABLE bots(id INTEGER,name TEXT);INSERT INTO bots VALUES(5,'QA');CREATE TABLE runs(id INTEGER,bot_id INTEGER,parent_run INTEGER,status TEXT,ended_at INTEGER);CREATE TABLE tool_calls(run_id INTEGER,name TEXT,state TEXT,args TEXT,result TEXT)`);
  for(const [id,status,end] of [[2,'running',null],[3,'done',at],[4,'error',at+5],[5,'done',at-1],[6,'waiting_local',null],[7,'done',at+9]])q('INSERT INTO runs VALUES(?,5,1,?,?)').run(id,status,end);
  const news=()=>endedMeanwhile(q,1,2,at).map(x=>x.runId),look=(id,status)=>q("INSERT INTO tool_calls VALUES(1,'worker_result','done',?,?)").run(JSON.stringify({runId:id}),JSON.stringify({id,status}));
  assert.deepEqual(news(),[3,4,7]);look(3,'done');look('4','error');look(7,'waiting_local');assert.deepEqual(news(),[7]);
  q("INSERT INTO tool_calls VALUES(1,'worker_result','done','broken','broken')").run();assert.deepEqual(news(),[7]);
});
for(const how of ['an orderly restart','a power cut','the end of another task'])test('end to end: after '+how+' while the coordinator waits, '+(how.startsWith('the end')?'it hears of it at once':'both tasks go on by themselves'),{timeout:120000},async t=>{
  let app,model,db;const stop=async()=>{if(app&&app.exitCode===null){app.kill();await new Promise(r=>app.once('exit',r));}};t.after(async()=>{db?.close();await stop();model?.closeAllConnections();model?.close();});
  const repo=fileURLToPath(new URL('..',import.meta.url)),dir=temp(t,'nimbus-wait-'),data=path.join(dir,'data');fs.mkdirSync(data,{recursive:true});
  const port=()=>new Promise(r=>{const s=http.createServer().listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});});let modelPort,appPort,workerId,hold=true;
  const call=(name,args)=>({tool_calls:[{index:0,id:'c'+Math.random().toString(36).slice(2,9),type:'function',function:{name,arguments:JSON.stringify(args)}}]});
  const last=(messages,name)=>{const ids=new Set(messages.flatMap(m=>m.tool_calls||[]).filter(c=>c.function.name===name).map(c=>c.id));const found=messages.filter(m=>m.role==='tool'&&ids.has(m.tool_call_id)).at(-1);try{return found&&JSON.parse(found.content);}catch{return null;}};
  model=http.createServer(async(req,res)=>{let raw='';for await(const c of req)raw+=c;const json=v=>{res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(v));};
    if(req.url==='/v1/models')return json({data:[{id:'m',loaded:true,context_length:131072}]});if(req.url==='/v1/status')return json({active_model:'m',loaded:['m'],context_length:131072});if(req.url==='/api/health')return json({status:'ok'});if(req.url!=='/v1/chat/completions'){res.writeHead(404);return res.end('{}');}
    const {messages}=JSON.parse(raw),isWorker=JSON.stringify(messages).includes('Task from ');let delta;
    if(isWorker){while(hold&&!res.destroyed)await sleep(50);delta={content:'WORKER_ANSWER'};}else{const asked=last(messages,'ask_worker'),result=last(messages,'worker_result');delta=!asked?.runId?call('ask_worker',{to:String(workerId),executionScope:'conversation',task:'Say something'}):result?.status==='done'?{content:'GOT '+result.reply}:call('worker_result',{runId:asked.runId});}
    if(res.destroyed)return;res.writeHead(200,{'content-type':'text/event-stream'});res.write('data: '+JSON.stringify({model:'m',choices:[{index:0,delta}]})+'\n\n');res.write('data: '+JSON.stringify({choices:[{index:0,delta:{},finish_reason:delta.tool_calls?'tool_calls':'stop'}],usage:{prompt_tokens:10,completion_tokens:5}})+'\n\n');res.end('data: [DONE]\n\n');});
  await new Promise(r=>model.listen(0,'127.0.0.1',r));modelPort=model.address().port;
  const config=path.join(dir,'config.json');fs.writeFileSync(config,JSON.stringify({cloud:{enabled:false},claude:{enabled:false},browser:{enabled:false},mcpServers:{},workers:{permissionMode:'all'},local:{enabled:true,external:true,baseUrl:`http://127.0.0.1:${modelPort}/v1`,healthUrl:`http://127.0.0.1:${modelPort}/api/health`,model:'m',approvedModels:['m'],contextTokens:131072,managed:{enabled:false,autoStart:false}}}));
  const env={};for(const k of ['PATH','Path','SYSTEMROOT','SystemRoot','SystemDrive','TEMP','TMP','COMSPEC','APPDATA','LOCALAPPDATA','PROGRAMFILES','USERPROFILE','HOME'])if(process.env[k])env[k]=process.env[k];let out='';
  const start=async(tries=0)=>{appPort=await port();app=spawn(process.execPath,['--no-warnings','server.js'],{cwd:repo,env:{...env,HOST:'127.0.0.1',PORT:String(appPort),NIMBUS_HTTPS_PORT:'0',NIMBUS_DATA:data,NIMBUS_CONFIG:config,NIMBUS_PASSWORD:'x'.repeat(40)},windowsHide:true,stdio:['ignore','pipe','pipe']});app.stdout.on('data',d=>out+=d);app.stderr.on('data',d=>out+=d);for(let i=0;;i++){try{if((await fetch('http://127.0.0.1:'+appPort+'/health')).ok)return;}catch{}if(app.exitCode!==null&&tries<3&&/EADDRINUSE/.test(out)){out='';return start(tries+1);}if(i>200||app.exitCode!==null)throw new Error('server: '+out.slice(-1200));await sleep(100);}};
  const api=async(method,route,body)=>{const r=await fetch('http://127.0.0.1:'+appPort+route,{method,headers:{'content-type':'application/json','x-nimbus-admin':fs.readFileSync(path.join(data,'admin.token'),'utf8').trim()},body:body&&JSON.stringify(body)});const v=await r.json();if(!r.ok)throw new Error(route+' '+r.status+' '+JSON.stringify(v));return v;};
  await start();const root=await api('POST','/api/templates/orchestrator/add',{}),made=await api('POST','/api/bots',{name:'Maker',role:'Answers'});workerId=made.id;await api('PATCH','/api/bots/'+made.id,{parent_bot_id:root.id});await api('POST','/api/threads/bot:'+root.id+'/messages',{text:'Please ask Maker.'});
  const {DatabaseSync}=await import('node:sqlite');db=new DatabaseSync(path.join(data,'nimbus.db'),{readOnly:true});const until=async(what,check)=>{for(let i=0;i<200;i++){if(check())return;await sleep(100);}throw new Error('waited for '+what+' '+JSON.stringify(db.prepare('SELECT id,status,last_error FROM runs').all())+out.slice(-300));};
  await until('the wait',()=>db.prepare("SELECT 1 FROM tool_calls WHERE name='worker_result' AND state='running'").get()&&db.prepare('SELECT status FROM runs WHERE id=2').get()?.status==='waiting_local');
  if(how==='the end of another task'){
    const write=new DatabaseSync(path.join(data,'nimbus.db'));write.exec('PRAGMA busy_timeout=5000');
    write.prepare("INSERT INTO runs(bot_id,thread,prompt,status,source,parent_run,ended_at) VALUES(?,'bot:1','x','done','x',1,unixepoch()-60)").run(workerId);const heard=()=>db.prepare("SELECT result FROM tool_calls WHERE run_id=1 AND name='worker_result' AND state='done'").all().map(x=>JSON.parse(x.result)).filter(x=>x.alsoEnded);
    await sleep(2500);assert.equal(heard().length,0,'what ended before the wait is not news');
    write.prepare("INSERT INTO runs(bot_id,thread,prompt,status,source,parent_run,ended_at) VALUES(?,'bot:1','x','done','x',1,unixepoch())").run(workerId);write.close();
    await until('the news',()=>heard().length>0);assert.deepEqual(heard()[0].alsoEnded,[{runId:4,worker:'Maker',status:'done'}]);assert.match(heard()[0].note,/#4\. Collect it with worker_result[\s\S]*wait for #2 again/);
    hold=false;await until('the end',()=>db.prepare('SELECT status FROM runs WHERE id=1').get().status==='done');assert.equal(heard().length,1,'said once');return;
  }
  if(how==='a power cut')await stop();else{
    await api('POST','/api/admin/shutdown',{});await new Promise(r=>app.exitCode!==null?r():app.once('exit',r));
    assert.deepEqual(db.prepare('SELECT id,status FROM runs ORDER BY id').all().map(r=>r.id+' '+r.status),['1 interrupted','2 interrupted']);assert.equal(db.prepare("SELECT count(*) n FROM tool_calls WHERE state IN ('running','uncertain')").get().n,0);
  }
  hold=false;await start(); // Nobody presses resume.
  await until('both tasks',()=>db.prepare("SELECT count(*) n FROM runs WHERE status='done'").get().n===2);assert.equal(db.prepare("SELECT body FROM messages WHERE run_id=1 AND kind='text' ORDER BY id DESC LIMIT 1").get().body,'GOT WORKER_ANSWER');
});
