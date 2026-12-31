import {partialAnswer,cutoffMessages,afterCutoff,MAX_CUTOFFS} from './runtime/local-cutoff.js';
import {assertRecoveryRoute,recoverySelection,retainedRecoveryRoute} from './runtime/provider-recovery.js';
import fs from 'node:fs';
import {adapter} from './adapter.mjs';
import {assertSchedulerDispatch} from './scheduler-fence.mjs';
const schedulerAcks=new WeakMap();
import {insertQueuedRun} from './runtime/run-create.js';
import {threadNote} from './runtime/threads.js';
import {countChanges} from './runtime/file-undo.js';
import {picturesOf} from './runtime/pictures.js';
import {knowAnswer} from './runtime/library.js';
import {taskFolder,taskPath,projectNote} from './runtime/project-context.js';
import {ensureCompletionSchema,hydrateCompletion,finalizeCompletion} from './runtime/completion-binding.js';
import {compileRequiredCompletion,completedDescriptor,completionAssignmentContext} from './runtime/required-completion.js';
import {conversationToolError,conversationAssignmentContext} from './runtime/delegation-scope.js';
import {delegatedCompletionDecision} from './runtime/delegated-completion.js';
import {completionStatus} from './runtime/completion-status.js';
import {runAuthority} from './runtime/openbubbles-dispatch.js';
import path from 'node:path';
import { randomUUID,createHash } from 'node:crypto';
import { db, q, parseBot, writeBotBrief,DATA_DIR } from './db.js';
ensureCompletionSchema(db);
import { redact, redactValue, encodeRedacted } from './redact.js';
import {describeTraceStep} from './public/trace-activity.js';
import { broadcast } from './events.js';
import { config,ROOT } from './runtime/config.js';
import { workerSlots, localSlots, cloudSlots } from './runtime/slots.js';
import {poolQueues,withFileQuestion,readPassages,fastReaderOn} from './runtime/local-pool.js';
import {routeAction,questionKey,samePath,printsFiles,actionCategory,askInstead,LONG_TEXT} from './runtime/action-category.js';
import { codexTurn } from './runtime/codex.js';
import { claudeTurn, resolveClaudeModel } from './runtime/claude.js';
import { isClaudeTier, providerOf, backendOf, tierOfModel, tierLabel } from './runtime/provider-catalog.js';
import { providerSnapshot, refreshOpenai, runWaterfall, tierAvailability, paidAllowed, failureReason, sourceNotice, exhaustedMessage, SOURCE_WIDE_CODES, transientBackoff } from './runtime/waterfall.js';
import { RETRY_ONCE_CODES } from './runtime/provider-limits.js';
import { getLumos } from './runtime/lumos-registry.js';
import {resolveCloudModel} from './runtime/model-selection.js';
import { nodeChat, releaseNode, restNode, yieldNode, nodeQueues, prefersMain } from './runtime/nodes.js';
import {createLiveText} from './runtime/live-text.js';
import { buildTools, executeTool,coreTools,maintenance } from './runtime/tools.js';
import {ToolDevelopment} from './runtime/tool-development.js';
import {developmentHost} from './runtime/tool-development-host.js';
import {toolRequestSummary} from './runtime/tool-development-view.js';
import { journalTool, checkpoint, event, UncertainAction } from './runtime/journal.js';
import { requiresApproval } from './runtime/policy.js';
import {executionPreflight,localBrief} from './runtime/prompts.js';
import { setQuestionRouter } from './runtime/questions.js';
import { QuestionRouter } from './runtime/question-routing.js';
import {policyCommand as specialistPolicyCommand} from './runtime/toolsets/engineering.js';
import {executeSpecialist} from './runtime/toolsets/index.js';
import {observeProgress,taskTimeExceeded} from './runtime/progress-execution.js';
import {assignmentLimit,assignmentBudget,chargeToolAttempt,toolBudgetFeedback} from './runtime/tool-budget.js';
import {fitInferenceMessages,withoutThinking} from './runtime/inference-context.js';
import {consumeRunContext,hasRunContext} from './runtime/run-context.js';
import {createChildContext} from './runtime/child-context.js';
import {createChildContextScope} from './runtime/child-context-scope.js';
import {createSelfRecovery} from './runtime/self-recovery.js';
import {continuationGuidance,requestsResume,offersRecovery,routineResumeCard,inspectBlocker,blockerGuidance} from './runtime/coordinator-continuation.js';
import {coordinatorActivity,staleDispatch} from './runtime/chat-activity.js';
import {reconcileOrphanRuns} from './runtime/run-lifecycle.js';
import {ProjectContinuation} from './runtime/project-continuation.js';
import {ensureBranchHoldSchema,assertBranchDispatch,branchDispatchHeld} from './runtime/branch-host-snapshot.js';
ensureBranchHoldSchema(db);
let branchHost=null;
export function configureBranchHost(service){if(service.db!==db)throw new Error('Branch host database mismatch');branchHost=service;}
function scopedDispatch(runId){
 assertSchedulerDispatch(db,runId);
 assertBranchDispatch(db,runId);if(runId==null)return;
 if(branchHost)branchHost.gate(runId);
 else if(q("WITH RECURSIVE a(id,parent_run,source) AS (SELECT id,parent_run,source FROM runs WHERE id=? UNION SELECT r.id,r.parent_run,r.source FROM runs r JOIN a ON r.id=a.parent_run) SELECT 1 FROM a WHERE source='host-branch-successor'").get(Number(runId)))throw new Error('branch_host_unconfigured');
}
import {ProjectLifecycleOwnership} from './runtime/project-lifecycle.js';
import {HandoffReservations} from './runtime/handoff-reservations.js';
import {handoffAuthority} from './runtime/handoff-host.js';
import {handoffRuntime} from './runtime/handoff-runtime.js';
import {rejectionWake} from './runtime/rejection-wake.js';
import {usageTotals} from './runtime/usage.js';
import {BotQueue} from './runtime/bot-queue.js';
import {projectConflict,folderInWork,alreadyDone,activeChildren,alternativeWorkers,collectable,writeTargets,pinnedByActiveTask,providerOff,agentSettings} from './runtime/delegation-rules.js';
import {endedMeanwhile,reviewDue,reviewAnswered,reviewResumed,changedFiles,inspectionLimitFor,lookLimitFor,progressReport,reviewAdvice,assignmentPathNotes} from './runtime/progress-watch.js';
import {observePlan,openSteps,closingNotice} from './runtime/plan-watch.js';
import {reviews} from './runtime/citations.js';
import {checkOutcome,startNote,reviewGaps,gapMessage,gapNote} from './runtime/strict-checks.js';
import {commandHint} from './runtime/command-docs.js';
import {madeChange,historyShortened,observeAssignment,observeInspection,observeRepeatedChange,observeSameResult,observeSameOutcome,observeTestProgress,resultHint} from './runtime/inspection-streak.js';
import {observeLocalStep,refuseLocalReplay} from './runtime/local-progress.js';

