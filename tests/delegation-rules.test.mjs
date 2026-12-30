import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {projectConflict,folderInWork,alreadyDone,activeChildren,alternativeWorkers,collectable,writeTargets,pinnedByActiveTask,providerOff,agentSettings} from '../runtime/delegation-rules.js';

function fixture(){
  const db=new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE agent_projects(id INTEGER PRIMARY KEY,name TEXT);CREATE TABLE bots(id INTEGER PRIMARY KEY,name TEXT,project_id INTEGER);
    CREATE TABLE runs(id INTEGER PRIMARY KEY,bot_id INTEGER,parent_run INTEGER,status TEXT);CREATE TABLE required_completion_bindings(run INTEGER,binding TEXT);`);
  db.exec(`INSERT INTO agent_projects VALUES(1,'Self Improvement'),(2,'Backups');
    INSERT INTO bots VALUES(22,'Orchestrator',NULL),(2,'Builder',1),(4,'Architect',1),(5,'QA Engineer',2),(1,'Researcher',NULL);`);
  return {db,query:sql=>db.prepare(sql)};
}
// Owner's rule: once a task's work is in a project, every further delegation in that task
// stays in that project. Agents with no project can be used by any task.
test('once a task has work in one project it cannot delegate into another',()=>{
  const {db,query}=fixture();
  db.exec("INSERT INTO runs VALUES(100,22,NULL,'running'),(101,2,100,'done')");
  const conflict=projectConflict(query,100,5);
  assert.deepEqual(conflict,{project:'Self Improvement',projectId:1,targetProject:'Backups'});
  assert.equal(projectConflict(query,100,4),null,'same project is fine');
  assert.equal(projectConflict(query,100,1),null,'an agent with no project is shared');
});
test('a nested task inherits its whole task tree project, and a fresh task may start in any project',()=>{
  const {db,query}=fixture();
  db.exec("INSERT INTO runs VALUES(200,22,NULL,'running'),(201,2,200,'running'),(202,1,201,'running')");
  assert.deepEqual(projectConflict(query,202,5),{project:'Self Improvement',projectId:1,targetProject:'Backups'},'the researcher two levels down is still in a Self Improvement task');
  db.exec("INSERT INTO runs VALUES(300,22,NULL,'running')");
  assert.equal(projectConflict(query,300,5),null);
});
test('a refusal names who can do the same work inside the rule, and never a builder as reviewer',()=>{
  const db=new DatabaseSync(':memory:'),query=sql=>db.prepare(sql),qa=JSON.stringify(['read_file','run_checks','shell','log_read','browser']);
  db.exec(`CREATE TABLE agent_projects(id INTEGER PRIMARY KEY,name TEXT);INSERT INTO agent_projects VALUES(1,'Self Improvement'),(2,'Backups');CREATE TABLE bots(id INTEGER PRIMARY KEY,name TEXT,template TEXT,tools TEXT,project_id INTEGER);`);
  const add=(id,name,template,tools,project)=>query('INSERT INTO bots VALUES(?,?,?,?,?)').run(id,name,template,tools,project);
  add(5,'QA Engineer','qa-engineer',qa,2);add(6,'Other Backups QA','qa-engineer',qa,2);add(2,'Builder','builder',qa,1);add(22,'Orchestrator','orchestrator',qa,null);add(45,'Lumos',null,qa,null);
  add(31,'Free Reviewer','reviewer',JSON.stringify(['read_file','run_checks','shell','browser']),null);add(30,'Free QA','qa-engineer',qa,null);add(1,'Researcher','researcher',JSON.stringify(['browser']),null);
  assert.deepEqual(alternativeWorkers(query,1,5),[{id:30,name:'Free QA',role:'qa-engineer',project:null},{id:31,name:'Free Reviewer',role:'reviewer',project:null}]);
});
// An Orchestrator task that ended before its delegated work finished left the result
// stranded: only the delegating run could collect it.
test('a worker may collect finished work that its own earlier, ended task delegated',()=>{
  assert.equal(collectable({child:{id:9,parent_run:5,status:'running'},parent:{id:5,bot_id:22,status:'running'},runId:5,botId:22}),'own');
  assert.equal(collectable({child:{id:9,parent_run:4,status:'done'},parent:{id:4,bot_id:22,status:'done'},runId:5,botId:22}),'orphan');
  assert.equal(collectable({child:{id:9,parent_run:4,status:'running'},parent:{id:4,bot_id:22,status:'done'},runId:5,botId:22}),null,'still running: it belongs to nobody yet');
  assert.equal(collectable({child:{id:9,parent_run:4,status:'done'},parent:{id:4,bot_id:22,status:'running'},runId:5,botId:22}),null,'its own task is still active');
  assert.equal(collectable({child:{id:9,parent_run:4,status:'done'},parent:{id:4,bot_id:7,status:'done'},runId:5,botId:22}),null,'another worker delegated it');
});
// A coordinator rewrote the build note and checker that a running task's check was pinned
// to, so that check could never pass again ("Evidence pin mismatch").
test('a file pinned by a running task check cannot be edited by another task',()=>{
  const {db,query}=fixture();const root=fs.mkdtempSync(path.join(os.tmpdir(),'nimbus-pins-'));
  const pinned=path.join(root,'shared','build','current.md');
  db.exec("INSERT INTO runs VALUES(400,22,NULL,'running'),(401,5,400,'running'),(402,5,400,'done')");
  db.prepare('INSERT INTO required_completion_bindings VALUES(401,?)').run(JSON.stringify({contract:{inputPins:[{path:pinned.replace(/\\/g,'/'),sha256:'x'}],sourcePins:[]}}));
  db.prepare('INSERT INTO required_completion_bindings VALUES(402,?)').run(JSON.stringify({contract:{inputPins:[{path:path.join(root,'old.md'),sha256:'x'}],sourcePins:[]}}));
  const targets=writeTargets('shared_note',{key:'build/current.md',content:'new'},{botDir:path.join(root,'bots','22'),sharedRoot:path.join(root,'shared')});
  assert.deepEqual(pinnedByActiveTask(query,400,targets),{run:401,path:pinned});
  assert.equal(pinnedByActiveTask(query,401,targets),null,'the pinning task itself is not blocked');
  assert.equal(pinnedByActiveTask(query,400,writeTargets('shared_note',{key:'build/current.md'},{botDir:root,sharedRoot:path.join(root,'shared')})),null,'reading is fine');
  assert.equal(pinnedByActiveTask(query,400,[path.join(root,'old.md')]),null,'a finished task no longer pins');
  assert.deepEqual(writeTargets('apply_patch',{edits:[{path:'a.js'},{path:'F:/x/b.js'}]},{botDir:'F:/bots/2',sharedRoot:'F:/s'}).map(p=>p.replace(/\\/g,'/')),['F:/bots/2/a.js','F:/x/b.js']);
});
// The owner turned Claude and ChatGPT off to stay local; a resumed task that kept its
// earlier cloud provider skipped the availability check and could still use it.
test('a folder that a running task still changes cannot be reviewed or changed by another one',()=>{
  const {db,query}=fixture(),root='F:/Nimbus/data/bots/2/artifacts/affirm-v5-1';
  db.exec("INSERT INTO runs VALUES(3162,22,NULL,'running'),(3176,2,3162,'waiting_local'),(3170,2,3162,'error')");
  db.prepare('INSERT INTO required_completion_bindings VALUES(?,?)').run(3176,JSON.stringify({contract:{outputRoot:'F:\\Nimbus\\data\\bots\\2\\artifacts\\affirm-v5-1'}}));
  db.prepare('INSERT INTO required_completion_bindings VALUES(?,?)').run(3170,JSON.stringify({contract:{outputRoot:'F:/Nimbus/data/old'}}));
  for(const text of ['Review the build in '+root+'.','BUILD (read-only): '+root+'/','see '+root+'/affirm_pay.py',JSON.stringify({inputPins:[{path:'F:\\Nimbus\\data\\bots\\2\\artifacts\\affirm-v5-1\\result.json'}]}),root.toUpperCase()+' is ready'])
    assert.deepEqual(folderInWork(query,3162,text)?.run,3176,text);
  for(const text of ['F:/Nimbus/data/bots/2/artifacts/affirm-v5 is the base',root+'0 is another one',root+'-copy',root+'.zip','F:/Nimbus/data/old','no folder at all'])assert.equal(folderInWork(query,3162,text),null,text);
  assert.equal(folderInWork(query,3176,root),null,'its own folder');assert.deepEqual(activeChildren(query,3162),[{runId:3176,worker:'Builder',status:'waiting_local'}]);
  db.exec("UPDATE runs SET status='done' WHERE id=3176");assert.equal(folderInWork(query,3162,root),null);assert.deepEqual(activeChildren(query,3162),[]);
});
test('a switched-off cloud provider is refused, local never is',()=>{
  const c={claude:{enabled:false},cloud:{enabled:false},local:{enabled:true}};
  assert.match(providerOff('claude-sonnet',c),/Claude is turned off/);
  assert.match(providerOff('sol',c),/ChatGPT is turned off/);
  assert.equal(providerOff('local',c),'');
  assert.equal(providerOff('claude-opus',{claude:{enabled:true},cloud:{enabled:false}}),'');
});
test('an assignment that is already completed is shown once with its result, and starts when it is sent again',()=>{
  const db=new DatabaseSync(':memory:'),query=sql=>db.prepare(sql);
  db.exec(`CREATE TABLE bots(id INTEGER PRIMARY KEY,name TEXT);INSERT INTO bots VALUES(22,'Orchestrator'),(2,'Builder'),(30,'QA');
    CREATE TABLE runs(id INTEGER PRIMARY KEY,bot_id INTEGER,parent_run INTEGER,status TEXT,ended_at INTEGER,prompt TEXT);CREATE TABLE required_completion_bindings(run INTEGER,binding TEXT);
    CREATE TABLE messages(id INTEGER PRIMARY KEY,run_id INTEGER,author TEXT,kind TEXT,body TEXT);CREATE TABLE tool_calls(run_id INTEGER,name TEXT,state TEXT,result TEXT);`);
  const contract=n=>({version:2,outputRoot:'F:/x',inputPins:[{path:'review-'+n+'.md',sha256:'a'}],outputs:['review-'+n+'.json']});
  const done=(id,bot,n,ended,status='done')=>{query('INSERT INTO runs VALUES(?,?,1,?,?,?)').run(id,bot,status,ended,'Task '+n);query('INSERT INTO required_completion_bindings VALUES(?,?)').run(id,JSON.stringify({contract:contract(n)}));query("INSERT INTO messages(run_id,author,kind,body) VALUES(?,?,'text',?)").run(id,String(bot),'Verdict of '+id+': approved');};
  done(10,30,'a',100);done(11,30,'b',200,'error');done(12,30,'c',300,'stopped');
  const seen=alreadyDone(query,1,contract('a'),'Task '+'a');
  assert.equal(seen.code,'already_completed');assert.equal(seen.completedRun,10);assert.match(seen.result,/Verdict of 10: approved/);assert.match(seen.error,/No other task of yours was completed after it/);
  for(const n of ['b','c','d'])assert.equal(alreadyDone(query,1,contract(n),'Task '+n),null,'not completed: '+n);
  assert.equal(alreadyDone(query,2,contract('a'),'Task '+'a'),null,'another task may look for itself');
  done(13,2,'build',400);assert.match(alreadyDone(query,1,contract('a'),'Task '+'a').error,/Completed after it: #13 \(Builder\)/);
  query("INSERT INTO tool_calls VALUES(1,'ask_worker','done',?)").run(JSON.stringify(seen));
  assert.equal(alreadyDone(query,1,contract('a'),'Task '+'a'),null,'asked again on purpose');
  assert.equal(alreadyDone(query,1,contract('a'),'Task a, but look at the new part'),null,'another text is another assignment');
  // The second round is a result of its own.
  done(14,30,'a',500);assert.equal(alreadyDone(query,1,contract('a'),'Task '+'a').completedRun,14);
});
test('only the agents on the list may use ChatGPT and Claude, whatever else the settings say',()=>{
  const c={cloud:{enabled:true,x:1},claude:{enabled:true,y:2},local:{enabled:true},routing:{cloudBotIds:[45]}},before=JSON.stringify(c);
  for(const id of [1,2,22,46,'2']){
    const own=agentSettings(id,c);
    for(const tier of ['sol','luna','terra'])assert.match(providerOff(tier,own),/ChatGPT is turned off/,id+' '+tier);
    for(const tier of ['claude-opus','claude-sonnet','claude-haiku'])assert.match(providerOff(tier,own),/Claude is turned off/,id+' '+tier);
    assert.equal(providerOff('local',own),'');assert.equal(own.cloud.x,1);assert.equal(own.claude.y,2);
  }
  for(const id of [45,'45'])for(const tier of ['sol','claude-sonnet','local'])assert.equal(providerOff(tier,agentSettings(id,c)),'',id+' '+tier);
  assert.equal(JSON.stringify(c),before,'the settings themselves stay as they are');
  // An empty list means nobody; without a list the switches of the providers decide.
  assert.match(providerOff('sol',agentSettings(45,{...c,routing:{cloudBotIds:[]}})),/turned off/);assert.equal(providerOff('sol',agentSettings(2,{...c,routing:{cloudBotIds:null}})),'');
  assert.match(providerOff('sol',agentSettings(45,{...c,cloud:{enabled:false}})),/turned off/,'being on the list does not switch a provider on');
});
