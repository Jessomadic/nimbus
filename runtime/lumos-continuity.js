// Owner-facing continuity for Lumos "resume" requests.
//
// A bare "resume work" used to go through the topic classifier like any other
// text, so a classifier failure or a wrong guess started an empty topic, and even
// in the right topic a paused or failed run left nothing behind (worker history is
// only written on success). This module decides, deterministically and before any
// classifier, whether a message is a standalone request to resume, which earlier
// request it may refer to, and what bounded context Lumos may tell the owner.
//
// Safety rules (context only):
// - A bare resume never starts work. Lumos answers directly in the same chat with
//   an app-generated status note: no model run, no tools (not even read-only), no
//   worker history write and no change to the earlier run. The earlier run is never
//   requeued, replayed, promoted or edited, and its old prompt is never treated as
//   authorization. Whatever the owner asks next is an ordinary new request.
// - The note carries a bounded, redacted copy of the owner's original request, the
//   current state, the saved plan progress and the next planned step. Tool names,
//   arguments, results and logs are never included; if actions already completed,
//   the note only says that some actions already ran.
// - Held states (approval, question, review, uncertain or refused actions, a work
//   limit, unknown state) and host-owned continuations get their own wording.
import {redact} from '../redact.js';

// Name of the fenced prompt block the earlier (R1) design injected into a new run.
// Nothing produces it any more; it stays exported so tests can assert its absence.
export const RECOVERED_TAG='recovered-task-context';
export const RESUME_MAX_AGE=72*3600;          // seconds; older requests are stale
export const RESUME_SCAN_DEPTH=6;             // newest owner requests examined per topic
const ACTIVE=new Set(['queued','routing','running','waiting_local','waiting_cloud','waiting_tool']);
const RECOVERABLE=new Set(['paused','error','interrupted']);