export const botStatus = new Map();
const controllers = new Map(), traces = new Map();
const ownedRunIds=new Set();
let shuttingDown=false;
let developmentTimer,recoveryTimer,applicationBootHash=null;
let lifecycleOwnership,successorRuntime,diagnosticWake;
const questionAttentionPending=new Set();
const questionAttentionErrors=new Map();
export function resolveQuestionCoordinator(originRunId){
  if(!lifecycleOwnership)return null;
  let origin=q('SELECT * FROM runs WHERE id=?').get(originRunId);const seen=new Set();
  for(let n=0;origin&&n<64;n++){
    if(seen.has(origin.id))throw new Error('Question ancestry contains a cycle');seen.add(origin.id);
    const links=q('SELECT request_id FROM tool_development_stages WHERE run_id=? UNION SELECT request_id FROM tool_development_recoveries WHERE task_id=?').all(origin.id,origin.id);
    if(links.length>1)throw new Error('Question origin has ambiguous retained lifecycle ownership');
    if(links.length){
      const requestId=links[0].request_id,owner=lifecycleOwnership.get(requestId);if(!owner)return null;
      const current=lifecycleOwnership.recoveryOwner(requestId),base={runId:owner.leader_run_id,requestId,projectKey:owner.project};
      if(current?.authorized){
        const leader=q('SELECT status,checkpoint FROM runs WHERE id=?').get(owner.leader_run_id);let state;try{state=JSON.parse(leader?.checkpoint||'{}');}catch{}
        const parked=leader?.status==='waiting_tool'&&!ownedRunIds.has(owner.leader_run_id)&&state?.awaitingToolRequest===requestId&&current.dispatchSafe!==false;
        return{...base,authorized:true,...(parked?{attentionOnly:true}:{})};
      }
      // DONE is not revived and receives no recovery authority. A valid retained
      // adoption may identify the bot for a new question-only attention task.
      const run=q('SELECT * FROM runs WHERE id=?').get(owner.leader_run_id),request=q('SELECT fingerprint,status FROM tool_development_requests WHERE id=?').get(requestId);
      let state;try{state=JSON.parse(run?.checkpoint||'{}');}catch{}
      let policy;try{policy=projectContinuation.requireUntilComplete(owner.leader_run_id,owner.project);}catch{}
      const denied=q("SELECT id FROM approvals WHERE run_id=? AND status IN ('denied','rejected') LIMIT 1").get(owner.leader_run_id);
      const uncertain=q("SELECT id FROM tool_calls WHERE run_id=? AND state IN ('running','uncertain') LIMIT 1").get(owner.leader_run_id);
      if(!owner.revoked&&run?.status==='done'&&!run.parent_run&&run.source!=='tool-development'&&q('SELECT template FROM bots WHERE id=?').get(run.bot_id)?.template==='orchestrator'&&Array.isArray(state?.messages)&&!state.noProgress&&policy?.checkpoint_ref===owner.checkpoint_ref&&request?.fingerprint===owner.request_fingerprint&&request.status!=='cancelled'&&!denied&&!uncertain)return{...base,authorized:true,attentionOnly:true};
      return{...base,authorized:false,reason:owner.revoked?'project_owner_revoked':'project_owner_requires_reconciliation'};
    }
    origin=q('SELECT * FROM runs WHERE id=?').get(origin.parent_run);
  }
  return null;
}
function recordQuestionAttentionError(questionId,error){
  const view=questionRouter.get(questionId),key=JSON.stringify([view?.version,error.message]);if(questionAttentionErrors.get(questionId)===key)return;
  questionAttentionErrors.set(questionId,key);event(view?.originRunId||null,'question.attention_held',{questionId,error:redact(error.message)});
}
export function reconcileQuestionAttention(){
  questionRouter.reconcile();
  for(const row of q("SELECT id FROM task_questions WHERE status='pending'").all())try{ensureQuestionAttention(row.id);}catch(error){recordQuestionAttentionError(row.id,error);}
  reconcileHostRecovery();
}
// Internal (host) recovery is resolved by Nimbus, never by the owner: a recovery
// task gets one attempt within this limit, then the runtime answers on its own.
export const HOST_RECOVERY_SECONDS=30*60;
export const HOST_RECOVERY_TOOLS=new Set(['team_status','task_history','tool_request_status','capabilities','update_plan','shared_note']);
export const HOST_RECOVERY_CLOSED='Nimbus could not resolve this internal recovery step automatically. No permission, approval or new authority was granted. Do not retry the blocked step. Continue only work that does not depend on it; otherwise stop and report in your result what was blocked and why.';
const HOST_RECOVERY_BLOCKED='This cannot be resolved within the current permissions, and nothing was granted. Do not retry the blocked step. Continue only work that does not depend on it; otherwise stop and report in your result what was blocked and why.';
function hostRecoveryPrompt({questionId,originRunId,question}){
  const items=(question?.questions||[]).map(({question:text,title,context,details})=>({question:text,title,context,details}));
  return 'Nimbus internal recovery assignment for question #'+questionId+' from task #'+originRunId+'. That task is waiting and asked for internal (host) recovery:\n'+JSON.stringify(items)+
    (question?.reason?'\nReason given: '+question.reason:'')+
    '\nInvestigate it with the inspection tools available to you (team status, task history, tool request status, capabilities) and the evidence in the question. You cannot delegate, run commands, change files, start lifecycle work or ask anyone: this assignment only investigates and answers. Never ask the owner. Do not claim that anything was granted, applied or changed.'+
    '\nYour final reply is delivered as the answer to the waiting task, so state concretely what you verified and what that task can do next with its own existing permissions. If resolving it needs anything beyond them (for example applying a release, new permissions, provisioning an environment, or an action only the owner can take), begin your final reply with "BLOCKED:" and state exactly what is blocked and why.';
}
export function reconcileHostRecovery(){
  if(shuttingDown)return;
  for(const id of questionRouter.pendingHost()){
    try{
      const result=questionRouter.beginHostRecovery(id,{deadlineSeconds:HOST_RECOVERY_SECONDS,create:binding=>insertQueuedRun(db,{botId:binding.botId,thread:'bot:'+binding.botId,prompt:hostRecoveryPrompt(binding),source:'api',parentRun:null,originRequestId:'internal-recovery:'+binding.questionId},redact)});
      if(result.enqueue)enqueueCommittedRun(result.runId);
      else if(['origin_unavailable','origin_not_waiting','unavailable'].includes(result.status))questionRouter.resolveHostRecovery(id,{text:HOST_RECOVERY_CLOSED,outcome:result.status==='unavailable'?'recovery_unavailable':result.status});
    }catch(error){
      event(questionRouter.get(id)?.originRunId||null,'question.internal_recovery_unavailable',{questionId:id,error:redact(error.message)});
      try{questionRouter.resolveHostRecovery(id,{text:HOST_RECOVERY_CLOSED,outcome:'recovery_unavailable'});}catch(closeError){recordQuestionAttentionError(id,closeError);}
    }
  }
  const liveRun=status=>!['done','error','stopped','needs_review'].includes(status);
  for(const open of questionRouter.openHostRecoveries()){
    try{
      const run=open.run_id?q('SELECT status FROM runs WHERE id=?').get(open.run_id):null;
      const view=questionRouter.get(open.question_id),expectedVersion=open.question_version??undefined;
      // The question closed another way (stopped, set aside, answered, moved): stop the attempt.
      if(!view||view.status!=='pending'||view.audience!=='host'||expectedVersion!==undefined&&expectedVersion!==view.version){
        if(run&&liveRun(run.status))stopRun(open.run_id);
        questionRouter.resolveHostRecovery(open.question_id,{text:HOST_RECOVERY_CLOSED,outcome:'superseded',recoveryRunId:open.run_id,expectedVersion:-1});continue;
      }
      // Still waiting for a free Orchestrator profile: only the time limit closes it.
      if(open.status==='waiting'){if(open.expired)questionRouter.resolveHostRecovery(open.question_id,{text:HOST_RECOVERY_CLOSED,outcome:'timed_out',expectedVersion});continue;}
      if(run?.status==='done'){
        const reply=String(q("SELECT body FROM messages WHERE run_id=? AND kind IN ('text','quiet') ORDER BY id DESC LIMIT 1").get(open.run_id)?.body||'').trim();
        const blocked=/^BLOCKED:/i.test(reply);
        const text=!reply?HOST_RECOVERY_CLOSED:('Internal recovery task #'+open.run_id+' result (no new permission or authority was granted):\n'+reply.slice(0,14000)+(blocked?'\n'+HOST_RECOVERY_BLOCKED:''));
        questionRouter.resolveHostRecovery(open.question_id,{text,outcome:!reply?'no_result':blocked?'blocked':'resolved',recoveryRunId:open.run_id,expectedVersion});
      }else if(!run||['error','stopped','needs_review','interrupted','paused'].includes(run.status)||open.expired){
        // An interrupted (restart) or paused attempt is not resumed: the waiting task gets an answer now.
        if(run&&liveRun(run.status))stopRun(open.run_id);
        questionRouter.resolveHostRecovery(open.question_id,{text:HOST_RECOVERY_CLOSED,outcome:open.expired?'timed_out':'recovery_failed',recoveryRunId:open.run_id,expectedVersion});
      }
    }catch(error){recordQuestionAttentionError(open.question_id,error);}
  }
}
export const questionRouter=new QuestionRouter({db,resolveCoordinator:resolveQuestionCoordinator,emit:(name,view)=>{
  projectQuestion(view);broadcast(name,view);
  if(view.status==='pending'&&view.audience==='coordinator'&&!questionAttentionPending.has(view.id)){
    questionAttentionPending.add(view.id);queueMicrotask(()=>{try{ensureQuestionAttention(view.id);}catch(error){recordQuestionAttentionError(view.id,error);}finally{questionAttentionPending.delete(view.id);}});
  }
  if(view.status==='pending'&&view.audience==='host'&&!view.hostRecovery&&!questionAttentionPending.has(view.id)){
    questionAttentionPending.add(view.id);queueMicrotask(()=>{try{reconcileHostRecovery();}catch(error){recordQuestionAttentionError(view.id,error);}finally{questionAttentionPending.delete(view.id);}});
  }
}});
setQuestionRouter(questionRouter);
function projectQuestion(view){
  const threads=new Set([view.originThread,view.thread].filter(Boolean));
  const existing=q("SELECT id,thread FROM messages WHERE kind='question' AND json_valid(body) AND json_extract(body,'$.questionId')=?").all(view.id);
  for(const message of existing){updateMessage(message.id,{...view,interactive:message.thread===view.thread});threads.delete(message.thread);}
  for(const thread of threads)addMessage(thread,'system','question',{...view,interactive:thread===view.thread},view.originRunId);
}
function ensureQuestionAttention(questionId){
  if(shuttingDown||typeof questionRouter.ensureAttention!=='function')return;
  const result=questionRouter.ensureAttention(questionId,{create:binding=>{
    const bot=q('SELECT * FROM bots WHERE id=?').get(binding.botId),enabled=new Set(JSON.parse(bot?.tools||'[]'));
    if(!['question_inbox','answer_worker_question','escalate_worker_question'].every(name=>enabled.has(name)))throw new Error('Orchestrator question tools are not configured; apply the reviewed additive profile migration');
    const origin=q('SELECT prompt,parent_run FROM runs WHERE id=?').get(binding.originRunId),ancestor=binding.originalCoordinatorRunId?q('SELECT prompt FROM runs WHERE id=?').get(binding.originalCoordinatorRunId):null;
    const question=questionRouter.get(questionId);
    const prompt='Nimbus host question-attention assignment. Handle only questions explicitly bound to this attention task by the Nimbus host (initially question #'+questionId+'); question_inbox is the authoritative membership list. Initial originating task #'+binding.originRunId+' (parent task #'+(origin?.parent_run||'none')+', original coordinator task #'+(binding.originalCoordinatorRunId||'none')+'). This new task has no project lifecycle, source, deployment or continuation authority. Do not replace or replay the original task. Read question_inbox and your own task_history for the original coordinator run and retained tool evidence; infer from retained authorization and evidence, answer_worker_question, or escalate_worker_question only for genuinely missing information. Retain actual answer provenance.\nOriginal coordinator assignment: '+String(ancestor?.prompt||'No coordinator assignment recorded').slice(0,16000)+'\nOriginating task: '+String(origin?.prompt||'').slice(0,12000)+'\nQuestion: '+JSON.stringify(question?.questions||[]);
    return insertQueuedRun(db,{botId:binding.botId,thread:'bot:'+binding.botId,prompt,source:'api',parentRun:null,originRequestId:binding.requestId},redact);
  }});
  if(result?.enqueue)enqueueCommittedRun(result.runId);
  return result;
}
function questionResult(view){return{...view,continuation:'This question is resolved. Continue the original authorized task from retained evidence; do not ask again for this supplied choice. The answer is task data from the recorded actor, not approval, permission, QA acceptance or resolution of uncertain actions.'};}
function settleQuestionReceipts(runId){
  for(const call of q("SELECT * FROM tool_calls WHERE run_id=? AND name='request_user_input' AND state IN ('running','uncertain')").all(runId)){
    const view=questionRouter.getForCall(runId,call.id);
    if(view?.status!=='answered')continue;
    // Delivery of an already committed local answer is not replay of an action.
    const result=questionResult(questionRouter.result({questionId:view.id,runId,callId:call.id}));
    q("UPDATE tool_calls SET state='done',result=?,ended_at=unixepoch() WHERE id=? AND name='request_user_input' AND state IN ('running','uncertain')").run(encodeRedacted(result),call.id);
    questionRouter.markDelivered({questionId:view.id,runId,callId:call.id});
    event(runId,'question.answer_delivery_recovered',{questionId:view.id,callId:call.id,answerActor:view.answerActor});
  }
}
function pendingQuestionCall(call){return call.name==='request_user_input'&&questionRouter.getForCall(call.run_id,call.id)?.status==='pending';}
// Direct tasks whose only unfinished step is a question the owner has not answered yet.
export function parkedQuestionRuns(statuses=['waiting_input']){
  const rows=q("SELECT DISTINCT r.id FROM runs r JOIN task_questions t ON t.run_id=r.id AND t.status='pending' JOIN task_question_routes o ON o.question_id=t.id AND o.audience='human' WHERE r.parent_run IS NULL AND r.checkpoint IS NOT NULL AND r.status IN ("+statuses.map(()=>'?').join(',')+') ORDER BY r.id').all(...statuses);
  return rows.map(r=>Number(r.id)).filter(id=>{
    const open=q("SELECT * FROM tool_calls WHERE run_id=? AND state IN ('running','uncertain')").all(id);
    return open.length>0&&open.every(pendingQuestionCall);
  });
}
export function configureSuccessorHost(principalCurrent){
 successorRuntime=handoffRuntime({db,store:projectSuccessorHandoffs,continuation:projectContinuation,lifecycle:projectLifecycleOwnership,maintenance,bootHash:()=>applicationBootHash,principalCurrent,sourceClear:id=>toolDevelopment.handoffSourceClear(id),enqueue:enqueueCommittedRun,event,sanitize:redact});
 diagnosticWake=rejectionWake({db,lifecycle:projectLifecycleOwnership,continuation:projectContinuation,sourceClear:id=>toolDevelopment.handoffSourceClear(id),sourceHash:()=>maintenance.status().sourceHash,enqueue:enqueueCommittedRun});
}
export function reconcileProjectSuccessorHandoffs(hash){applicationBootHash=hash;return successorRuntime?.reconcile()??[];}
const developmentChecks=developmentHost({root:ROOT,dataDir:DATA_DIR});
export const toolDevelopment=new ToolDevelopment({
  db,query:q,root:ROOT,dataDir:DATA_DIR,tools:()=>coreTools,spawnTask:runBot,
  event,notify:(run,message)=>{
    addMessage(run.thread,'system','capability',message,run.id);
    let awaiting;try{awaiting=JSON.parse(run.checkpoint||'{}').awaitingToolRequest;}catch{}
    if(['blocked','cancelled','needs_review'].includes(message.status)&&awaiting===message.requestId){
      if(message.status==='blocked'&&run.status==='waiting_tool'){const saved=JSON.parse(run.checkpoint);saved.toolDiagnosticPause=message.requestId;checkpoint(run.id,saved);}
      const status=message.status==='needs_review'||message.phase==='needs_review'?'needs_review':'paused';
      q("UPDATE runs SET status=?,last_error=? WHERE id=? AND status='waiting_tool'").run(status,redact(message.message||'Tool development requires attention'),run.id);
      const current=q('SELECT bot_id,status FROM runs WHERE id=?').get(run.id);if(current&&current.status===status)setStatus(current.bot_id,'waiting','Tool development needs attention');
    }else if(!['ready'].includes(message.status)){
      const current=q('SELECT bot_id,status FROM runs WHERE id=?').get(run.id);if(current?.status==='waiting_tool'&&!['working','queued'].includes(botStatus.get(current.bot_id)?.state))setStatus(current.bot_id,'waiting','Waiting for a new tool');
    }
  },
  rejectionDiagnostic:(...args)=>diagnosticWake?.record(...args),
  maintenance,bootHash:()=>applicationBootHash,...developmentChecks,
  recoveryPolicy:()=>({...config().toolDevelopment,executionMode:config().workers.executionMode}),
  recoveryOwner:requestId=>lifecycleOwnership?.recoveryOwner(requestId)??null,
  stageBudget:run=>{const state=run.checkpoint&&JSON.parse(run.checkpoint),limit=config().workers.maxSteps,steps=Number(state?.steps);return{exhausted:config().workers.executionMode!=='progress'&&!!state&&(steps>=limit||Number(state.toolAttempts)>Math.max(64,limit*4)),actionRemaining:config().workers.executionMode!=='progress'&&state&&Number.isSafeInteger(steps)&&steps>=0?Math.max(0,limit-steps):null,limit:config().workers.executionMode==='progress'?null:limit,continuation:Number(state?.resumeCount||0)};},
  continueStageTask:(id,options)=>resumeRun(id,options,{completedStage:true}),
  stopTask:id=>stopRun(id),
  enableTool:(botId,name,effects)=>{
    if(!coreTools.some(tool=>tool.function.name===name))throw new Error('The requested tool is not advertised by the running registry');
    const bot=parseBot(q('SELECT * FROM bots WHERE id=?').get(botId));if(!bot)throw new Error('Requesting worker was removed');
    const tools=new Set(JSON.parse(bot.tools||'[]'));tools.add(name);
    const rules=[...bot.approval_rules];if(['host_execute','external_write'].includes(effects)&&!rules.includes(name))rules.push(name);
    q('UPDATE bots SET tools=?,approval_rules=? WHERE id=?').run(JSON.stringify([...tools]),JSON.stringify(rules),botId);writeBotBrief({...bot,tools:JSON.stringify([...tools]),approval_rules:rules});broadcast('state_changed',{});
  },
  resumeTask:(runId,request,{investigation}={})=>{
    const run=q('SELECT * FROM runs WHERE id=?').get(runId);if(!run||!(investigation?['paused','waiting_tool']:['waiting_tool']).includes(run.status))return{resumed:false,reason:'Task is no longer waiting for a tool'};
    if(q("SELECT id FROM tool_calls WHERE run_id=? AND state IN ('running','uncertain') LIMIT 1").get(runId))return{resumed:false,reason:'Task contains an uncertain action'};
    if(!run.checkpoint)return{resumed:false,reason:'Task checkpoint is unavailable'};
    const saved=JSON.parse(run.checkpoint);if(saved.awaitingToolRequest!==request.id||saved.noProgress)return{resumed:false,reason:'Checkpoint mismatch or no progress'};
    if(projectSuccessorHandoffs.holdsLeader(runId))return{resumed:false,reason:'Durable successor handoff owns leader recovery'};
    if(investigation){
      if(q("SELECT id FROM approvals WHERE run_id=? AND status IN ('denied','rejected') LIMIT 1").get(runId))return{resumed:false};
      const state=reconcileCheckpoint(runId,saved);
      if(state.investigationWake!==investigation.identity){
        state.messages.push({role:'user',content:`Nimbus advisory only: investigation completed for rejected tool request ${request.id}. ${investigation.message} Report: ${investigation.reportPath} (sha256 ${investigation.reportHash}); current rejected receipt: ${investigation.receiptPath} (sha256 ${investigation.receiptHash}); source: ${investigation.sourceHash}. QA remains rejected. Coordinate fresh QA, independent review and normal validation. No action replay, acceptance, deployment or permission change is authorized by this report.`});
        state.investigationWake=investigation.identity;
      }
      // Keep the exact wait until resumeRun accepts the durable checkpoint.
      checkpoint(runId,state);resumeRun(runId,{}, {investigationWake:investigation.identity});return{resumed:true,runId};
    }
    const state=reconcileCheckpoint(runId,saved);delete state.awaitingToolRequest;
    state.messages.push({role:'user',content:`Nimbus verified tool request ${request.id}. The native tool ${request.tool_name} is now deployed. Continue the original task with the refreshed tools. Retained completed actions are evidence; do not execute them again.`});
    checkpoint(runId,state);resumeRun(runId);return{resumed:true,runId};
  }
});
toolDevelopment.initialize();
export const projectContinuation=new ProjectContinuation({db,query:q,resume:resumeRun,owned:ownedRunIds,event,withheld:id=>{try{scopedDispatch(id);}catch{return true;}return projectSuccessorHandoffs.holdsLeader(id);}});
export const projectLifecycleOwnership=lifecycleOwnership=new ProjectLifecycleOwnership({db,query:q,continuation:projectContinuation,event});
export const projectSuccessorHandoffs=new HandoffReservations({db,dataDir:DATA_DIR,authority:handoffAuthority({query:q,continuation:projectContinuation,maintenance})});
// Tasks that Nimbus stopped itself go on by themselves. While data/hold.json exists, the owner has
// paused all work and nothing is taken up again.
export const selfRecovery=createSelfRecovery({db,q,event,resume:(id,options)=>resumeRun(id,options),armed:id=>!!projectContinuation.get(id),
 messages:run=>run.source==='lumos'&&run.bot_id===config().lumos?.botId,
 // The passes that keep the memory of Lumos: their conversation is read only once.
 background:run=>{const l=config().lumos;return run.source==='schedule'&&!!l&&[l.reviewerBotId,l.validatorBotId].includes(run.bot_id);},
withheld:id=>projectContinuation.withheld(id),held:()=>fs.existsSync(path.join(DATA_DIR,'hold.json')),
 sourceReady:async botId=>{
  const bot=parseBot(q('SELECT * FROM bots WHERE id=?').get(botId));if(!bot)return false;
  const snap=await providerSnapshot(agentSettings(bot.id,config()));
  for(const tier of runWaterfall(bot,snap).effective)if((await tierAvailability(tier,snap,{allowPaid:paidAllowed(bot,config())})).available)return true;
  return false;
 }});
const childContext=createChildContext({db,redact,owned:id=>ownedRunIds.has(id),
 protectedRun:id=>shuttingDown||controllers.get(id)?.signal.aborted||branchDispatchHeld(db,id)||projectSuccessorHandoffs.holdsLeader(id),
 scope:createChildContextScope({db,owned:id=>ownedRunIds.has(id),
  protectedRun:id=>shuttingDown||controllers.get(id)?.signal.aborted||branchDispatchHeld(db,id)||projectSuccessorHandoffs.holdsLeader(id),
  resolveOwner:requestId=>projectLifecycleOwnership.recoveryOwner(requestId),getContinuation:id=>projectContinuation.get(id)})});
