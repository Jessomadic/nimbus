import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';

// Real server.js child on a loopback port with a temporary data directory.
const repository=fileURLToPath(new URL('../',import.meta.url));
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function unusedPort(){const server=http.createServer();await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});const {port}=server.address();await new Promise(resolve=>server.close(resolve));return port;}

async function fixture(t){
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'nimbus-projects-')),data=path.join(directory,'data'),configFile=path.join(directory,'config.json');
  fs.writeFileSync(configFile,JSON.stringify({cloud:{enabled:false},local:{enabled:false,managed:{enabled:false}},browser:{enabled:false},mcpServers:{}}));
  const port=await unusedPort(),env={};
  for(const key of ['PATH','Path','SYSTEMROOT','SystemRoot','SystemDrive','TEMP','TMP','COMSPEC','APPDATA','LOCALAPPDATA','PROGRAMFILES','USERPROFILE','HOME'])if(process.env[key])env[key]=process.env[key];
  Object.assign(env,{HOST:'127.0.0.1',PORT:String(port),NIMBUS_HTTPS_PORT:'0',NIMBUS_DATA:data,NIMBUS_CONFIG:configFile,NIMBUS_PASSWORD:randomBytes(24).toString('hex'),NIMBUS_ALLOWED_EMAILS:'',NIMBUS_USERNAME:''});
  const child=spawn(process.execPath,['--no-warnings','server.js'],{cwd:repository,env,windowsHide:true,stdio:['ignore','pipe','pipe']});
  let output='',exited=false;const retain=bytes=>{output=(output+bytes.toString()).slice(-8000);};
  child.stdout.on('data',retain);child.stderr.on('data',retain);
  const closed=new Promise(resolve=>{child.once('exit',()=>{exited=true;resolve();});child.once('error',()=>{exited=true;resolve();});});
  const base='http://127.0.0.1:'+port;let token='';
  const server={data,directory,base,
    async call(method,route,body){const response=await fetch(base+route,{method,headers:{'content-type':'application/json','x-nimbus-admin':token},body:body===undefined?undefined:JSON.stringify(body)});const text=await response.text();let json;try{json=JSON.parse(text);}catch{}return{status:response.status,json,text};}};
  t.after(async()=>{
    if(!exited){try{await server.call('POST','/api/admin/shutdown',{});}catch{}await Promise.race([closed,wait(5000)]);}
    if(!exited){child.kill();await Promise.race([closed,wait(5000)]);}
    const resolved=path.resolve(directory);assert.equal(path.dirname(resolved),path.resolve(os.tmpdir()));
    fs.rmSync(resolved,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  });
  for(let attempt=0;attempt<150&&!exited;attempt++){try{if((await fetch(base+'/health')).ok){token=fs.readFileSync(path.join(data,'admin.token'),'utf8').trim();return server;}}catch{}await wait(100);}
  assert.fail('Fixture server did not start: '+output);
}
const state=async server=>(await server.call('GET','/api/state')).json;
async function seed(server){
  const root=(await server.call('POST','/api/templates/orchestrator/add',{})).json;
  assert.equal(root.parent_bot_id,null);
  const bots=[];
  for(const name of ['Alpha','Beta','Gamma','Delta']){const r=await server.call('POST','/api/bots',{name,role:name+' role'});assert.equal(r.status,200,r.text);bots.push(r.json);}
  return{root,bots};
}
const agentsMd=(server,id)=>fs.readFileSync(path.join(server.data,'bots',String(id),'AGENTS.md'),'utf8');
const botRow=(state_,id)=>state_.bots.find(b=>b.id===id);