// --- Recognition ---------------------------------------------------------------
const OBJECT='(?:it|that|this|work|working|the work|my work|your work|our work|the task|my task|that task|this task|the last task|the previous task|the request|my request|that request|the job|what you were doing|what you were working on)';
const LEFT_OFF='(?:from )?where (?:you|we|i) (?:left off|stopped|paused|were)';
const CORE=new RegExp('^(?:'+[
  `resume(?: ${OBJECT})?(?: ${LEFT_OFF})?`,
  `resume ${LEFT_OFF}`,
  `(?:continue|carry on|pick up|keep going)(?: ${OBJECT})? ${LEFT_OFF}`,
  `(?:continue|carry on)(?: with)? ${OBJECT.replace('(?:it|that|this|','(?:')}`,
  `pick (?:${OBJECT.replace('(?:it|that|this|','(?:')}) (?:back )?up`,
  `pick up ${OBJECT.replace('(?:it|that|this|','(?:')}`,
  'where were we',
  'keep working(?: on (?:it|that|the task|my task))?',
  'get back to (?:it|work|the task|my task|what you were doing)'
].join('|')+')$');
const LEAD=/^(?:(?:ok|okay|ok so|so|alright|hey|hi|lumos|please|pls|just|now|can you|could you|would you|will you|go ahead and|let'?s|lets)[\s,]+)+/;
const TAIL=/(?:[\s,]+(?:please|pls|now|then|thanks|thank you|lumos))+$/;

// True only for a short message whose whole meaning is "resume the unfinished
// request". Anything naming another object ("resume the download", "help with my
// r\u00e9sum\u00e9") or any slash command is left to the existing routing.
export function isResumeRequest(text){
  let s=String(text||'').normalize('NFC').toLowerCase().replace(/[\u2019\u2018]/g,"'").replace(/\s+/g,' ').trim();
  if(!s||s.length>80||s.startsWith('/'))return false;
  s=s.replace(/^["'\u201C\u201D]+|["'\u201C\u201D]+$/g,'').replace(/[.!?\u2026]+$/,'').trim();
  for(let i=0;i<3;i++)s=s.replace(LEAD,'').replace(TAIL,'').replace(/[.!?\u2026,]+$/,'').trim();
  return CORE.test(s);
}

// --- Candidate classification ----------------------------------------------------
// state: active (already running or a host-owned continuation, start nothing),
// held (protected: explain why, start nothing), recoverable (paused, stopped with
// an error or interrupted, and safe to describe), excluded (finished or stopped by
// the owner). No state ever starts new work from a resume; the state only decides
// the wording of the direct reply.
// extra.continuation: an armed host continuation exists for the run.
// extra.deniedApproval: an approval for the run was denied or rejected.
export function candidateState(run,checkpoint,calls,extra={}){
  if(!run)return {state:'excluded',reason:'missing'};
  if(run.status==='done'||run.status==='stopped')return {state:'excluded',reason:run.status};
  if(ACTIVE.has(run.status))return {state:'active',reason:'running'};
  if(run.status==='waiting_approval')return {state:'held',reason:'approval'};
  if(run.status==='waiting_input')return {state:'held',reason:'question'};
  if(run.status==='needs_review')return {state:'held',reason:'review'};
  if(!RECOVERABLE.has(run.status))return {state:'held',reason:'unknown'};
  if(!Array.isArray(calls))return {state:'held',reason:'unknown'};
  if(calls.some(c=>c.state!=='done'&&c.state!=='failed'&&c.state!=='error'))return {state:'held',reason:'uncertain'};
  if(checkpoint&&(checkpoint.awaitingToolRequest||checkpoint.toolDiagnosticPause))return {state:'active',reason:'host'};
  if(extra.deniedApproval)return {state:'held',reason:'denied'};
  if(checkpoint&&(checkpoint.noProgress||checkpoint.explicitStop||checkpoint.refusal||checkpoint.hostDenied))return {state:'held',reason:'denied'};
  if(/\b(?:approv\w*|denied|deny|declined|not permitted|permission|refus\w*|forbidden|stopped by)\b/i.test(String(run.last_error||'')))return {state:'held',reason:'denied'};
  if(extra.continuation)return {state:'active',reason:'host'};
  if(checkpoint&&checkpoint.projectLimit)return {state:'held',reason:'limit'};
  return {state:'recoverable',reason:run.status};
}

// --- Bounded, safe text --------------------------------------------------------
export function clean(value,max){
  const s=redact(String(value??''))
    .replace(/<\/?[a-z][\w-]*(?:\s[^<>]*)?>/gi,'')
    .replace(/[\u0000-\u001f\u007f\u2028\u2029]/g,' ')
    .replace(/\s+/g,' ').trim();
  return s.length>max?s.slice(0,max-1).trimEnd()+'\u2026':s;
}
const STATUS_WORDS={paused:'paused',error:'stopped with an error',interrupted:'interrupted by a Nimbus restart'};
const STEP_WORDS={completed:'done',in_progress:'in progress',pending:'not started'};
export const CONTEXT_MAX=1500;

// The direct reply to a bare resume when the matched request is paused, stopped
// with an error or interrupted. It is the whole response: nothing is started.
// changedCount is only a count of completed non-read actions; their names,
// arguments and results are never shown.
export function contextReply({label,goal,receivedAt,attachments=0,status,reason,plan,changedCount=0,max=CONTEXT_MAX}){
  const title=clean(label,60)||'That request';
  const head=[
    `Here's where "${title}" stands. It is ${STATUS_WORDS[status]||'unfinished'} and won't continue on its own. I haven't restarted it or repeated anything.`,
    `Your request${receivedAt?' ('+new Date(receivedAt*1000).toISOString().slice(0,16).replace('T',' ')+' UTC)':''}: "${clean(goal,400)||'(no text)'}"`+(attachments?` (plus ${Number(attachments)} attachment(s))`:''),
    reason?`Why it stopped: ${clean(reason,160)}`:null
  ].filter(Boolean);
  const tail=[];
  if(changedCount>0)tail.push('Some actions in it already ran, so repeating the request could do them twice.');
  tail.push('Tell me what you want me to do next (for example, the next step in your own words) and I\'ll treat it as a new request. Send /stop to drop it.');
  const steps=Array.isArray(plan?.steps)?plan.steps.filter(s=>s&&typeof s.step==='string'&&s.step.trim()):[];
  const middle=[];
  if(steps.length){
    const done=steps.filter(s=>s.status==='completed').length;
    const next=steps.find(s=>s.status==='in_progress')||steps.find(s=>s.status==='pending');
    let used=[...head,...tail].join('\n').length+120;
    const progress=[`Saved progress: ${done} of ${steps.length} planned steps done.`];
    for(const s of steps.slice(0,8)){
      const line=`- ${STEP_WORDS[s.status]||'unknown'}: ${clean(s.step,120)}`;
      if(used+line.length+1>max)break;
      progress.push(line);used+=line.length+1;
    }
    middle.push(...progress);
    if(next){const line=`Next planned step: ${clean(next.step,160)}`;if(used+line.length<=max+160)middle.push(line);}
  }else middle.push('No saved plan was recorded for it.');
  return [...head,...middle,...tail].join('\n');
}

// --- Owner notes (app-generated, never a model run) ---------------------------
const HELD_WHY={
  approval:'it is waiting for an approval in Nimbus. Approve or deny it there and it will carry on from there',
  question:'it is waiting for an answer to a question in Nimbus. Answer it there and it will carry on from there',
  review:"a step it took has an unknown result, so I won't restart it or repeat anything on my own. Ask me to check what changed, or send /stop to drop it",
  uncertain:"a step it took has an unknown result, so I won't restart it or repeat anything on my own. Ask me to check what changed, or send /stop to drop it",
  denied:"an action in it was refused or stopped, so I won't restart it on my own. Tell me what you'd like to do instead",
  limit:"it reached its work limit, so it won't continue on its own. Tell me what you want me to do next, or send /stop to drop it",
  unknown:"I can't confirm what it already did, so I won't restart it on my own. Ask me to check what changed, or send /stop to drop it"
};
export function heldNote(label,reason){
  return `"${clean(label,60)||'That request'}" is on hold: ${HELD_WHY[reason]||HELD_WHY.unknown}. Nothing new was started.`;
}
export function activeNote(label,reason){
  return reason==='host'
    ?`"${clean(label,60)||'That request'}" is waiting for something Nimbus is preparing and will continue automatically. Nothing new was started.`
    :`I'm still working on "${clean(label,60)||'that request'}", so I didn't start it again. I'll message you when it's done.`;
}
export function noMatchNote(hours=RESUME_MAX_AGE/3600){
  return `I couldn't find an unfinished request of yours to pick up (nothing paused or stopped partway in the last ${hours} hours), so I didn't start anything. Tell me what you'd like me to do, or send /resume to see recent conversations.`;
}
// items: [{label,state,number|null}] - topic labels are the only hints shown.
export function clarifyNote(items){
  const word={active:'still running',held:'on hold',recoverable:'unfinished'};
  const list=items.slice(0,5).map((x,i)=>`${x.number?x.number+'.':'-'} ${clean(x.label,60)||'(untitled)'} (${word[x.state]||'unfinished'})`);
  const numbered=items.some(x=>x.number);
  return ['More than one request is unfinished, so I didn\'t guess which one you meant. Nothing was started.',...list,
    numbered?'Send /resume <number> to switch to one, then say "resume" again to see where it stands.':'Tell me which one, in a few words.'].join('\n');
}
export function pauseNotice(run,checkpoint,calls,extra={}){
  const reason=clean(run?.last_error||'it needs attention',300).replace(/[.\s]+$/,'');
  const verdict=candidateState({...run,status:'paused'},checkpoint,calls,extra);
  if(verdict.state==='active')return `I paused this request: ${reason}. Nimbus is preparing what it needs and will continue it automatically.`;
  if(verdict.state==='held')return `I paused this request: ${reason}. It won't continue on its own, and ${HELD_WHY[verdict.reason]||HELD_WHY.unknown}.`;
  return `I paused this request: ${reason}. It won't continue on its own. Reply "resume" to see where it got to, then tell me what to do next, or send /stop to drop it.`;
}