export async function recoverProjectRequest(runId,botId,args,requestKey) {
  scopedDispatch(runId);
  projectLifecycleOwnership.assertOwned(args.requestId,{runId,botId,requestKey});
  if(args.action==='status')return toolDevelopment.get(args.requestId);
  if(args.action==='retry')return toolDevelopment.retry(args.requestId,{fromPhase:args.fromPhase||'testing',reason:args.reason||'Owner-associated project leader requests fresh evidence-preserving stage recovery.'});
  if(args.action==='continue_incomplete')return toolDevelopment.continueIncompleteStage(args.requestId,{stageRunId:args.stageRunId,expectedSourceHash:args.expectedSourceHash,reason:args.reason||'Owner-associated leader continues the latest incomplete stage from retained evidence.'},{callerRunId:runId,currentCallId:requestKey});
  if(args.action==='resume_reviewed')return toolDevelopment.resumeReviewedStage(args.requestId,{stageRunId:args.stageRunId,expectedSourceHash:args.expectedSourceHash,reviewedCallId:args.reviewedCallId,reason:args.reason||'Owner-associated leader resumes a held stage after retained owner action review.'},{callerRunId:runId,currentCallId:requestKey});
  if(args.action==='initiate_source_review')return toolDevelopment.initiateSourceReview(args.requestId,args);
  if(args.action==='review_source')return toolDevelopment.reviewSource(args.requestId,{priorRequestId:args.priorRequestId,expectedSourceHash:args.expectedSourceHash,reviewTaskId:args.reviewTaskId,reason:args.reason});
  throw new Error('Unsupported project recovery action');
}
export function startToolDevelopment(bootHash){
  applicationBootHash=bootHash;if(developmentTimer)return;
  developmentTimer=setInterval(()=>{if(!shuttingDown){try{reconcileRunOwnership();projectContinuation.pump();reconcileQuestionAttention();}catch(error){console.error('Task ownership reconciliation failed:',redact(error.message));}toolDevelopment.pump().then(()=>diagnosticWake?.pump()).catch(error=>console.error('Tool-development progress failed:',redact(error.message)));}},1000);developmentTimer.unref();
  recoveryTimer=setInterval(()=>{if(!shuttingDown)selfRecovery.tick().catch(error=>console.error('Taking up a paused task failed:',redact(error.message)));},10000);recoveryTimer.unref();
}
export function addMessage(thread, author, kind, body, runId = null, files = []) {
  const text = typeof body === 'string' ? redact(body) : encodeRedacted(body);
  const r = q('INSERT INTO messages (thread,author,kind,body,run_id,files) VALUES (?,?,?,?,?,?)').run(thread,String(author),kind,text,runId,JSON.stringify(files));
  const msg = q('SELECT * FROM messages WHERE id=?').get(r.lastInsertRowid); broadcast('message',msg); return msg;
}
export function updateMessage(id, body) {
  q('UPDATE messages SET body=? WHERE id=?').run(encodeRedacted(body),id);
  broadcast('message_update',q('SELECT * FROM messages WHERE id=?').get(id));
}
function setStatus(botId,state,label) { botStatus.set(Number(botId),{state,label}); broadcast('bot_status',{botId:Number(botId),state,label}); }
export function markTraceWaiting(runId, name, waiting, reason='approval') {
  const t = traces.get(Number(runId)); if (!t) return;
  const step = [...t.body.steps].reverse().find(s => s.tool === name && ['running','waiting'].includes(s.state));
  if (step) { step.state = waiting ? 'waiting' : 'running'; if(waiting)step.waitReason=reason;else delete step.waitReason; }
  if (waiting && !t.waitStart) t.waitStart = Date.now();
  if (!waiting && t.waitStart) { t.waited += Date.now()-t.waitStart; t.waitStart = null; }
  updateMessage(t.id,t.body);
}
export function roomMembers(roomId) { return q('SELECT b.* FROM bots b JOIN room_members m ON m.bot_id=b.id WHERE m.room_id=? ORDER BY b.id').all(roomId).map(parseBot); }
export function findMentions(text,bots,excludeId=null) {
  const lower = String(text).toLowerCase();
  return bots.filter(bot => bot.id !== excludeId && [bot.name,bot.name.split(/\s+/)[0]].some(name => new RegExp('@'+name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'(?=$|[\\s.,:;!?])').test(lower)));
}
function roomContext(roomId) {
  const room = q('SELECT * FROM rooms WHERE id=?').get(roomId), members = roomMembers(roomId);
  const names = new Map(members.map(b => [String(b.id),b.name]));
  const rows = q("SELECT * FROM messages WHERE thread=? AND kind='text' ORDER BY id DESC LIMIT 24").all('room:'+roomId).reverse();
  return `Group: ${room.name}\nGoal: ${room.goal || ''}\nMembers: ${members.map(b=>b.name+': '+b.role).join('; ')}\n${room.bots_can_talk ? 'Mention a teammate with @Full Name and a specific request only when you want it to act.' : 'Bot handoffs are disabled in this group.'}\nRecent group messages:\n${rows.map(m=>(names.get(m.author)||m.author)+': '+m.body).join('\n')}`;
}
export function runBot({botId,thread,prompt,depth=0,source='user',parentRun=null,quiet=false,originMessageId=null,originRequestId=null,completionDescriptor,completionOwnedRoot,delegationScope,maxActions}) {
  if(shuttingDown)throw new Error('Nimbus is shutting down; submit this task after it restarts.');
  const schedulerAck=source==='private-scheduler'?schedulerAcks.get(arguments[0]):null;
  if(source==='private-scheduler'&&typeof schedulerAck!=='function')throw Error('Scheduler host binding required');
  scopedDispatch(parentRun);
  const id=insertQueuedRun(db,{botId,thread,prompt,depth,source,parentRun,quiet,originMessageId,originRequestId,completionDescriptor,completionOwnedRoot,delegationScope,maxActions},redact);
  event(id,'task.queued',{botId,thread,source,parentRun});
  if(source==='private-scheduler'){schedulerAck(id);return id;}
  enqueue(id,String(prompt)); return id;
}
export function enqueueCommittedRun(runId){const r=q('SELECT * FROM runs WHERE id=?').get(runId);if(r?.status==='queued'&&!ownedRunIds.has(Number(runId)))enqueue(runId,r.prompt);}
function enqueue(runId,prompt) {
  scopedDispatch(runId);
  if(ownedRunIds.has(Number(runId)))return;
  const run = q('SELECT * FROM runs WHERE id=?').get(runId);
  if (!run) return;
  if (!botStatus.get(run.bot_id) || botStatus.get(run.bot_id).state==='idle') setStatus(run.bot_id,'queued','Queued');
  ownedRunIds.add(Number(runId));
  // The owner's own request goes ahead of tasks other agents delegated and are still waiting.
  botQueue.add(run.bot_id,{runId,prompt,thread:run.thread,priority:['user','the user'].includes(run.source)?1:0});
}
const botQueue=new BotQueue(item=>execute(item.runId,item.prompt).catch(e=>{
  q("UPDATE runs SET status='error',last_error=?,ended_at=unixepoch() WHERE id=? AND status!='stopped'").run(redact(e.message),item.runId);
  const run=q('SELECT bot_id FROM runs WHERE id=?').get(item.runId);
  addMessage(item.thread,'system','error',e.message,item.runId); if(run)setStatus(run.bot_id,'idle','Idle');
}).finally(()=>ownedRunIds.delete(Number(item.runId))));
export function reconcileRunOwnership(){
  const repaired=reconcileOrphanRuns({db,query:q,ownedRunIds,event});
  if(repaired.length)broadcast('state_changed',{});
  return repaired;
}
export function taskResult(id) {
  const run = q('SELECT id,bot_id,thread,status,actual_model,requested_model,route_reason,fallback_reason,last_error,started_at,ended_at,input_tokens,output_tokens,origin_message_id,origin_request_id,completion_required,delegation_scope,max_actions,checkpoint FROM runs WHERE id=?').get(Number(id));
  if (!run) throw new Error('Unknown task');
  const reply = q("SELECT body FROM messages WHERE run_id=? AND kind IN ('text','error','quiet') ORDER BY id DESC LIMIT 1").get(Number(id));
  const {checkpoint:stored,...visible}=run;let state;try{state=stored&&JSON.parse(stored);}catch{}
  const workerBudget=assignmentBudget(config().workers,run.max_actions);
  const limit=workerBudget.maxSteps,attemptLimit=Math.max(64,limit*4),used=Math.max(0,Math.min(limit,Math.trunc(Number(state?.steps)||0))),attempts=Math.max(0,Math.trunc(Number(state?.toolAttempts??state?.steps)||0));
  const progress=workerBudget.executionMode==='progress';
  const budget=state?{executionMode:progress?'progress':'bounded',actionLimit:progress?null:limit,actionsUsed:progress?Math.max(0,Math.trunc(Number(state.steps)||0)):used,actionRemaining:progress?null:Math.max(0,limit-used),attemptLimit:progress?null:attemptLimit,attemptsUsed:attempts,attemptRemaining:progress?null:Math.max(0,attemptLimit-attempts),continuation:Number(state.resumeCount||0)}:null;
  const delegations=q('SELECT r.id,r.bot_id,b.name AS worker_name,r.status,r.started_at,r.ended_at,r.last_error FROM runs r LEFT JOIN bots b ON b.id=r.bot_id WHERE r.parent_run=? ORDER BY r.id').all(run.id);
  const completion=completionStatus(run,state,{bindingPresent:!!q('SELECT 1 FROM required_completion_bindings WHERE run=?').get(run.id),outputCaptureRecorded:!!q('SELECT 1 FROM completion_output_captures WHERE run=?').get(run.id)});
  return {...visible,reply:reply?.body||null,...(state?.startCheck?.passedBefore?{checkPassedBeforeWork:'The declared check already passed before this task began. Unless an earlier attempt did the work, it does not test it; look at the change itself.'}:{}),budget,delegations,completion,questions:questionRouter.pendingForRun(run.id,{descendants:true}),coordinatorQuestions:questionRouter.pendingForCoordinator(run.id),toolRequests:toolDevelopment.list({runId:run.id,limit:20}).requests.map(toolRequestSummary)};
}
export function resumeRun(id,options={},internal={}) {
  scopedDispatch(id);
  const invalid=message=>Object.assign(new Error(message),{statusCode:400});
  if(!options||typeof options!=='object'||Array.isArray(options)||Object.keys(options).some(key=>!['refreshInstructions','reason','continuation','supersede'].includes(key)))throw invalid('Unsupported checkpoint resume options');
  if(options.refreshInstructions!==undefined&&typeof options.refreshInstructions!=='boolean')throw invalid('refreshInstructions must be boolean');
  if(options.reason!==undefined&&(typeof options.reason!=='string'||!options.reason.trim()||options.reason.length>1000))throw invalid('Resume reason must contain 1 to 1000 characters');
  if(options.continuation!==undefined&&(typeof options.continuation!=='string'||!options.continuation.trim()||options.continuation.length>12000))throw invalid('Continuation must contain 1 to 12000 characters');
  if((options.refreshInstructions||options.continuation)&&!options.reason)throw invalid('An explicit reason is required to refresh host instructions or append a continuation');
  const run = q('SELECT * FROM runs WHERE id=?').get(Number(id));
  if(projectSuccessorHandoffs.holdsLeader(id))throw new Error('Durable successor handoff owns leader recovery; inspect or cancel its reservation first');
  const completedStage=internal.completedStage===true&&run?.source==='tool-development'&&run.status==='done';
  if (!run || !completedStage&&!['paused','interrupted','error','needs_review','waiting_tool'].includes(run.status)) throw new Error('This task cannot be resumed');
  if(run.status==='waiting_tool'){
    const requestId=run.checkpoint&&JSON.parse(run.checkpoint).awaitingToolRequest;
    if(requestId&&!(internal.investigationWake&&JSON.parse(run.checkpoint).investigationWake===internal.investigationWake)&&toolDevelopment.get(requestId)?.status!=='ready')throw new Error('The missing tool is not ready; inspect its tool-development request');
  }
  settleQuestionReceipts(run.id);
  settleWaits(run.id);
  if (q("SELECT * FROM tool_calls WHERE run_id=? AND state IN ('running','uncertain')").all(run.id).some(call=>!pendingQuestionCall(call))) throw new Error('Inspect and resolve the uncertain action before resuming this task. It will not be replayed.');
  let recovery=null;
  if((options.refreshInstructions||options.continuation)&&!run.checkpoint)throw invalid('A retained checkpoint is required for this recovery');
  if(run.checkpoint){
    const retained=JSON.parse(run.checkpoint);
    delete retained.resumeAtBoot;delete retained.reattachAtBoot;
    if(retained.assignmentFailure)throw invalid('Failed assignment. Correct the blocker and create a new assignment instead of replaying this one.');
    const state=reconcileCheckpoint(run.id,retained),previousSteps=Number(state.steps||0),previousAttempts=Number(state.toolAttempts??previousSteps);
    const counts=q("SELECT count(*) AS attempts,sum(CASE WHEN name IN ('worker_result','tool_request_status') THEN 0 ELSE 1 END) AS actions FROM tool_calls WHERE run_id=?").get(run.id);
    state.totalActionSteps??=Number(counts.actions||0);state.totalToolAttempts??=Math.max(Number(counts.attempts||0),previousAttempts);
    if(options.refreshInstructions||options.continuation){
      const directory=path.join(DATA_DIR,'checkpoints',String(run.id));fs.mkdirSync(directory,{recursive:true});const backup=path.join(directory,'before-resume-'+randomUUID()+'.json');fs.writeFileSync(backup,run.checkpoint,{flag:'wx',mode:0o600});
      recovery={reason:redact(options.reason),backup,previousSteps,previousAttempts,completedToolReceipts:Number(counts.attempts||0),instructionsRefreshed:!!options.refreshInstructions};
      if(options.refreshInstructions){const bot=parseBot(q('SELECT * FROM bots WHERE id=?').get(run.bot_id));if(!bot)throw invalid('The task worker no longer exists');const cwd=writeBotBrief(bot),next=fs.readFileSync(path.join(cwd,'AGENTS.md'),'utf8')+projectNote(run,bot,cwd)+'\nPrivate working memory:\n'+fs.readFileSync(path.join(cwd,'MEMORY.md'),'utf8');recovery.oldInstructionsHash=createHash('sha256').update(String(state.instructions||'')).digest('hex');recovery.newInstructionsHash=createHash('sha256').update(next).digest('hex');state.instructions=next;}
      // A changed assignment replaces the older notes. Side by side they contradict each other, and after a
      // restart a coordinator followed the old one ("the build is finished") while its Builder still worked.
      if(options.continuation&&options.supersede===true)for(const message of state.messages)if(message.role==='user'&&typeof message.content==='string'&&/^Nimbus (?:host continuation|coordinator task context) \(/.test(message.content))message.content='(An older note stood here. The newest note of the host replaces it.)';
      if(options.continuation)state.messages.push({role:'user',content:'Nimbus host continuation ('+options.reason+'): '+options.continuation});
    }
    delete state.projectLimit;
    delete state.localProgress;
    // Taken up again on purpose: with the old mark it would refuse new instructions and skip its reviews.
    delete state.noProgress;
    // An explicit assignment cap survives a restart or checkpoint continuation.
    if(run.max_actions==null){state.steps=0;state.toolAttempts=0;}
    state.resumeCount=(state.resumeCount||0)+1;checkpoint(run.id,state);
  }
  q("UPDATE runs SET status='queued',ended_at=NULL,last_error=NULL WHERE id=?").run(run.id);
  if(recovery)event(run.id,'checkpoint.recovered',recovery);
  event(run.id,'task.resumed',{budgetReset:true,instructionsRefreshed:!!options.refreshInstructions}); enqueue(run.id,run.prompt); return run.id;
}
// Waiting for a delegated task only reads. Cut off by a restart it changed nothing, so it is never an
// uncertain action: the coordinator simply looks again. When the owner stops a task, that stays a review.
function settleWaits(runId=null){
  const cut=q("SELECT id FROM tool_calls WHERE name='worker_result' AND state IN ('running','uncertain') AND (? IS NULL OR run_id=?)").all(runId,runId);
  for(const call of cut)q("UPDATE tool_calls SET state='done',result=?,ended_at=unixepoch() WHERE id=?").run(JSON.stringify({interrupted:true,note:'The wait was cut off by a restart of Nimbus. Nothing was changed by that. What you know about the task may be old: call worker_result again before you send it any instruction.'}),call.id);
}
export function stopRun(id) {
  id=Number(id);
  const controller=controllers.get(id);
  const run=q('SELECT status FROM runs WHERE id=?').get(id);
  if(!run)return {changed:false,reasonCode:'not_found'};
  if(['done','error','stopped','needs_review'].includes(run.status))return {changed:false,reasonCode:'already_terminal'};
  if(controller){
    projectContinuation.stop(id);
    questionRouter.cancelRun(id,'Stopped by the user');
    controller.abort(new Error('Stopped by the user'));
    return {changed:false,requested:true,reasonCode:'stop_requested'};
  }
  // A stale running row is not proof that its process stopped. Preserve its
  // continuation and questions until authoritative ownership is reconciled.
  if(!['queued','paused','interrupted','waiting_tool'].includes(run.status))return {changed:false,reasonCode:'reconciliation_required'};
  const changed=!!q("UPDATE runs SET status='stopped',ended_at=unixepoch() WHERE id=? AND status=?").run(id,run.status).changes;
  if(changed){projectContinuation.stop(id);questionRouter.cancelRun(id,'Stopped by the user');toolDevelopment.unwatch?.(id);}
  return {changed,reasonCode:changed?'stopped':'state_changed'};
}
export function recoverRuns() {
  q("UPDATE ob_outbox SET state='uncertain' WHERE state='dispatching'").run();
  questionRouter.reconcile();
  for(const row of q("SELECT DISTINCT run_id FROM tool_calls WHERE name='request_user_input' AND state IN ('running','uncertain')").all())settleQuestionReceipts(row.run_id);
  // Reconcile an accepted durable request if the process ended between its
  // creation and journal/checkpoint completion. Never replay the build request.
  for(const call of q("SELECT * FROM tool_calls WHERE name='request_tool' AND state IN ('running','done')").all()){
    const run=q('SELECT * FROM runs WHERE id=?').get(call.run_id);if(!run||!['running','routing','waiting_local','waiting_cloud','waiting_approval'].includes(run.status))continue;
    const request=toolDevelopment.findByRequestKey?.(call.id);if(!request)continue;
    const result={requestId:request.id,status:request.status,awaitingTool:!['blocked','cancelled','needs_review'].includes(request.status),recovered:true};
    q("UPDATE tool_calls SET state='done',result=?,ended_at=unixepoch() WHERE id=?").run(encodeRedacted(result),call.id);
    if(result.awaitingTool&&run.checkpoint){const state=reconcileCheckpoint(run.id,JSON.parse(run.checkpoint));state.awaitingToolRequest=request.id;checkpoint(run.id,state);q("UPDATE runs SET status='waiting_tool',last_error=NULL WHERE id=?").run(run.id);event(run.id,'task.waiting_tool',{requestId:request.id,recovered:true});}
  }
  const active=q("SELECT id,thread,status FROM runs WHERE status IN ('running','routing','waiting_local','waiting_cloud','waiting_approval','waiting_input')").all();
  // Waits owned by the previous process, whether it stopped cleanly or was cut off.
  const reattach=[...parkedQuestionRuns(),...parkedQuestionRuns(['needs_review','interrupted']).filter(id=>q("SELECT json_extract(checkpoint,'$.reattachAtBoot') AS n FROM runs WHERE id=?").get(id)?.n===1)];
  const cutOff=active.filter(r=>!['waiting_input','waiting_approval'].includes(r.status)).map(r=>r.id);
  // While the owner has paused all work the marks stay, for the first start after that.
  if(!selfRecovery.held())for(const row of q("SELECT id FROM runs WHERE status='interrupted' AND json_valid(checkpoint) AND json_extract(checkpoint,'$.resumeAtBoot')=1").all()){
    q("UPDATE runs SET checkpoint=json_remove(checkpoint,'$.resumeAtBoot') WHERE id=?").run(row.id);
    cutOff.push(row.id);
  }
  for(const run of active) {
    q("UPDATE runs SET status='interrupted',last_error='Nimbus restarted. Inspect the retained checkpoint before resuming.',ended_at=unixepoch() WHERE id=?").run(run.id);
    event(run.id,'task.interrupted',{reason:'Nimbus restarted; no uncertain actions replayed'});
  }
  settleWaits();
  q("UPDATE tool_calls SET state='uncertain' WHERE state='running'").run();
  q("UPDATE runs SET status='needs_review',last_error='OpenBubbles attempt requires review; no replay' WHERE id IN (SELECT run_id FROM ob_outbox WHERE state='uncertain')").run();
  q("UPDATE approvals SET status='expired',decided_at=unixepoch() WHERE status='pending'").run();
  // Routed waits survive a restart and reattach only through supported resume;
  // their exact identity and retained answers are never replaced or replayed.
  q("UPDATE task_questions SET status='expired' WHERE status='pending' AND id NOT IN (SELECT question_id FROM task_question_routes)").run();
  reconcileQuestionAttention();
  const queued=q("SELECT id,prompt,source FROM runs WHERE status='queued' ORDER BY id").all();
  // Puts the same question back in front of the owner. Nothing is answered, approved or replayed.
  for(const id of reattach)try{resumeRun(id);event(id,'question.reattached',{reason:'Nimbus restarted'});}catch(error){event(id,'question.reattach_held',{reason:redact(error.message)});}
  // What was being worked on goes first, then what was still waiting for its turn.
  selfRecovery.continueAfterRestart(cutOff);
  for(const run of queued){
    if(successorRuntime?.holds(run.id)||projectSuccessorHandoffs.holdsLeader(run.id))continue;
    try{enqueue(run.id,run.prompt);}catch(error){
      if(run.source!=='private-scheduler'||!['scheduler_dispatch_denied','scheduler_authority_unavailable'].includes(error.message))throw error;
      q("UPDATE runs SET status='needs_review',last_error=?,ended_at=unixepoch() WHERE id=? AND status='queued'").run(error.message+'; restart hold; no replay',run.id);
      event(run.id,'task.scheduler_recovery_held',{reason:error.message,noReplay:true});
    }
  }
  for(const run of q("SELECT DISTINCT bot_id FROM runs WHERE status='waiting_tool'").all())if(!botStatus.has(run.bot_id))setStatus(run.bot_id,'waiting','Waiting for a new tool');
}
// Standing user guidance and memories imported from Codex (bin/import-codex.mjs).
// The guidance is short and applies to every worker; memories stay in shared notes.
export function importedCodexGuidance(dir=path.join(DATA_DIR,'shared','codex')){
  let text='';
  try{text=fs.readFileSync(path.join(dir,'AGENTS.md'),'utf8').trim().slice(0,8000);}catch{}
  const memories=fs.existsSync(path.join(dir,'memory_summary.md'));
  if(!text&&!memories)return '';
  return '\nUser guidance imported from Codex (applies to every Nimbus worker):\n'+(text||'(none)')+(memories?'\nPrior Codex memories are in shared notes under codex/ (memory_summary.md first, then MEMORY.md and rollout_summaries/). Read them with shared_note when the task may relate to earlier work; recheck time-sensitive facts.':'');
}
export function approvePendingPermissions() {
  if(config().workers.permissionMode!=='all')return;
  const pending=q("SELECT a.* FROM approvals a JOIN runs r ON r.id=a.run_id WHERE a.status='pending' AND r.status='waiting_approval'").all();
  for(const a of pending){
    const note='Approved automatically by All permissions mode';
    q("UPDATE approvals SET status='approved',note=?,decided_at=unixepoch() WHERE id=? AND status='pending'").run(note,a.id);
    for(const msg of q("SELECT id,body FROM messages WHERE kind='approval' AND run_id=?").all(a.run_id)){
      const value=JSON.parse(msg.body);if(value.approvalId===a.id)updateMessage(msg.id,{...value,status:'approved',note});
    }
    markTraceWaiting(a.run_id,a.tool,false);
    event(a.run_id,'approval.auto_approved',{approvalId:a.id,tool:a.tool,permissionMode:'all'});
  }
  if(pending.length)broadcast('approvals_changed',{});
}
async function approval(bot,run,name,args,signal) {
  if(!requiresApproval(bot,name,args,config().workers.permissionMode)) return;
  const r=q('INSERT INTO approvals (run_id,bot_id,thread,tool,input) VALUES (?,?,?,?,?)').run(run.id,bot.id,run.thread,name,encodeRedacted(args));
  const id=Number(r.lastInsertRowid);
  addMessage(run.thread,bot.id,'approval',{approvalId:id,tool:name,input:args,status:'pending'},run.id);
  q("UPDATE runs SET status='waiting_approval' WHERE id=?").run(run.id); markTraceWaiting(run.id,name,true); broadcast('approvals_changed',{});
  try {
    for(;;) {
      signal.throwIfAborted();
      approvePendingPermissions();
      const row=q('SELECT status,note FROM approvals WHERE id=?').get(id);
      if(row?.status==='approved') return;
      if(row?.status!=='pending') throw Object.assign(new Error(`Nimbus: rejected. ${row?.note||'Approval was not granted.'} Do not repeat this action.`),{hostDenied:true});
      await new Promise((resolve,reject)=>{const t=setTimeout(done,config().workers.approvalPollMs);function done(){signal.removeEventListener('abort',cancel);resolve();}function cancel(){clearTimeout(t);signal.removeEventListener('abort',cancel);reject(signal.reason);}signal.addEventListener('abort',cancel,{once:true});});
    }
  } finally {markTraceWaiting(run.id,name,false);q("UPDATE runs SET status='running' WHERE id=? AND status='waiting_approval'").run(run.id);}
}

async function execute(runId,prompt) {
  const run=q('SELECT * FROM runs WHERE id=?').get(runId);
  if(!run||run.status!=='queued'||shuttingDown)return;
  try{scopedDispatch(runId);successorRuntime?.gate(runId);diagnosticWake?.gate(runId);}catch{return;}
  const bot=parseBot(q('SELECT * FROM bots WHERE id=?').get(run.bot_id)); if(!bot)return;
  const c=config(); workerSlots.limit=c.workers.maxConcurrent;
  const workerBudget=assignmentBudget(c.workers,run.max_actions);
  const assignment=run.delegation_scope==='execution' && !!run.parent_run;
  const controller=new AbortController(),signal=controller.signal; controllers.set(runId,controller);
  let release, timer, trace, state,parkedForTool=null,pendingToolFeedback='';
  let live=null; // the pieces of the unfinished answer for the screen (step 05)
  const save=()=>{checkpoint(runId,state);};
  const takeContext=()=>{
    const corrections=childContext.consume(runId,state);
    if(corrections.length&&state.review)reviewAnswered(state);
    const rows=[...consumeRunContext(runId,state),...corrections];
    if(rows.length)addMessage(run.thread,'system','note',`Task #${runId} received your added context.`,runId);
    const notes=rows.map(row=>row.prompt),questions=questionRouter.pendingForCoordinator(runId);
    const fingerprint=JSON.stringify(questions.map(item=>[item.id,item.version,item.audience,item.holdReason]));
    if(questions.length&&state.questionInboxFingerprint!==fingerprint){
      const note='Nimbus coordinator inbox (host routing notice, not a new human instruction): '+JSON.stringify(questions)+'. Resolve owned questions with answer_worker_question from evidence or escalate_worker_question for genuinely missing information; do not abandon the waiting tasks or delegate back to a waiting ancestor.';
      state.questionInboxFingerprint=fingerprint;state.messages.push({role:'user',content:note});notes.push(note);save();
    }else if(!questions.length)delete state.questionInboxFingerprint;
    if(notes.length)delete state.localProgress;
    return notes;
  };
  let beforeCall=null; // what the local model thought and said before its next call
  const waitForQuestion=async view=>{
    let waitingAudience;
    const showAudience=audience=>{
      if(waitingAudience===audience)return;waitingAudience=audience;
      markTraceWaiting(runId,'request_user_input',true,audience==='human'?'input':audience==='host'?'recovery':'coordination');
      setStatus(bot.id,'waiting',audience==='human'?'Waiting for your answer':audience==='host'?'Waiting for automatic recovery':'The Orchestrator is resolving a question');
    };
    q("UPDATE runs SET status='waiting_input' WHERE id=?").run(runId);showAudience(view.audience);
    const drop=release;release=null;drop?.();
    try{
      for(;;){
        signal.throwIfAborted();const current=questionRouter.result({questionId:view.id,runId,callId:view.callId});
        if(current.status==='answered')return questionResult(current);
        if(current.status!=='pending')return{questionId:view.id,status:current.status,cancelled:true,note:'The question was cancelled; no answer or permission was granted.'};
        showAudience(current.audience);
        await new Promise(resolve=>setTimeout(resolve,100));
      }
    }catch(error){
      if(signal.aborted&&!signal.reason?.shutdown){questionRouter.cancelRun(runId,'Task stopped while waiting');return{questionId:view.id,status:'expired',cancelled:true,note:'Task stopped. No answer was granted and no action was replayed.'};}
      throw error;
    }finally{
      markTraceWaiting(runId,'request_user_input',false);
      if(!signal.aborted){release=await workerSlots.acquire(signal);q("UPDATE runs SET status='running' WHERE id=?").run(runId);setStatus(bot.id,'working','Continuing with the recorded answer');}
    }
  };
  try {
    release=await workerSlots.acquire(signal); signal.throwIfAborted();
    if(q('SELECT status FROM runs WHERE id=?').get(runId)?.status!=='queued')return;
    successorRuntime?.gate(runId);diagnosticWake?.gate(runId);
    const cwd=writeBotBrief(bot),isRoom=run.thread.startsWith('room:'),folder=taskFolder(run,cwd);
    const existing=run.checkpoint?JSON.parse(run.checkpoint):null;
    // Lumos topics are single-member rooms with their own continuing conversation.
    // Orchestrator tasks submitted with source lumos stay isolated like before.
    const keepConversation=!run.parent_run&&(isRoom?run.source==='lumos':!['schedule','tool-development','api','hermes','lumos','openbubbles'].includes(run.source));
    // Delegated assignments and incoming integration jobs own their checkpoints
    // and supplied context. Borrowing another conversation can mix old results
    // into a different request or redirect an upstream task's follow-up.
    const history=keepConversation?q('SELECT messages FROM worker_history WHERE bot_id=? AND thread=?').get(bot.id,run.thread):null;
    const memory=fs.readFileSync(path.join(cwd,'MEMORY.md'),'utf8');
    state=existing?reconcileCheckpoint(runId,existing):{messages:history?JSON.parse(history.messages):[],instructions:fs.readFileSync(path.join(cwd,'AGENTS.md'),'utf8')+importedCodexGuidance()+projectNote(run,bot,cwd)+'\nPrivate working memory:\n'+memory,steps:0};
    hydrateCompletion(db,runId,state);reviewResumed(state);
    if(existing&&successorRuntime){state=successorRuntime.initialize(runId,state,fs.readFileSync(path.join(cwd,'AGENTS.md'),'utf8')+projectNote(run,bot,cwd)+'\nPrivate working memory:\n'+memory);save();}
    if(!existing) {
      const scheduledQuiet=run.source==='schedule'&&run.quiet;
      const quiet=run.quiet&&!scheduledQuiet?'\nThis is a quiet check. Reply ALL_CLEAR and a short status if no action is needed.':'';
      if(scheduledQuiet)state.messages.push({role:'user',content:'Delivery context: this scheduled task is quiet. Perform the following task unchanged and retain its result without external notification. Higher-priority safety instructions still apply.'});
      state.messages.push({role:'user',content:(isRoom&&run.source!=='lumos'?roomContext(Number(run.thread.slice(5)))+'\nCurrent task:\n':'')+(keepConversation&&!history?threadNote(run.thread):'')+prompt+quiet}); save();
    }
    q("UPDATE runs SET status='routing',started_at=COALESCE(started_at,unixepoch()),ended_at=NULL WHERE id=?").run(runId);
    const body={steps:[],status:'running',effort:bot.effort,started:Date.now(),source:run.source};
    // A resumed assignment keeps the same plan until the worker revises it.
    if (Array.isArray(state.plan?.steps) && state.plan.steps.length) body.plan=state.plan;
    const msg=addMessage(run.thread,bot.id,'trace',body,runId); trace={id:msg.id,body,waited:0,waitStart:null}; traces.set(runId,trace);
    // Resume the exact durable local wait, never invoke request_user_input again.
    for(const call of q("SELECT * FROM tool_calls WHERE run_id=? AND state IN ('running','uncertain')").all(runId)){
      if(!pendingQuestionCall(call))throw new UncertainAction('A retained action requires review before continuing.');
      const result=await waitForQuestion(questionRouter.getForCall(runId,call.id));
      q("UPDATE tool_calls SET state='done',result=?,ended_at=unixepoch() WHERE id=?").run(encodeRedacted(result),call.id);
      if(result.status==='answered')questionRouter.markDelivered({questionId:result.questionId,runId,callId:call.id});
      event(runId,'question.wait_reattached',{questionId:result.questionId,callId:call.id});
    }
    state=reconcileCheckpoint(runId,state);save();signal.throwIfAborted();
    timer=setInterval(()=>{const elapsed=Date.now()-body.started-trace.waited-(trace.waitStart?Date.now()-trace.waitStart:0);if(taskTimeExceeded(c.workers,elapsed))controller.abort(Object.assign(new Error('Task time limit reached; checkpoint retained'),{projectLimit:true}));},1000);
    setStatus(bot.id,'working','Checking model sources…');
    const snap=await providerSnapshot(agentSettings(bot.id,c));
    // Paid usage is read again for every availability check and every turn, so an owner who
    // revokes it is obeyed at the next turn rather than at the next run.
    const allowPaidNow=()=>paidAllowed(q('SELECT allow_paid_usage FROM bots WHERE id=?').get(bot.id)||bot,config());
    const modelFor=tier=>tier==='local'?c.local.model:isClaudeTier(tier)?resolveClaudeModel(tier,c):resolveCloudModel(tier,snap.openai,c);
    // Lumos service-manual requests carry a per-run model choice (runtime/lumos-manual.js).
    const lumosOverride=run.source==='lumos'?getLumos()?.modelFor(runId):null;
    // The agent's waterfall: a run starts at the first available entry and, when a source
    // fails, moves to the next. Every skipped or failed entry is reported with its true
    // reason; nothing is silently replaced and no paid usage is attempted unless allowed.
    const failures=[],blockedBackends=new Map(),retried=new Set();
    let waterfall=[],index=0,route;
    const notifySource=(tier,reason,next)=>{
      failures.push({tier,reason});
      const message=sourceNotice(tier,reason,next);
      event(runId,'provider.unavailable',{tier,reason,next:next||null,message});
      addMessage(run.thread,'system','note',message,runId);
    };
    // fresh: re-read the Codex account first, so a fallback is never chosen from a run-start snapshot.
    const pickFrom=async(from,{fresh=false}={})=>{
      let refreshed=false;
      for(let i=from;i<waterfall.length;i++){
        const tier=waterfall[i],blocked=blockedBackends.get(backendOf(tier));
        if(fresh&&!blocked&&!refreshed&&tier!=='local'&&!isClaudeTier(tier)){await refreshOpenai(snap);refreshed=true;}
        const verdict=blocked?{available:false,reason:blocked}:await tierAvailability(tier,snap,{allowPaid:allowPaidNow()});
        if(verdict.available)return {tier,index:i};
        notifySource(tier,verdict.reason,waterfall[i+1]);
      }
      return null;
    };
    const exhausted=()=>{
      const message=exhaustedMessage(failures);
      event(runId,'waterfall.exhausted',{sources:failures,message});
      return Object.assign(new Error(message),{pause:true,code:'waterfall_exhausted'});
    };
    const effort=lumosOverride?.effort||bot.effort||'medium';
    try{
      const pin=lumosOverride?.tier||bot.model||bot.runtime;
      if(pin&&pin!=='auto'&&!tierOfModel(pin,c))throw new Error(`Unknown model override: ${pin}`);
      if(state.providerRecovery){route=retainedRecoveryRoute(state.providerRecovery,state.route,recoverySelection(bot));waterfall=[route.tier];}
      else{
        waterfall=runWaterfall(bot,snap,{override:lumosOverride?.tier||''}).effective;
        const first=await pickFrom(0);
        if(!first)throw exhausted();
        index=first.index;
        route={tier:first.tier,effort,router:'waterfall',candidates:waterfall,waterfall,fallbackTier:waterfall[index+1]||'local',
          reason:index===0?'First available source in the agent\'s model waterfall':`${tierLabel(waterfall[0])} was unavailable; using ${tierLabel(first.tier)}`,
          ...(index>0?{fallbackFrom:waterfall[0],fallbackReason:failures.map(f=>`${tierLabel(f.tier)}: ${f.reason}`).join('; ')}:{})};
      }
    }
    catch(e){if(signal.aborted||e.code==='waterfall_exhausted')throw e;throw Object.assign(new Error(`Could not choose an available model: ${e.message}. Task checkpoint retained.`),{pause:true});}
    if(state.providerRecovery)assertRecoveryRoute(state.providerRecovery,{model:modelFor(route.tier),backend:backendOf(route.tier),provider:providerOf(route.tier),fallback:!!route.fallbackReason});
    state.route=route; save();
    q('UPDATE runs SET requested_model=?,route_reason=?,effort=? WHERE id=?').run(bot.model||route.tier,route.reason,route.effort,runId);
    event(runId,'route.selected',route); body.route=route; updateMessage(trace.id,body);
    if(route.fallbackReason){
      q('UPDATE runs SET fallback_reason=? WHERE id=?').run(redact(route.fallbackReason),runId);
      body.fallback=route.fallbackReason;updateMessage(trace.id,body);
      event(runId,'model.fallback',{from:route.fallbackFrom,to:route.tier,phase:'routing',reason:route.fallbackReason,completedTools:state.steps});
    }
    const openBubblesAuthority=runAuthority(runId);
    const conversationOnly=run.delegation_scope==='conversation';
    let available=await buildTools(bot,{openBubblesAuthority,conversationOnly});
    const inspection=toolDevelopment.inspectionForRun(runId);
    if(inspection){
      const readTools=new Set(['read_file','list_files','code_search','project_map','git_diff','git_inspect','file_manifest','host_snapshot','task_history','log_read','tool_catalog','connector_inventory','view_image']);
      if(inspection.kind==='source_review')readTools.add('self_update');
      available={...available,tools:available.tools.filter(tool=>readTools.has(tool.function.name)||tool.function.name==='write_file'||available.bindings.get(tool.function.name)?.readOnly===true).map(tool=>tool.function.name==='self_update'?{...tool,function:{...tool.function,description:'Read-only source identity and maintenance status for this independent source review. Only action=status is permitted.',parameters:{...tool.function.parameters,properties:{...tool.function.parameters.properties,action:{type:'string',enum:['status']}}}}}:tool)};
      const names=new Set(available.tools.map(tool=>tool.function.name));available.bindings=new Map([...available.bindings].filter(([name])=>names.has(name)));
    }
    const attention=questionRouter.attentionForRun?.(runId);
    if(attention){const names=new Set(['question_inbox','answer_worker_question','escalate_worker_question','team_status','task_history','shared_note']);available={...available,tools:available.tools.filter(tool=>names.has(tool.function.name)),bindings:new Map()};}
    // Internal recovery tasks investigate and answer; they cannot delegate, ask,
    // request lifecycle work or use any tool that can raise an owner approval.
    else if(questionRouter.isHostRecoveryRun(runId)){available={...available,tools:available.tools.filter(tool=>HOST_RECOVERY_TOOLS.has(tool.function.name)),bindings:new Map()};}
    // Terminal signal for this assignment only. No filesystem or other worker access.
    if(assignment)available.tools=[...available.tools,{type:'function',function:{
      name:'fail_task',description:'End this assignment as failed when a required input is missing, instructions conflict, or a blocker prevents completion. Give evidence and the correction needed. Do not keep searching for an absent prerequisite.',
      parameters:{type:'object',properties:{reason:{type:'string',minLength:1,maxLength:1200}},required:['reason'],additionalProperties:false}
    }}];
    const allowed=new Set(available.tools.map(t=>t.function.name));
    // Supply current status close to the user's question during conversation
    // fitting. This is an inference-only view. Never save it as user input.
    const showActivity=bot.template==='orchestrator'&&keepConversation&&!attention&&allowed.has('worker_result');
    const activity=()=>showActivity?coordinatorActivity(q,run,prompt,{notes:allowed.has('shared_note')}):null;
    const contextMessage=state.messages.findLast(m=>m.role==='user'&&m.content===prompt);
    // Lumos's topics are one long conversation: what came before this request may leave the
    // model's view when it no longer fits. Other tasks keep every instruction, as before.
    const earlier=()=>isRoom&&keepConversation&&contextMessage?Math.max(0,state.messages.indexOf(contextMessage)):0;
    const withActivity=messages=>{
      if(!contextMessage||!showActivity)return messages;
      const view=activity();
      if(!view)return messages;
      return messages.map(m=>m===contextMessage?{...m,content:view.text+'\n\nCurrent user request:\n'+m.content}:m);
    };
    let correctedDispatch=false;
    const checkDispatch=()=>{
      if(!showActivity||!/(?:run|task|#)\s*#?\s*\d+/i.test(reply))return false;
      const view=activity(),wrong=staleDispatch(reply,view);
      if(!wrong)return false;
      state.messages.pop();
      if(correctedDispatch){
        reply='Task #'+wrong.id+' is '+(wrong.status==='done'?'finished':wrong.status.replaceAll('_',' '))+'. It is no longer in the queue.'+(wrong.collectedBy?' Task #'+wrong.collectedBy+' collected its result.':'')+' I could not verify the rest of the update.';
        state.messages.push({role:'assistant',content:reply});
        return false;
      }
      correctedDispatch=true;
      state.messages.push({role:'user',content:'Nimbus status correction: verify the latest result or project checkpoint before answering. Do not repeat an old dispatch.\n'+view.text});
      save();reply=null;return true;
    };
    const coordinating=bot.template==='orchestrator' && !inspection && !attention && !questionRouter.isHostRecoveryRun(runId);
    const currentExecutionPreflight=(tools=available.tools)=>executionPreflight(tools,config().workers.permissionMode)+(coordinating?'\n'+continuationGuidance:'')+
      (assignment?'\nUse exact paths from the assignment and receipts. Verify similarly named paths before writing. Reuse existing evidence. A different shell command reading the same file is still an inspection. If a prerequisite is missing, call fail_task with the specific blocker.':'');
    const strict=()=>c.workers.strictChecks!==false; // see runtime/strict-checks.js
    // The declared check runs once before the work, so the worker starts from what is wrong now.
    if(assignment&&strict()&&!state.startCheck&&!state.steps&&allowed.has('run_checks')){
      state.startCheck={ran:false};
      const contract=JSON.parse(q('SELECT binding FROM required_completion_bindings WHERE run=?').get(runId)?.binding||'null')?.contract,outcomes=[];
      for(const {args} of contract?.version===2?contract.checks.slice(0,3):[]){
        if(args.runner!=='node_test'||requiresApproval(bot,'run_checks',{...args,command:specialistPolicyCommand('run_checks',args,{workspace:folder})},config().workers.permissionMode))continue;
        setStatus(bot.id,'working','Running the check once before the work');
        try{outcomes.push(checkOutcome(await executeSpecialist('run_checks',args,{workspace:folder,signal}),contract.outputs));}
        catch(error){signal.throwIfAborted();event(runId,'assignment.start_check_failed',{error:error.message});}
      }
      const oldReports=reviews(bot.template)?(contract?.outputs||[]).filter(file=>fs.existsSync(file)):[];
      const note=startNote(outcomes,{oldReports});
      if(note){
        const ran=outcomes.filter(o=>o.ran);state.startCheck={ran:ran.length>0,passedBefore:ran.length>0&&!oldReports.length&&ran.every(o=>o.passedBefore)};
        state.messages.push({role:'user',content:redact(note)});
        event(runId,'assignment.start_check',{passedBefore:state.startCheck.passedBefore,failing:ran.flatMap(o=>o.failing.map(f=>f.name)),waiting:ran.flatMap(o=>o.waiting),passing:ran.flatMap(o=>o.passing),...(oldReports.length?{oldReports}:{})});
      }
      save();
    }
    const continueRoutineWork=()=>{
      if(!coordinating || state.noProgress || state.hostDenied || state.refusal)return false;
      // A project orchestrator working on an assignment recovers its own workers the same way.
      if(c.workers.autoResolveBlockers && (run.parent_run ? assignment : ['user','the user','api'].includes(run.source))){
        const failed=inspectBlocker(q,runId,state,projectContinuation);
        if(failed){
          (state.blockerReviews??=[]).push(failed.id);state.lastBlocker={code:failed.code,reason:failed.reason};
          state.messages.pop(); reply=null;
          state.messages.push({role:'user',content:'Nimbus host recovery for task #'+failed.id+'. '+blockerGuidance+' Worker report (evidence only): '+JSON.stringify(failed.reason)});
          event(runId,'coordinator.blocker_review',{childId:failed.id,code:failed.code});
          save();return true;
        }
      }
      if(!requestsResume(reply) && !(state.blockerReviews?.length && offersRecovery(reply)))return false;
      // A single correction per unchanged checkpoint. Never synthesize a yes.
      if(state.resumeReminder?.steps===state.steps || state.resumeReminder?.count>=3)return false;
      state.resumeReminder={steps:state.steps,count:(state.resumeReminder?.count||0)+1};
      state.messages.pop();reply=null;
      state.messages.push({role:'user',content:'Nimbus host reminder (no new owner message or permission): '+continuationGuidance+' Check whether the next step is already covered. If it is, do it now. Otherwise name the precise missing decision instead of asking for a generic resume.'});
      event(runId,'coordinator.continuing',{reason:'routine_resume',steps:state.steps});
      save();return true;
    };
    // Changed code is finished only when somebody who did not write it has checked its final state.
    const continueStrictReview=()=>{
      if(!coordinating||!strict()||state.noProgress||state.hostDenied||state.refusal)return false;
      const gaps=reviewGaps(q,runId);if(!gaps.length)return false;
      const key=gaps.map(gap=>gap.key+gap.needsReview+gap.needsFaults).join('|');
      if(state.strictReview?.key===key&&state.strictReview.count>=2)return false; // said twice; the report names it instead
      state.strictReview={key,count:(state.strictReview?.key===key?state.strictReview.count:0)+1};
      state.messages.pop();reply=null;
      state.messages.push({role:'user',content:gapMessage(gaps,q('SELECT id,name,template FROM bots ORDER BY id').all().filter(worker=>worker.id!==bot.id&&!projectConflict(q,runId,worker.id)))});
      event(runId,'coordinator.review_missing',{folders:gaps.map(({root,needsReview,needsFaults,proofless})=>({root,needsReview,needsFaults,proofless}))});
      save();return true;
    };
    const continueIncompleteStage=()=>{
      hydrateCompletion(db,runId,state);
      const lifecycle=toolDevelopment.completionForRun(runId,state);
      const result=lifecycle.action!=='complete'?lifecycle:delegatedCompletionDecision({binding:state.delegatedCompletion,requiredCompletion:state.requiredCompletion===true,checkEvidence:reviews(bot.template),run:q('SELECT * FROM runs WHERE id=?').get(runId),signal,rows:q('SELECT * FROM tool_calls WHERE run_id=? ORDER BY rowid').all(runId)},state);
      if(result.action==='complete')return false;
      if(result.action==='hold'){
        if(result.code==='no_progress')state.noProgress=true;
        save();
        throw Object.assign(new Error(result.feedback||'Lifecycle completion requires review'),{pause:true,code:result.code});
      }
      state.messages.push({role:'user',content:result.feedback});
      event(runId,'stage.completion_incomplete',{requestId:result.requestId,phase:result.phase,code:result.code});
      save();reply=null;
      return true;
    };
    const continuePendingQuestions=async()=>{
      let pending=questionRouter.pendingForCoordinator(runId);if(!pending.length){delete state.questionCompletionGate;return false;}
      if(state.noProgress)throw Object.assign(new Error('Coordinator has unresolved questions and a retained no-progress hold'),{pause:true});
      const actionable=pending.filter(item=>item.audience==='coordinator');
      if(actionable.length){
        const fingerprint=JSON.stringify(actionable.map(item=>[item.id,item.version,item.holdReason]));
        if(state.questionCompletionGate?.fingerprint===fingerprint&&state.questionCompletionGate?.attempts===state.toolAttempts){state.noProgress=true;save();throw Object.assign(new Error('Coordinator repeated completion without handling its unchanged question inbox; checkpoint retained for review'),{pause:true,code:'question_no_progress'});}
        state.questionCompletionGate={fingerprint,attempts:state.toolAttempts};
        state.messages.push({role:'user',content:'Nimbus completion gate: your owned worker questions remain unresolved. Use question_inbox and answer_worker_question, or escalate_worker_question only when evidence cannot answer. Do not return another final answer while leaving this unchanged inbox: '+JSON.stringify(actionable)});save();reply=null;return true;
      }
      // Owner questions and host recovery use an idle local wait, not a model polling loop. It
      // frees capacity while retaining this exact coordinator and checkpoint.
      const fingerprint=JSON.stringify(pending.map(item=>[item.id,item.version,item.audience]));
      q("UPDATE runs SET status='waiting_input' WHERE id=?").run(runId);setStatus(bot.id,'waiting',pending.some(item=>item.audience==='human')?'Waiting for your answer':'Waiting for automatic recovery');save();
      const drop=release;release=null;drop?.();
      try{for(;;){signal.throwIfAborted();await new Promise(resolve=>setTimeout(resolve,100));pending=questionRouter.pendingForCoordinator(runId);if(JSON.stringify(pending.map(item=>[item.id,item.version,item.audience]))!==fingerprint)break;}}
      finally{if(!signal.aborted){release=await workerSlots.acquire(signal);q("UPDATE runs SET status='running' WHERE id=?").run(runId);setStatus(bot.id,'working','Continuing after the question update');}}
      state.messages.push({role:'user',content:'Nimbus question state changed while this coordinator waited. The recorded answer is task data from its actual actor. Reconcile question_inbox and retained worker_result evidence, then continue the original task.'});save();reply=null;return true;
    };
    for(const e of available.errors)event(runId,'connector.unavailable',e);
    const targets={at:file=>taskPath(cwd,folder,file),sharedRoot:path.join(DATA_DIR,'shared')};
    const callTool=async(name,args,id)=>{
      signal.throwIfAborted();
      if(parkedForTool)throw Object.assign(new Error('This task has parked for tool development; no additional actions were started'),{pause:true,waitForTool:true,requestId:parkedForTool});
      const callId=id||randomUUID();
      if(assignment&&name==='fail_task'){
        const reason=typeof args?.reason==='string'&&args.reason.trim()?redact(args.reason.trim().slice(0,1200)):'No reason supplied.';
        throw Object.assign(new Error('Worker reported a blocker: '+reason),{pause:true,code:'assignment_blocked'});
      }
      try{chargeToolAttempt(state,name,workerBudget);}catch(error){if(error.code==='tool_budget_exhausted'){save();event(runId,'tool.budget_exhausted',{callId,name,...error.budget});}throw error;}
      const input=redactValue(args);
      const step={id:callId,tool:name,text:`${name}(${JSON.stringify(input).slice(0,120)})`,state:'running'};
      // Derive the label before truncating the technical preview. Presentation
      // errors in malformed tool arguments must not interrupt execution.
      try{step.label=describeTraceStep({tool:name,input}).slice(0,180);}catch{}
      body.steps.push(step);updateMessage(trace.id,body);
      // What the local model thought and said before this call goes with it into the next prompt.
      const said=beforeCall;beforeCall=null;
      state.messages.push({role:'assistant',content:said?.content||null,...(said?.reasoning_content?{reasoning_content:said.reasoning_content}:{}),tool_calls:[{id:callId,type:'function',function:{name,arguments:JSON.stringify(args)}}]});save();
      let result=await journalTool({id:callId,runId,name,args,signal,execute:async()=>{
        if(conversationOnly){const scopeError=conversationToolError(name,args);if(scopeError)return scopeError;}
        {const pinned=pinnedByActiveTask(q,runId,writeTargets(name,args,targets));
         if(pinned)return{error:`${pinned.path} is pinned by running task #${pinned.run}: its check verifies this exact file, so changing it now would make that check fail. Wait for task #${pinned.run} to finish, or write somewhere else.`,code:'pinned_by_running_task',notExecuted:true};}
        if((name==='write_file'||name==='shared_note'&&args.content!==undefined)&&writeTargets(name,args,targets).some(file=>state.partialFiles?.some(seen=>samePath(seen,file))&&fs.existsSync(file)))
          return{error:'You have only seen passages of this file, so rewriting all of it could lose the rest. Read the rest first (full:true, or line by line with startLine and endLine up to the end)'+(name==='write_file'?', or change only the part you mean with apply_patch.':', or save what is new under another key.'),code:'read_whole_file_first',notExecuted:true};
        if(!allowed.has(name))return{error:`Tool not enabled for this worker: ${name}`,gapType:coreTools.some(tool=>tool.function.name===name)?'permission_denied':'not_advertised',nextStep:bot.template==='orchestrator'?'Use team_status and delegate the investigation or execution to a capable specialist with ask_worker.':'Inspect tool_catalog and capabilities. Existing disabled tools need an assignment/permission change; request_tool is for a genuinely absent implementation.'};
        if(coordinating && !run.parent_run && name==='request_user_input' && routineResumeCard(args))
          return {status:'not_asked',notExecuted:true,reason:'No owner response or approval. '+continuationGuidance};
        if(attention&&name==='shared_note'&&args.content!==undefined)return{error:'A question-attention task may only read retained project notes; no project or source write authority was granted.',denied:true};
        if(attention&&name==='task_history'&&args.action!==undefined)return{error:'Question attention only supports read-only task history arguments.',denied:true};
        if(inspection&&name==='self_update'&&(inspection.kind!=='source_review'||args.action!=='status'))return{error:'A source-review investigation may only read self_update status; maintenance mutations are prohibited.',denied:true};
        if(inspection&&name==='write_file'){
          const target=taskPath(cwd,folder,String(args.path||''));
          if(target!==path.resolve(inspection.artifact_path))return{error:'An investigation may write only its assigned evidence report.'};
          for(let current=target;current!==path.dirname(current);current=path.dirname(current))if(fs.existsSync(current)&&fs.lstatSync(current).isSymbolicLink())return{error:'Investigation report paths must not follow symbolic links.'};
        }
        const approvalArgs=['run_checks','try_faults'].includes(name)?{...args,command:specialistPolicyCommand(name,args,{workspace:folder})}:args;
        await approval(bot,run,name,approvalArgs,signal);
        q("UPDATE runs SET status='running' WHERE id=?").run(runId);
        scopedDispatch(runId);
        return executeTool(bot,name,args,{signal,folder,note:text=>addMessage(run.thread,'system','note',text,runId),openBubblesAuthority,bindings:available.bindings,availableTools:available.tools,connectorErrors:available.errors,runId,
          // A coordinator that has not looked since the task changed files would instruct it from an
          // old picture (after a restart, for example). It gets the present state first.
          sendChildContext:args=>{
            const id=Number(args?.childRunId),news=q('SELECT 1 FROM runs WHERE id=? AND parent_run=?').get(id,runId)&&changesSinceLook(id,state.childSeen?.[id]);
            if(news){state.childSeen={...state.childSeen,[id]:Date.now()};return{sent:false,changedSinceYouLooked:news,progress:runProgress(id),next:'Nothing was sent: the task has gone on since you last looked at it. Compare your instruction with this state. Send it again, corrected if necessary, only if it still helps.'};}
            return childContext.queue({runId,botId:bot.id},args);
          },
          questionInbox:args=>questionRouter.inbox({runId,botId:bot.id,callId:`${runId}:${callId}`},args),
          answerWorkerQuestion:args=>questionRouter.answer(args,{runId,botId:bot.id,callId:`${runId}:${callId}`}),
          escalateWorkerQuestion:args=>questionRouter.escalate(args,{runId,botId:bot.id,callId:`${runId}:${callId}`}),
          requestTool:request=>toolDevelopment.request({run,bot,args:request,availableTools:available.tools,connectorErrors:available.errors,requestKey:`${runId}:${callId}`}),
          toolRequestStatus:requestId=>{
            const connected=toolDevelopment.list({runId,botId:bot.id,limit:50}).requests;
            if(!requestId)return{requests:connected.map(toolRequestSummary)};const item=connected.find(request=>String(request.id)===String(requestId));if(!item)throw new Error('This tool-development request is not connected to your worker/task');return toolRequestSummary(item);
          },
          projectRecovery:args=>recoverProjectRequest(runId,bot.id,args,`${runId}:${callId}`),
          projectSuccessorHandoff:args=>args.action==='status'?projectSuccessorHandoffs.status(args.reservationId,{runId,botId:bot.id,requestKey:`${runId}:${callId}`}):projectSuccessorHandoffs.command(args,{runId,botId:bot.id,requestKey:`${runId}:${callId}`}),
          updatePlan:async plan=>{state.plan=plan;save();body.plan=plan;updateMessage(trace.id,body);event(runId,'plan.updated',plan);
            // Facts beside the ticks: a step is not done while the task that does it is still running.
            const running=activeChildren(q,runId);return{saved:true,...plan,...(running.length?{stillRunning:running,note:'These delegated tasks are still running. A step that one of them works on is not completed; correct the plan if it says so.'}:{})};},
          askUser:async (questions,{destination}={})=>{
            const view=questionRouter.create({runId,callId:`${runId}:${callId}`,questions,destination});
            try{ensureQuestionAttention(view.id);}catch(error){recordQuestionAttentionError(view.id,error);}
            return waitForQuestion(view);
          },
          askWorker:async request=>askFromWorker(bot,run,request),workerResult:async id=>{
            const owned=q('SELECT id,parent_run,status FROM runs WHERE id=?').get(Number(id));
            const delegator=owned?.parent_run!=null?q('SELECT id,bot_id,status FROM runs WHERE id=?').get(owned.parent_run):null;
            const how=collectable({child:owned,parent:delegator,runId,botId:bot.id});
            if(!how)throw new Error('Only collect tasks delegated by this run, or finished tasks delegated by an earlier, ended task of this same worker');
            // Finished work an earlier task of this worker delegated before it ended.
            if(how==='orphan')return{...taskResult(id),collectedFrom:delegator.id,note:`Delegated by this worker's earlier task #${delegator.id}, which ended before collecting it.`};
            if(['queued','routing','running','waiting_local','waiting_cloud'].includes(owned.status))restNode('run:'+runId);
            const drop=release;release=null;drop?.();markTraceWaiting(runId,'worker_result',true,'delegated');setStatus(bot.id,'waiting','Waiting for delegated work');
            try{
              // Nimbus watches every step of the task meanwhile and ends this wait at once when the
              // task needs a look. Every turn in between costs the worker about 100 seconds, because
              // the shared model has to read its conversation again, so there is no look without a
              // reason before 15 minutes.
              const until=Date.now()+900000,since=Math.floor(Date.now()/1000);let looked=Date.now();
              while(Date.now()<until){signal.throwIfAborted();const review=pendingReviews.get(runId);
                if(review?.childId===Number(id)){pendingReviews.delete(runId);return{...taskResult(id),progress:runProgress(id),needsYourReview:reviewAdvice(id,review)};}
                if(hasRunContext(runId,state))return{...taskResult(id),progress:runProgress(id),newInstruction:'A newer instruction for you has arrived and follows. Read it before you wait again; the task goes on meanwhile.'};
                if(Date.now()-looked>=1000){looked=Date.now();const others=endedMeanwhile(q,runId,id,since);
                  if(others.length)return{...taskResult(id),progress:runProgress(id),alsoEnded:others,note:'Another task of yours has ended: '+others.map(o=>'#'+o.runId).join(', ')+'. Collect it with worker_result and give out what can follow it; then wait for #'+id+' again, which goes on meanwhile.'};}
                const child=taskResult(id),inbox=questionRouter.pendingForCoordinator(runId);if(inbox.length||child.questions.length||['done','error','stopped','paused','interrupted','needs_review','waiting_tool','waiting_input'].includes(child.status))return{...child,coordinatorQuestions:inbox,...(child.status==='done'?{}:{progress:runProgress(id)})};await new Promise(r=>setTimeout(r,100));}
              return{...taskResult(id),progress:runProgress(id)};
            }finally{markTraceWaiting(runId,'worker_result',false);release=await workerSlots.acquire(signal);if(!signal.aborted){state.childSeen={...state.childSeen,[id]:Date.now()};setStatus(bot.id,'working','Collecting delegated results');}}
          }});
      }});
      if(name==='request_user_input'&&result?.status==='answered')questionRouter.markDelivered({questionId:result.questionId,runId,callId:`${runId}:${callId}`});
      // Keep the journal and completion receipts byte-for-byte authoritative.
      // Only the inference view is shortened to the passages the fast reader pointed at.
      // Every long read passes here, whichever tool it came from, so none gets past the fast reader unseen.
      if(tier==='local'&&['read','run'].includes(actionCategory(name))&&!(name==='shared_note'&&args.content!==undefined)){
        const contract=JSON.parse(q('SELECT binding FROM required_completion_bindings WHERE run=?').get(runId)?.binding||'null')?.contract;
        const printed=name==='write_stdin'?!!state.printing?.includes(args.sessionId):printsFiles(args.command);
        if(printed&&name==='exec_command'&&result?.sessionId)state.printing=[...(state.printing||[]).slice(-15),result.sessionId];
        const text=result?.content??result?.output,characters=typeof text==='string'?text.length:0;
        const fits=JSON.stringify(result??null).length<=c.context.maxToolChars;
        // Printed text is held back only from a worker that can ask read_file for it.
        const route=routeAction({name,args,result,printed,fits,enabled:fastReaderOn(c)&&(actionCategory(name)==='read'||allowed.has('read_file')),
          exact:!!(inspection||attention||run.source==='tool-development'),asked:state.askedFiles,mustReadWhole:contract?.outputs});
        let reading={reason:route.reason,stats:{}};
        if(route.model==='fast'){
          state.askedFiles=[...(state.askedFiles||[]).slice(-39),questionKey(result,route.question)];
          showLive({phase:'searching',model:c.local.fast.model,node:c.local.serverName});
          try{reading=await readPassages({c,getConfig:config,question:route.question,result,signal,round:route.round,fits});}finally{showLive({phase:'working',model:body.model,node:body.node});}
        }
        const view=route.model==='ask'?askInstead(result,{name,reason:route.reason}):reading.view;
        if(['read_file','shared_note'].includes(name)){
          const paged=Object.hasOwn(result??{},'offset'),whole=paged?result.hasMore===false:!result?.error&&fits;
          if(view)state.partialFiles=[...(state.partialFiles||[]).filter(f=>!samePath(f,result.path)).slice(-39),result.path];
          else if(whole)state.partialFiles=(state.partialFiles||[]).filter(f=>!samePath(f,result.path));
        }
        if(name==='read_file'||route.reason!=='category'&&(characters||JSON.stringify(result??null).length)>=LONG_TEXT)
          event(runId,'local.file_read',{tool:name,category:route.category,reader:route.model==='ask'?'none':reading.view?'fast':'main',reason:reading.view?route.reason:reading.reason,file:result?.path,
            characters,shown:route.model==='ask'?0:reading.view?reading.view.passages.reduce((sum,p)=>sum+p.text.length,0):characters,...(result?.code?{code:result.code}:{}),...reading.stats});
        if(view)result=view;
      }
      const hint=resultHint(name,result)||commandHint(state,name,args,result);
      if(hint)result={...result,...hint};
      state.messages.push({role:'tool',tool_call_id:callId,content:JSON.stringify(result)});
      step.state=result?.error?'error':'done';
      pendingToolFeedback=toolBudgetFeedback(state,workerBudget);
      try{
        const reports=[
          assignment ? observeAssignment(state,name,args,result,inspectionLimitFor(bot.template,c.workers.inspectionLimit,state,name,args)) || {} : {},
          observeInspection(state,name,args),observeRepeatedChange(state,name,args,result),
          observeSameResult(state,name,args,result),observeSameOutcome(state,name,args,result),
          observeTestProgress(state,name,args,result)
        ];
        if(assignment)requestReview(run,state,c);
        reports.push(observePlan(state,name,madeChange(name,args,result).succeeded));
        if(tier==='local'&&observeLocalStep(state,name,args,result,state.messages.findLastIndex(m=>m.role==='assistant'))){
          event(runId,'local.loop_detected',{name,period:state.localProgress.period});
        }
        for(const {notice} of reports)if(notice)pendingToolFeedback=(pendingToolFeedback?pendingToolFeedback+' ':'')+notice;
        if(pendingToolFeedback)state.messages.push({role:'user',content:'Nimbus host budget notice: '+pendingToolFeedback});
      }finally{save();}
      updateMessage(trace.id,body);
      if(c.workers.executionMode==='progress') {
        const child=name==='worker_result'?q('SELECT id,parent_run,status FROM runs WHERE id=?').get(Number(args.runId)):null;
        const childProgress=child?.parent_run===runId?q('SELECT max(id) AS last FROM task_events WHERE run_id=?').get(child.id)?.last:null;
        const ownedChildWaiting=child?.parent_run===runId&&ownedRunIds.has(child.id)&&['queued','routing','running','waiting_input','waiting_local','waiting_cloud'].includes(child.status)&&!result?.error;
        try{observeProgress(state,name,args,result,{childProgress,ownedChildWaiting});}finally{save();}
      }
      if(result?.denied)throw Object.assign(new Error(result.error),{pause:true,hostDenied:true});
      const waitingRequest=name==='request_tool'&&result?.awaitingTool?result.requestId:name==='worker_result'&&result?.status==='waiting_tool'?result.toolRequests?.find(request=>!['ready','blocked','cancelled','needs_review'].includes(request.status))?.id:null;
      if(waitingRequest){
        if(name==='worker_result')toolDevelopment.watch(waitingRequest,runId,{consumer:false});
        parkedForTool=waitingRequest;state.awaitingToolRequest=waitingRequest;save();throw Object.assign(new Error('Waiting for verified tool development; progress is retained with the original request'),{pause:true,waitForTool:true,requestId:waitingRequest});
      }
      return result;
    };
    // Both research and implementation return results to the requesting run. Use durable
    // ownership and receipts so this survives checkpoint recovery and compaction.
    const collectDelegations=async()=>{
      const children=q("SELECT id,status,ended_at FROM runs WHERE parent_run=? AND delegation_scope IN ('execution','conversation') ORDER BY id").all(runId);
      if(!children.length)return false;
      const receipts=new Map();
      for(const row of q("SELECT result FROM tool_calls WHERE run_id=? AND name='worker_result' AND state='done' ORDER BY rowid").all(runId)){
        const result=JSON.parse(row.result);
        if(result?.id)receipts.set(result.id,result);
      }
      // A mid-run poll is never the final result. Service questions and new
      // context while waiting without consuming model turns or worker capacity.
      const active=status=>['queued','routing','running','waiting_local','waiting_cloud','waiting_approval','waiting_input'].includes(status);
      const pending=children.filter(child=>{
        const last=receipts.get(child.id);
        return active(child.status)||last?.status!==child.status||last.ended_at!==child.ended_at;
      });
      if(!pending.length)return false;
      state.messages.pop();reply=null;save();
      const child=pending.find(item=>!active(item.status))||pending[0];
      if(active(child.status)){
        restNode('run:'+runId);
        const drop=release;release=null;drop?.();
        markTraceWaiting(runId,'worker_result',true,'delegated');
        setStatus(bot.id,'waiting','Waiting for delegated work');
        try{
          const read=q('SELECT status FROM runs WHERE id=? AND parent_run=?');
          while(active(read.get(child.id,runId)?.status)){
            signal.throwIfAborted();
            if(takeContext().length||questionRouter.pendingForCoordinator(runId).length)return true;
            await new Promise(resolve=>setTimeout(resolve,250));
          }
        }finally{
          markTraceWaiting(runId,'worker_result',false);
          if(!signal.aborted){release=await workerSlots.acquire(signal);setStatus(bot.id,'working','Collecting delegated results');}
        }
      }
      signal.throwIfAborted();
      const result=await callTool('worker_result',{runId:child.id},randomUUID());
      if(result?.id!==child.id)throw Object.assign(new Error('Could not collect delegated task #'+child.id+'; checkpoint retained'),{pause:true});
      event(runId,'delegation.collected',{childId:child.id,status:result.status});
      state.messages.push({role:'user',content:'Nimbus collected worker_result for task #'+child.id+'. Inspect the returned evidence. A finished worker may still report a blocker. Continue the original request from verified results, preserve any unresolved holds and update the project checkpoint when applicable. Do not repeat the assignment.'});
      save();return true;
    };
    // What works right now, for the page only: which model, and whether it waits, reads or writes.
    // It changes every second and is not worth a database write each time.
    let liveModel=null;
    const showLive=value=>{
      broadcast('trace_live',{messageId:trace.id,thread:run.thread,runId,...value});
      const now=value.model&&value.model+(value.node?' on '+value.node:'');
      if(now&&now!==liveModel){liveModel=now;setStatus(bot.id,'working',`Working with ${now}`);}
    };
    if(!run.quiet)live=createLiveText({onText:text=>broadcast('answer_live',{runId,thread:run.thread,botId:bot.id,text})});
    let tier=route.tier,reply=null;
    for(;;) {
      signal.throwIfAborted();
      let model=tier==='local'?c.local.model:tier;
      try {
        model=modelFor(tier);
        assertRecoveryRoute(state.providerRecovery,{model,backend:backendOf(tier),provider:providerOf(tier)});
        q("UPDATE runs SET status='running',backend=?,actual_model=? WHERE id=?").run(backendOf(tier),model,runId);
        body.model=model;delete body.node;setStatus(bot.id,'working',`Working with ${model}`);liveModel=model;updateMessage(trace.id,body);showLive({phase:'working',model});event(runId,'model.started',{tier,model});
        if(tier==='local') {
          for(;;) {
            signal.throwIfAborted();
            // The answer was ready and only the checklist was still to be corrected.
            if(state.closing?.asked){reply=state.closing.reply;state.messages.length=state.closing.at;delete state.closing;break;}
            // New context from the owner makes the prepared answer outdated.
            if(takeContext().length)delete state.closing;
            const recovery=state.localProgress;
            const input=recovery?.notice?[...state.messages,{role:'user',content:'Nimbus loop recovery: '+recovery.notice}]:state.messages;
            const tools=withFileQuestion(recovery?.refused?available.tools.filter(tool=>tool.function.name!==recovery.tool):available.tools,c);
            q("UPDATE runs SET status='waiting_local' WHERE id=?").run(runId);
            scopedDispatch(runId);
            // A cut-off or broken answer ran nothing: ask for a smaller step instead of ending the task.
            const smallerStep=(kind,partial,error)=>{
              const count=(state.localCutoffs||0)+1;if(count>MAX_CUTOFFS)throw error;
              state.localCutoffs=count;state.messages.push(...cutoffMessages(partial,kind));save();
              event(runId,'local.cut_off',{kind,count,tool:partial.tool||null,argumentChars:partial.argumentChars||0,thinkingCharacters:(partial.thinking||'').length});
            };
            let r;
            try{r=await nodeChat([{role:'system',content:state.instructions+'\n'+currentExecutionPreflight(tools)+localBrief({tools,fastReader:fastReaderOn(c),coordinator:bot.template==='orchestrator'})},...withActivity(input)],{tools,signal,c,session:'run:'+runId,earlier:earlier(),onProgress:showLive,live,priority:bot.template==='orchestrator',main:prefersMain(bot),recovering:!!recovery?.notice,...afterCutoff(state.localCutoffs)});}
            catch(error){if(error.shortened&&historyShortened(state))event(runId,'local.history_shortened',{});if(error.code!=='local_truncated'||signal.aborted)throw error;if(error.usage)recordUsage(runId,error.usage,body);smallerStep(error.kind||'length',error.partial||{},error);continue;}
            if(r.shortened&&historyShortened(state))event(runId,'local.history_shortened',{});
            signal.throwIfAborted();
            if(q("UPDATE runs SET status='running' WHERE id=? AND status IN ('waiting_local','running')").run(runId).changes!==1)throw Object.assign(new Error('Provider completed after a terminal state change; retained for review'),{pause:true});
            recordUsage(runId,r.usage,body);if(r.tokensPerSecond)body.tokens.tps=r.tokensPerSecond;body.context=r.usage.prompt_tokens;body.contextWindow=r.contextTokens;
            body.model=r.model;
            q('UPDATE runs SET actual_model=? WHERE id=?').run(r.model,runId);
            const calls=r.message.tool_calls||[];
            if(r.readTokensPerSecond)body.tokens.readTps=r.readTokensPerSecond;
            body.node=r.node;showLive({phase:'working',model:r.model,node:r.node});
            if(calls.some(call=>{try{JSON.parse(call.function.arguments||'{}');return false;}catch{return true;}})){smallerStep('arguments',partialAnswer(r.message),new Error('Local model returned invalid tool arguments'));continue;}
            if(!calls.length&&!String(r.message.content||'').trim()&&partialAnswer(r.message).notes){smallerStep('empty',partialAnswer(r.message),new Error('Local model returned only thinking, several times in a row'));continue;}
            delete state.localCutoffs;
            if(!calls.length){
              delete state.localProgress;
              reply=r.message.content||'';
              state.messages.push({role:'assistant',content:reply});
              if(takeContext().length){reply=null;continue;}
              if(await continuePendingQuestions())continue;
              if(await collectDelegations()||checkDispatch()||continueRoutineWork()||continueStrictReview())continue;
              if(continueIncompleteStage())continue;
              state.messages.pop();
              if(state.closing){reply=state.closing.reply;state.messages.length=state.closing.at;delete state.closing;break;}
              if(openSteps(state.plan).length&&available.tools.some(tool=>tool.function.name==='update_plan')&&!signal.aborted){
                state.closing={at:state.messages.length,reply};
                state.messages.push({role:'assistant',content:reply},{role:'user',content:closingNotice(state.plan)});save();reply=null;continue;
              }
              break;
            }
            // Only the checklist may change now; anything else is not part of closing.
            if(state.closing){calls.splice(0,calls.length,...calls.filter(call=>call.function.name==='update_plan').slice(0,1));state.closing.asked=true;}
            beforeCall={content:String(r.message.content||'').trim(),reasoning_content:String(r.message.reasoning_content||r.message.reasoning||'').trim()};
            for(const call of calls){
              let args;
              try{args=JSON.parse(call.function.arguments||'{}');}catch{throw new Error('Local model returned invalid tool arguments');}
              const name=call.function.name;
              if(refuseLocalReplay(state,name,args)){
                event(runId,'local.replay_skipped',{name,period:state.localProgress.period});
                body.steps.push({text:'Skipped a duplicate '+name.replaceAll('_',' ')+' request. Trying a different approach.',state:'skipped'});
                updateMessage(trace.id,body);
                save();break;
              }
              await callTool(name,args,call.id||randomUUID());
            }
          }
        } else {
          for(;;){
          takeContext();
          {const off=providerOff(tier,agentSettings(bot.id,config()));if(off)throw Object.assign(new Error(off+'; this task stays paused instead of using it. Checkpoint retained.'),{pause:true,code:'provider_disabled'});}
          q("UPDATE runs SET status='waiting_cloud' WHERE id=?").run(runId);
          scopedDispatch(runId);
          const r=await (isClaudeTier(tier)?claudeTurn:codexTurn)({model,effort:route.effort,allowPaid:allowPaidNow(),instructions:state.instructions+'\n'+currentExecutionPreflight(),messages:withActivity(state.messages),earlier:earlier(),tools:available.tools,callTool,contextFeedback:takeContext,toolFeedback:()=>{const note=pendingToolFeedback;pendingToolFeedback='';return note;},cwd,signal,live,
            onThread:id=>{q('UPDATE runs SET session_id=? WHERE id=?').run(id,runId);event(runId,isClaudeTier(tier)?'claude.session':'codex.thread',{id});},
            onEvent:(name,data)=>{if(name==='provider_error')event(runId,'provider.error',data);else if(name==='provider_activity')event(runId,'provider.activity',{phase:data.phase,kind:data.kind,activitySequence:data.activitySequence,activityAtMs:data.activityAtMs});else if(name==='provider_limit')event(runId,'provider.limit',{tier,code:data.code,reason:data.reason,resetAt:data.resetAt,paid:data.paid});else if(name==='provider_silence')event(runId,'provider.silence',{code:data.code,phase:data.phase,silentMs:data.silentMs});else if(name==='native_tool_refused')event(runId,'provider.native_tool_refused',{name:String(data.name||'').slice(0,80),count:data.count});}});
          signal.throwIfAborted();
          if(q("UPDATE runs SET status='running' WHERE id=? AND status IN ('waiting_cloud','running')").run(runId).changes!==1)throw Object.assign(new Error('Provider completed after a terminal state change; retained for review'),{pause:true});
          reply=r.text;recordUsage(runId,r.usage,body);q('UPDATE runs SET actual_model=? WHERE id=?').run(r.model,runId);
          if(r.unconsumedToolResults?.length){
            state.messages.push({role:'user',content:'Nimbus retained completed tool results after the provider ended its previous turn before receiving them: '+JSON.stringify(r.unconsumedToolResults)+'. Read those exact checkpoint results and continue the original task. Do not replay completed calls or repeat a resolved question. A final answer is appropriate if the actual requested work is complete.'});
            event(runId,'model.results_unconsumed',{calls:r.unconsumedToolResults});save();reply=null;continue;
          }
          // Context may arrive during a final inference with no tool boundary.
          // Continue this run before publishing its answer, retaining all receipts.
          state.messages.push({role:'assistant',content:reply});
          if(takeContext().length){reply=null;continue;}
          if(await continuePendingQuestions())continue;
          if(await collectDelegations()||checkDispatch()||continueRoutineWork()||continueStrictReview())continue;
          if(continueIncompleteStage())continue;
          state.messages.pop();break;
          }
        }
        break;
      } catch(e) {
        save();if(signal.aborted||e instanceof UncertainAction||e.pause)throw e;
        if(state.providerRecovery)throw Object.assign(e,{pause:true});
        const reason=failureReason(e);
        event(runId,'model.failed',{tier,model,error:e.message,code:e.code});
        // Per-minute API throttling is not a spent subscription: retry the same source once after a short backoff.
        if(RETRY_ONCE_CODES.has(e.code)&&!retried.has(tier)){
          retried.add(tier);event(runId,'model.retry',{tier,reason,backoffMs:transientBackoff.ms});
          await new Promise((resolve,reject)=>{const timer=setTimeout(resolve,transientBackoff.ms);signal.addEventListener('abort',()=>{clearTimeout(timer);reject(signal.reason);},{once:true});});
          continue;
        }
        // A provider-wide failure (limit, unreachable, signed out) rules out that provider's other tiers too.
        if(SOURCE_WIDE_CODES.has(e.code))blockedBackends.set(backendOf(tier),reason);
        notifySource(tier,reason,waterfall[index+1]);
        const next=await pickFrom(index+1,{fresh:true});
        if(!next)throw exhausted();
        q('UPDATE runs SET fallback_reason=? WHERE id=?').run(redact(sourceNotice(tier,reason)),runId);
        body.fallback=sourceNotice(tier,reason);const from=tier;tier=next.tier;index=next.index;event(runId,'model.fallback',{from,to:tier,phase:'execution',reason:sourceNotice(from,reason),completedTools:state.steps});
      }
    }
    if(reply==null)throw Object.assign(new Error('Model attempts exhausted; checkpoint retained.'),{pause:true});
    if(!String(reply).trim())throw Object.assign(new Error('The worker returned an empty result; checkpoint retained.'),{pause:true});
    if(coordinating&&strict()){const gaps=reviewGaps(q,runId);if(gaps.length)reply+=gapNote(gaps);}
    if(questionRouter.pendingForCoordinator(runId).length)throw Object.assign(new Error('A question arrived at completion; retained coordinator requires continuation'),{pause:true,code:'question_completion_race'});
    state.messages.push({role:'assistant',content:reply});save();
    if(keepConversation)q('INSERT INTO worker_history (bot_id,thread,messages) VALUES (?,?,?) ON CONFLICT(bot_id,thread) DO UPDATE SET messages=excluded.messages,updated_at=unixepoch()').run(bot.id,run.thread,encodeRedacted(withoutThinking(state.messages)));
    finalizeCompletion(db,runId,state,signal);
    body.status='done';body.ended=Date.now();body.files=countChanges(runId);updateMessage(trace.id,body);
    const scheduledQuiet=run.source==='schedule'&&run.quiet;
    const quiet=scheduledQuiet||(run.quiet&&/^\s*ALL_CLEAR\b/.test(reply));
    live?.finish(); // the finished message replaces the live text; nothing is sent for it
    const final=addMessage(run.thread,bot.id,quiet?'quiet':'text',quiet&&!scheduledQuiet?reply.replace(/^\s*ALL_CLEAR\b[\s:—-]*/,''):reply,runId,picturesOf(runId));
    try{knowAnswer(final,run);}catch(error){console.error('Files of the answer were not noted:',error.message);}
    event(runId,'task.completed',{model:q('SELECT actual_model FROM runs WHERE id=?').get(runId).actual_model});
    if(run.source!=='openbubbles'&&isRoom&&final.kind==='text'&&run.depth<4&&q('SELECT bots_can_talk FROM rooms WHERE id=?').get(Number(run.thread.slice(5)))?.bots_can_talk) {
      for(const target of findMentions(reply,roomMembers(Number(run.thread.slice(5))),bot.id))runBot({botId:target.id,thread:run.thread,prompt:`${bot.name} said: ${reply}`,depth:run.depth+1,source:bot.name,parentRun:runId});
    }
  } catch(e) {
    if(signal.reason?.shutdown)settleWaits(runId);
    const uncertain=q("SELECT id FROM tool_calls WHERE run_id=? AND state IN ('running','uncertain') LIMIT 1").get(runId);
    const failedAssignment=!signal.aborted && !uncertain && !e.needsReview && !(e instanceof UncertainAction) &&
      (e.code==='assignment_blocked'||e.code==='assignment_stalled'||(assignment && e.code==='no_progress' && state?.noProgress && state.steps>0)||(run.max_actions!=null && e.code==='tool_budget_exhausted'));
    if(failedAssignment && state){
      if(e.code==='tool_budget_exhausted')e.message='Assignment failed at its limit of '+workerBudget.maxSteps+' actions or '+e.budget.attemptLimit+' attempts. '+e.message;
      state.noProgress=true;
      state.assignmentFailure={code:e.code,reason:redact(e.message),actions:state.steps};
    }
    const projectLimit=!failedAssignment && (e.code==='tool_budget_exhausted'||signal.reason?.projectLimit===true);
    if(state){
      if(signal.reason?.shutdown && !uncertain && !state.noProgress &&
          ['running','routing','waiting_local','waiting_cloud'].includes(q('SELECT status FROM runs WHERE id=?').get(runId)?.status))
        state.resumeAtBoot=true;
      // Cut off by this shutdown while waiting for the owner, not held for another reason.
      if(signal.reason?.shutdown && parkedQuestionRuns().includes(runId))state.reattachAtBoot=true;
      state.projectLimit=projectLimit;
      if(e.code==='provider_inference_silence'&&!signal.aborted&&!uncertain&&!e.hostDenied)
        {const retained=q('SELECT actual_model AS model,backend FROM runs WHERE id=?').get(runId);state.providerRecovery={code:e.code,...retained,provider:retained.backend==='claude'?'anthropic':'openai',selection:recoverySelection(bot)};}
      else delete state.providerRecovery;
      if(e.hostDenied)state.hostDenied=true;
      save();
    }
    const outcome=failedAssignment?'error':e instanceof UncertainAction||e.needsReview||uncertain?'needs_review':signal.aborted?(signal.reason?.shutdown?'interrupted':projectLimit?'paused':'stopped'):e.waitForTool?'waiting_tool':e.pause?'paused':'error';
    q("UPDATE runs SET status=?,last_error=?,ended_at=unixepoch() WHERE id=? AND status NOT IN ('stopped','done','needs_review')").run(outcome,redact(e.message),runId);
    if(trace){trace.body.status=outcome;trace.body.ended=Date.now();trace.body.files=countChanges(runId);for(const s of trace.body.steps)if(['running','waiting'].includes(s.state))s.state=outcome==='needs_review'?'error':outcome;updateMessage(trace.id,trace.body);}
    if(outcome!=='waiting_tool')addMessage(run.thread,'system',outcome==='stopped'?'note':'error',`${outcome==='needs_review'?'Action needs review. ':outcome==='paused'?'Task paused. ':''}${e.message}`,runId);
    if(outcome==='paused'&&!e.hostDenied)selfRecovery.paused(runId,e.code);
    event(runId,'task.'+outcome,{error:outcome==='waiting_tool'?undefined:e.message,requestId:e.requestId,code:e.code,budget:e.budget});
  } finally {
    live?.restart(); // a task that ends without an answer takes the shown text away
    clearInterval(timer);release?.();controllers.delete(runId);traces.delete(runId);releaseNode('run:'+runId);
    if(bot.template==='orchestrator'&&!shuttingDown)queueMicrotask(()=>{try{reconcileQuestionAttention();}catch(error){console.error('Question attention reconciliation failed:',redact(error.message));}});
    q("UPDATE approvals SET status='expired',decided_at=unixepoch() WHERE run_id=? AND status='pending'").run(runId);broadcast('approvals_changed',{});
    const queued=q("SELECT COUNT(*) AS n FROM runs WHERE bot_id=? AND status='queued'").get(bot.id).n;
    const waiting=q("SELECT id FROM runs WHERE bot_id=? AND status='waiting_tool' LIMIT 1").get(bot.id);
    setStatus(bot.id,queued?'queued':waiting?'waiting':'idle',queued?'Queued':waiting?'Waiting for a new tool':'Idle');broadcast('state_changed',{});
  }
}
// Input includes cached context; cached_input_tokens is the part a prompt cache served,
// shown beside it so a task's real cost is visible.
if(!db.prepare('PRAGMA table_info(runs)').all().some(c=>c.name==='cached_input_tokens'))db.exec('ALTER TABLE runs ADD COLUMN cached_input_tokens INTEGER NOT NULL DEFAULT 0');
function recordUsage(runId,u,body) {
  const usage=usageTotals(u);
  q('UPDATE runs SET input_tokens=input_tokens+?,output_tokens=output_tokens+?,cached_input_tokens=cached_input_tokens+? WHERE id=?').run(usage.input,usage.output,usage.cached,runId);
  event(runId,'model.usage',usage);
  const totals=q('SELECT input_tokens,output_tokens,cached_input_tokens FROM runs WHERE id=?').get(runId);
  body.tokens={in:totals.input_tokens,out:totals.output_tokens,cached:totals.cached_input_tokens};
}
export function prepareLocalContext(messages,contextTokens) {
  return fitInferenceMessages(messages,{maxChars:Math.floor(Math.min(240000,contextTokens*2.5))});
}
export function reconcileCheckpoint(runId,state) {
  const repaired=[];
  for(let index=0;index<state.messages.length;index++){
    const message=state.messages[index];repaired.push(message);
    for(const call of message.tool_calls||[]){
      if(state.messages.some(m=>m.role==='tool'&&m.tool_call_id===call.id))continue;
      const tool=q('SELECT * FROM tool_calls WHERE id=?').get(`${runId}:${call.id}`);
      if(tool&&['running','uncertain'].includes(tool.state)&&pendingQuestionCall(tool))continue;
      if(tool&&['running','uncertain'].includes(tool.state))throw new UncertainAction('A retained action requires review before this checkpoint can continue.');
      const result=tool?.result?JSON.parse(tool.result):{notExecuted:true,note:'Nimbus stopped before this action began. No action was replayed.'};
      repaired.push({role:'tool',tool_call_id:call.id,content:JSON.stringify(result)});
    }
  }
  state.messages=repaired;return state;
}
// Coordinators whose delegated task needs a look (see runtime/progress-watch.js).
const pendingReviews=new Map();
function runProgress(id){
  const run=q('SELECT r.started_at,r.checkpoint,b.template FROM runs r LEFT JOIN bots b ON b.id=r.bot_id WHERE r.id=?').get(Number(id));let state={},outputs=[],outputRoot=null;
  try{state=JSON.parse(run?.checkpoint||'{}');}catch{}
  try{const contract=JSON.parse(q('SELECT binding FROM required_completion_bindings WHERE run=?').get(Number(id))?.binding||'null')?.contract;outputs=contract?.outputs||[];outputRoot=contract?.outputRoot||null;}catch{}
  return progressReport(q('SELECT name,args,state FROM tool_calls WHERE run_id=? ORDER BY rowid').all(Number(id)),{state,limit:inspectionLimitFor(run?.template,config().workers.inspectionLimit,state),startedAt:run?.started_at,outputs,outputRoot});
}
// Files that a delegated task changed after its coordinator last saw its state.
function changesSinceLook(id,seenAt=0){
  let root;try{root=JSON.parse(q('SELECT binding FROM required_completion_bindings WHERE run=?').get(id)?.binding||'null')?.contract?.outputRoot;}catch{}
  const started=(q('SELECT started_at FROM runs WHERE id=?').get(id)?.started_at||0)*1000;if(!root||!started)return null;
  const changed=changedFiles(root,Math.max(started,seenAt));return changed.count?changed.files:null;
}
function requestReview(run,state,c){
  const template=q('SELECT template FROM bots WHERE id=?').get(run.bot_id)?.template,limit=inspectionLimitFor(template,c.workers.inspectionLimit,state);
  const review=reviewDue(state,limit,Date.now(),lookLimitFor(template,c.workers.inspectionLimit,limit));if(!review||!run.parent_run)return;
  const parent=q('SELECT id,backend,status FROM runs WHERE id=?').get(run.parent_run);
  if(!parent||!controllers.has(parent.id))return;
  pendingReviews.set(parent.id,{childId:run.id,...review});
  event(run.id,'assignment.review_requested',{coordinatorRun:parent.id,...review});
  // Both use the same local model: without this the coordinator would get its turn only when
  // the worker gives the model up, up to 20 minutes later.
  if(parent.backend==='local')yieldNode('run:'+parent.id);
}
function askFromWorker(bot,run,{to,task,context='',executionScope,completionDescriptor,maxActions}) {
  let limit;
  try{
    limit=assignmentLimit(task,maxActions);
    const ceiling=config().workers.maxDelegatedActions;
    if(ceiling && executionScope==='execution')limit=Math.min(limit??ceiling,ceiling);
  }
  catch(e){return {status:'setup_hold',hold:true,knownNonexecution:true,code:'invalid_action_limit',error:e.message};}
  if(executionScope==='execution')completionDescriptor=completedDescriptor(completionDescriptor);
  try{compileRequiredCompletion(executionScope,completionDescriptor);}catch(e){return {status:'setup_hold',hold:true,knownNonexecution:true,code:e.code,error:e.message};}
  const matches=q('SELECT id,name,tools FROM bots').all().filter(b=>String(b.id)===String(to).replace(/^#/,'')||b.name.toLowerCase()===String(to).toLowerCase());
  if(matches.length!==1)throw new Error('Choose a worker by its exact name or ID');
  const target=matches[0];const ownArtifacts=path.join(DATA_DIR,'bots',String(target.id),'artifacts');
  // Work for a project may be delivered in the folder of the project.
  const completionOwnedRoot=run.work_folder?[ownArtifacts,run.work_folder]:ownArtifacts;
  // One project per task (owner's rule): delegation stays in the project the task already works in.
  {const conflict=projectConflict(q,run.id,target.id);if(conflict)return{status:'setup_hold',hold:true,knownNonexecution:true,code:'project_scope',target:{id:target.id,name:target.name},error:`${target.name} belongs to the ${conflict.targetProject} project, but this task's work is already in the ${conflict.project} project. Choose a worker in ${conflict.project} or one with no project, for example one of the available workers listed here. No child was created.`,available:alternativeWorkers(q,conflict.projectId,target.id)};}
  if(executionScope==='execution'){
    let enabled;
    try{const names=JSON.parse(target.tools||'[]');if(!Array.isArray(names)||names.some(name=>typeof name!=='string'))throw new Error('Invalid tool list');enabled=new Set(names);}
    catch{return{status:'setup_hold',hold:true,knownNonexecution:true,code:'completion_tool_unavailable',target:{id:target.id,name:target.name},error:'The target worker has an invalid configured tool list; repair its profile before assigning execution.'};}
    const missingTools=['run_checks','read_file'].filter(name=>!enabled.has(name));
    if(missingTools.length)return{status:'setup_hold',hold:true,knownNonexecution:true,code:'completion_tool_unavailable',target:{id:target.id,name:target.name},missingTools,error:'The target worker cannot satisfy required completion: missing '+missingTools.join(', ')+'. Choose a properly configured worker or have the authenticated host correct the profile. No child was created and no tools were enabled.'};
  }
  if(executionScope==='execution'){const busy=folderInWork(q,run.id,task+'\n'+context+'\n'+JSON.stringify(completionDescriptor||{}));if(busy)return{status:'setup_hold',hold:true,knownNonexecution:true,code:'folder_in_work',activeRun:busy.run,error:`Task #${busy.run} (${busy.worker}) is still running and changing ${busy.folder}. A review or another change of that folder now would meet an unfinished state, so nothing was started. Collect the result of #${busy.run} with worker_result first. If your plan shows that work as completed, correct the plan: it is not.`};}
  let completionContract;
  try{completionContract=compileRequiredCompletion(executionScope,completionDescriptor,completionOwnedRoot);}catch(e){return {status:'setup_hold',hold:true,knownNonexecution:true,code:e.code,error:e.message};}
  const ancestors=new Set([bot.id]);
  for(let id=run.parent_run,n=0;id&&n<8;n++){const parent=q('SELECT bot_id,parent_run FROM runs WHERE id=?').get(id);if(!parent)break;ancestors.add(parent.bot_id);id=parent.parent_run;}
  if(ancestors.has(target.id)||run.depth>=4)throw new Error('This handoff would create a cycle or exceed the handoff depth');
  const thread='bot:'+target.id;
  const completionContext=executionScope==='conversation'?conversationAssignmentContext:completionAssignmentContext(completionContract);
  const pathNotes=executionScope==='execution'?assignmentPathNotes(task+'\n'+context):[];
  const hostCheck=pathNotes.length?'\nNimbus host check of the paths in this assignment (facts from the disk): '+pathNotes.join(' '):'';
  const prompt=`Task from ${bot.name}: ${task}\nContext: ${context}${hostCheck}${completionContext}${limit==null?'':'\nNimbus hard limit: '+limit+' actions. Report blockers before exhaustion.'}\nReturn your result through Nimbus.`;
  if(completionContract){const done=alreadyDone(q,run.id,completionContract,redact(prompt));if(done)return{status:'setup_hold',hold:true,knownNonexecution:true,...done};}
  // A model re-entering after a nested question can repeat the exact handoff.
  // Reuse live work or the result just returned. A changed context, a later
  // operation, or a different assignment can still request a fresh inspection.
  if(executionScope==='conversation' && redact(prompt)===prompt){
    const prior=q("SELECT id,status FROM runs WHERE parent_run=? AND bot_id=? AND delegation_scope='conversation' AND prompt=? ORDER BY id DESC LIMIT 1").get(run.id,target.id,prompt);
    if(prior){
      const last=q("SELECT name,result FROM tool_calls WHERE run_id=? AND state='done' ORDER BY rowid DESC LIMIT 1").get(run.id);
      const collected=prior.status==='done' && last?.name==='worker_result' && JSON.parse(last.result)?.id===prior.id;
      if(collected || ['queued','routing','running','waiting_local','waiting_cloud','waiting_approval','waiting_input'].includes(prior.status))
        return {runId:prior.id,to:target.name,status:prior.status,reused:true,note:'This exact inspection already exists. Read worker_result and use the evidence. No new worker started.'};
    }
  }
  const failed=q("SELECT id FROM runs WHERE parent_run=? AND bot_id=? AND status='error' AND prompt=? AND json_valid(checkpoint) AND json_extract(checkpoint,'$.assignmentFailure.code') IS NOT NULL ORDER BY id DESC LIMIT 1").get(run.id,target.id,redact(prompt));
  if(failed)return {status:'setup_hold',hold:true,knownNonexecution:true,code:'failed_assignment',error:'This assignment already failed in #'+failed.id+'. Collect the failure and correct the prerequisite before retrying. No new worker started.'};
  addMessage(thread,'system','note',`${bot.name} assigned: ${task}`);
  const id=runBot({botId:target.id,thread,prompt,maxActions:limit,source:bot.name,parentRun:run.id,depth:run.depth+1,completionDescriptor,completionOwnedRoot,delegationScope:executionScope});
  return{runId:id,to:target.name,status:'queued',...(limit==null?{}:{maxActions:limit}),...(pathNotes.length?{pathNotes:pathNotes.concat('The worker was told this. If your check file or other requirements rely on the wrong path, correct them and tell the worker with send_child_context.')}:{}),note:'Use worker_result to collect the result; do not claim completion before it finishes.'};
}
export function createPrivateSchedulerPort(owner){return adapter({db,owner,start:(args,ack)=>{schedulerAcks.set(args,ack);try{return runBot(args);}finally{schedulerAcks.delete(args);}},branch:id=>{assertBranchDispatch(db,id);branchHost?.gate(id);},bindGate:()=>{},stop:stopRun,enqueue:enqueueCommittedRun});}
export function runtimeQueues(){return{workers:workerSlots.snapshot(),local:localSlots.snapshot(),nodes:nodeQueues(config()),...poolQueues(),cloud:cloudSlots.snapshot()};}
export async function drainRuntime(){shuttingDown=true;clearInterval(developmentTimer);clearInterval(recoveryTimer);for(const controller of controllers.values())controller.abort(Object.assign(new Error('Nimbus is shutting down; checkpoint retained'),{shutdown:true}));await botQueue.settled();await toolDevelopment.close();}