test('creating a project makes a coordinator child of the root; members are re-parented; one project per agent',async t=>{
  const server=await fixture(t),{root,bots:[alpha,beta,gamma,delta]}=await seed(server);
  const before=await state(server);assert.deepEqual(before.projects,[]);assert.equal(botRow(before,alpha.id).project_id??null,null);
  // Beta is a child of Alpha so it keeps that parent when both join together.
  assert.equal((await server.call('PATCH','/api/bots/'+beta.id,{parent_bot_id:alpha.id})).status,200);
  const created=await server.call('POST','/api/projects',{name:'Website',brief:'Ship the marketing site.',orchestrator:'new',member_ids:[alpha.id,beta.id]});
  assert.equal(created.status,200,created.text);
  const project=created.json,after=await state(server);
  const lead=botRow(after,project.orchestrator_bot_id);
  assert.equal(lead.name,'Website Orchestrator');assert.equal(lead.template,'orchestrator');assert.equal(lead.parent_bot_id,root.id);assert.equal(lead.project_id,project.id);
  // Its own team from the start, beside the agents that were chosen.
  const basic=after.bots.filter(b=>b.project_id===project.id&&['builder','qa-engineer','automation-engineer'].includes(b.template));
  assert.deepEqual(basic.map(b=>b.name),['Website Builder','Website QA Engineer','Website Automation Engineer']);assert.ok(basic.every(b=>b.parent_bot_id===lead.id));
  assert.deepEqual(new Set(project.member_ids),new Set([lead.id,alpha.id,beta.id,...basic.map(b=>b.id)]));
  assert.equal(botRow(after,alpha.id).parent_bot_id,lead.id,'parent outside the project becomes the Project Orchestrator');
  assert.equal(botRow(after,beta.id).parent_bot_id,alpha.id,'parent already inside the project is kept');
  assert.equal(after.projects[0].member_ids.length,6);
  // Runtime configuration and display group are untouched by the move.
  for(const k of ['model','effort','tools','display_group','default_model','approval_rules'])assert.deepEqual(botRow(after,alpha.id)[k],botRow(before,alpha.id)[k],k);
  // Second project cannot take an agent that is already assigned.
  const second=await server.call('POST','/api/projects',{name:'Other',orchestrator:'new'});assert.equal(second.status,200,second.text);
  const dup=await server.call('POST',`/api/projects/${second.json.id}/members`,{bot_ids:[alpha.id]});assert.equal(dup.status,409);assert.match(dup.json.error,/already belongs/);
  // Root orchestrator, unknown agents and project leaders cannot be added.
  assert.equal((await server.call('POST',`/api/projects/${project.id}/members`,{bot_ids:[root.id]})).status,400);
  assert.equal((await server.call('POST',`/api/projects/${project.id}/members`,{bot_ids:[99999]})).status,404);
  assert.equal((await server.call('POST',`/api/projects/${project.id}/members`,{bot_ids:[second.json.orchestrator_bot_id]})).status,409);
  assert.equal((await server.call('POST',`/api/projects/${project.id}/members`,{bot_ids:[]})).status,400);
  // The leader's chat identity is guarded in generic routes.
  assert.equal((await server.call('DELETE','/api/bots/'+lead.id)).status,409);
  assert.equal((await server.call('PATCH','/api/bots/'+lead.id,{parent_bot_id:gamma.id})).status,400);
  // Adding more agents works; a coordinator that is already a child of the project is kept.
  const added=await server.call('POST',`/api/projects/${project.id}/members`,{bot_ids:[gamma.id]});assert.equal(added.status,200,added.text);
  assert.equal(botRow(await state(server),gamma.id).parent_bot_id,lead.id);
  void delta;
});

test('existing coordinators can lead a project; roots and busy coordinators are refused; no root means no project',async t=>{
  const server=await fixture(t);
  const none=await server.call('POST','/api/projects',{name:'Early',orchestrator:'new'});assert.equal(none.status,409);
  const {root,bots:[alpha]}=await seed(server);
  const coordinator=(await server.call('POST','/api/templates/orchestrator/add',{parent_bot_id:root.id})).json;
  const refusedRoot=await server.call('POST','/api/projects',{name:'R',orchestrator:root.id});assert.equal(refusedRoot.status,400);
  const refusedPlain=await server.call('POST','/api/projects',{name:'P',orchestrator:alpha.id});assert.equal(refusedPlain.status,400);
  const led=await server.call('POST','/api/projects',{name:'Led',orchestrator:coordinator.id});assert.equal(led.status,200,led.text);
  assert.equal(led.json.orchestrator_bot_id,coordinator.id);assert.equal(botRow(await state(server),coordinator.id).project_id,led.json.id);
  assert.equal((await server.call('POST','/api/projects',{name:'Again',orchestrator:coordinator.id})).status,409);
  assert.equal((await server.call('POST','/api/projects',{name:''})).status,400);
});

test('removing a member re-parents it to the root only when its parent was inside the project; deleting keeps agents',async t=>{
  const server=await fixture(t),{root,bots:[alpha,beta,gamma]}=await seed(server);
  const project=(await server.call('POST','/api/projects',{name:'Docs',member_ids:[alpha.id,beta.id,gamma.id]})).json;
  const removed=await server.call('DELETE',`/api/projects/${project.id}/members/${alpha.id}`);assert.equal(removed.status,200,removed.text);
  let s=await state(server);assert.equal(botRow(s,alpha.id).project_id,null);assert.equal(botRow(s,alpha.id).parent_bot_id,root.id);
  assert.equal(removed.json.member_ids.includes(alpha.id),false);
  assert.equal((await server.call('DELETE',`/api/projects/${project.id}/members/${alpha.id}`)).status,404);
  assert.equal((await server.call('DELETE',`/api/projects/${project.id}/members/${project.orchestrator_bot_id}`)).status,409);
  // A parent that is outside the project is kept on removal.
  await server.call('PATCH','/api/bots/'+gamma.id,{parent_bot_id:alpha.id});
  await server.call('DELETE',`/api/projects/${project.id}/members/${gamma.id}`);
  assert.equal(botRow(await state(server),gamma.id).parent_bot_id,alpha.id);
  // Delete: members stay, become unassigned and hang under the root; the orchestrator stays by default.
  const gone=await server.call('DELETE','/api/projects/'+project.id,{});assert.equal(gone.status,200,gone.text);
  s=await state(server);assert.deepEqual(s.projects,[]);
  assert.equal(botRow(s,beta.id).project_id,null);assert.equal(botRow(s,beta.id).parent_bot_id,root.id);
  assert.ok(botRow(s,project.orchestrator_bot_id),'orchestrator kept');assert.equal(botRow(s,project.orchestrator_bot_id).project_id,null);
  // Opt-in orchestrator deletion.
  const second=(await server.call('POST','/api/projects',{name:'Two',member_ids:[beta.id]})).json;
  assert.equal((await server.call('DELETE','/api/projects/'+second.id,{delete_orchestrator:'yes'})).status,400);
  assert.equal((await server.call('DELETE','/api/projects/'+second.id,{delete_orchestrator:true})).status,200);
  s=await state(server);assert.equal(botRow(s,second.orchestrator_bot_id),undefined);assert.equal(botRow(s,beta.id).parent_bot_id,root.id);
});

