import {isChatKey} from './chat-key.js';
import {ensureCompletionSchema,bindCompletion,validateDispatch} from './completion-binding.js';
// Building a tool for Nimbus is no work of the project that asked for it.
const NO_PROJECT=new Set(['tool-development','tool-development-investigation','host-branch-successor']);
// A task belongs to the project it was given out in, otherwise to the project of its agent, and keeps the folder of it.
function joinProject(db,id,botId,parentRun,source){
 if(NO_PROJECT.has(source))return;
 try{
  const from=parentRun?db.prepare('SELECT project_id,work_folder FROM runs WHERE id=?').get(parentRun):null;
  const found=from?.project_id?from:db.prepare('SELECT p.id AS project_id,p.working_dir AS work_folder FROM bots b JOIN agent_projects p ON p.id=b.project_id WHERE b.id=?').get(botId);
  if(found)db.prepare('UPDATE runs SET project_id=?,work_folder=? WHERE id=?').run(found.project_id,found.work_folder||null,id);
 }catch(error){if(!/no such (table|column)/.test(error.message))throw error;} // a database without projects
}
// Shared synchronous insertion. Caller owns transaction and post-commit enqueue.
export function insertQueuedRun(db,{botId,thread,prompt,depth=0,source='user',parentRun=null,quiet=false,originMessageId=null,originRequestId=null,completionDescriptor,completionOwnedRoot,delegationScope,maxActions=null},sanitize=x=>x){
 ensureCompletionSchema(db);
 const contract=completionDescriptor===undefined?null:validateDispatch(db,parentRun,completionDescriptor,completionOwnedRoot);
 if(delegationScope!==undefined&&!['conversation','execution'].includes(delegationScope))throw new Error('Invalid delegated execution scope');
 const scope=delegationScope??(contract?'execution':'legacy');
 if(scope==='execution'&&!contract||scope==='conversation'&&contract)throw new Error('Delegation scope and completion descriptor disagree');
 if(scope==='conversation'){
  const parent=db.prepare('SELECT status FROM runs WHERE id=?').get(parentRun);
  if(!parent||!['running','routing'].includes(parent.status))throw new Error('Conversation dispatch needs its active parent');
 }
 db.exec('SAVEPOINT completion_insert');try{
 botId=Number(botId);
 if(!Number.isSafeInteger(botId)||!db.prepare('SELECT id FROM bots WHERE id=?').get(botId))throw new Error('Unknown worker');
 if(!isChatKey(thread)||!String(prompt).trim())throw new Error('A valid thread and task are required');
 // A thread belongs to one agent; nobody else works in it.
 if(thread.startsWith('t:')&&db.prepare('SELECT bot_id FROM threads WHERE id=?').get(Number(thread.slice(2)))?.bot_id!==botId)throw new Error('This thread belongs to another agent or no longer exists');
 if(parentRun){const parent=db.prepare('SELECT origin_message_id,origin_request_id FROM runs WHERE id=?').get(parentRun);originMessageId??=parent?.origin_message_id;originRequestId??=parent?.origin_request_id;}
 const id=Number(db.prepare('INSERT INTO runs (bot_id,thread,prompt,status,parent_run,source,quiet,depth,origin_message_id,origin_request_id,completion_required,delegation_scope,max_actions) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)').run(botId,thread,sanitize(prompt),'queued',parentRun,source,quiet?1:0,depth,originMessageId??null,originRequestId??null,contract?1:0,scope,maxActions).lastInsertRowid);
 joinProject(db,id,botId,parentRun,source);
 if(contract)bindCompletion(db,id,parentRun,contract);
 db.exec('RELEASE completion_insert');return id;
 }catch(e){db.exec('ROLLBACK TO completion_insert');db.exec('RELEASE completion_insert');throw e;}
}