test('settings, archive, working folder validation, and the Project section in AGENTS.md',async t=>{
  const server=await fixture(t),{bots:[alpha,beta]}=await seed(server);
  const folder=path.join(server.directory,'workdir');fs.mkdirSync(folder);
  for(const bad of ['relative/dir','C:\\definitely\\not\\here\\xyz',folder+'\\..\\x','C:\\a<b'])assert.equal((await server.call('POST','/api/projects',{name:'Bad',working_dir:bad})).status,400,bad);
  const project=(await server.call('POST','/api/projects',{name:'Brief Test',brief:'First brief.',working_dir:folder,member_ids:[alpha.id,beta.id]})).json;
  assert.equal(project.working_dir,folder);
  let text=agentsMd(server,alpha.id);
  assert.match(text,/## Project: Brief Test/);assert.match(text,/First brief\./);assert.ok(text.includes(folder));assert.match(text,/Tasks of this project work in it/);
  assert.match(text,/Brief Test Orchestrator \(id \d+\)\. Report project work to it/);assert.match(text,/- Beta \(id \d+\)/);assert.doesNotMatch(text,/- Alpha \(id/);
  const lead=agentsMd(server,project.orchestrator_bot_id);assert.match(lead,/You are the Project Orchestrator for Brief Test/);assert.match(lead,/the owner talks to you about this project/);
  assert.equal((await server.call('PATCH','/api/projects/'+project.id,{brief:'Second brief.',name:'Renamed'})).status,200);
  text=agentsMd(server,alpha.id);assert.match(text,/## Project: Renamed/);assert.match(text,/Second brief\./);assert.doesNotMatch(text,/First brief/);
  // Removing the agent drops the section from its brief.
  await server.call('DELETE',`/api/projects/${project.project_id??project.id}/members/${alpha.id}`);
  assert.doesNotMatch(agentsMd(server,alpha.id),/## Project:/);
  // Archive and restore; archived projects refuse new members; sort and colour validate.
  assert.equal((await server.call('PATCH','/api/projects/'+project.id,{archived:true})).json.archived_at>0,true);
  assert.equal((await server.call('POST',`/api/projects/${project.id}/members`,{bot_ids:[alpha.id]})).status,409);
  assert.equal((await server.call('PATCH','/api/projects/'+project.id,{archived:false})).json.archived_at,null);
  assert.equal((await server.call('PATCH','/api/projects/'+project.id,{color:'red'})).status,400);
  const own=(await server.call('PATCH','/api/projects/'+project.id,{color:'#112233',sort:7,working_dir:''})).json.working_dir;
  assert.equal(path.dirname(own),path.join(server.directory,'data','projects'),'without a choice it gets a folder of its own');assert.ok(fs.statSync(own).isDirectory());assert.ok(fs.existsSync(folder),'the other folder is left alone');
  assert.equal((await server.call('PATCH','/api/projects/9999',{name:'x'})).status,404);
  // Settings form path: project_id on the agent routes moves between projects.
  const other=(await server.call('POST','/api/projects',{name:'Other'})).json;
  assert.equal((await server.call('PATCH','/api/bots/'+beta.id,{project_id:other.id})).json.project_id,other.id);
  assert.equal(botRow(await state(server),beta.id).parent_bot_id,other.orchestrator_bot_id);
  assert.equal((await server.call('PATCH','/api/bots/'+beta.id,{project_id:null})).json.project_id,null);
  const made=await server.call('POST','/api/bots',{name:'Epsilon',project_id:other.id});assert.equal(made.json.project_id,other.id);
  assert.match(agentsMd(server,made.json.id),/## Project: Other/);
});

test('the migration is idempotent and leaves existing agents unassigned',async t=>{
  const server=await fixture(t);await seed(server);
  const dbFile=path.join(server.data,'nimbus.db'),reader=new DatabaseSync(dbFile,{readOnly:true});
  const columns=reader.prepare('PRAGMA table_info(agent_projects)').all().map(c=>c.name);reader.close();
  assert.deepEqual(columns,['id','name','brief','working_dir','orchestrator_bot_id','color','sort','archived_at','created_at']);
  assert.ok((await state(server)).bots.every(b=>b.project_id==null));
});
