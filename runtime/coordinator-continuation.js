// A continuation is a new inference on the existing checkpoint. It is never
// an owner answer, new authorization, a replayed tool or a new delegation.
export const continuationGuidance = 'Continue authorized work through routine handoffs, investigation, verification and recovery without asking the owner to type resume, continue or go. Read the actual worker result, including read-only tasks, and act on it. Honor the latest explicit scope and approvals, including restart instructions. Do not ask twice for the same authorization. Never infer an approval, repeat a failed assignment, bypass a hold or retry uncertain effects. If a required fact, credential or decision really is missing, identify it precisely. An update already running needs no restart.';

// Only redirect a bare continue/pause card. Keep context, concrete choices,
// escalations and internal recovery on the normal question path.
export function routineResumeCard(args) {
  if(args?.destination==='host'||!Array.isArray(args?.questions)||args.questions.length!==1)return false;
  const [item]=args.questions;
  if(!item || item.context || item.title || !/^(?:shall I|should I|do you want me to|would you like me to) (?:resume|continue|proceed)(?: (?:the task|this task|working|now))?\?$/i.test(item.question?.trim?.()))return false;
  return item.options==null || (Array.isArray(item.options) && item.options.every(option=>
    [option?.label,option?.description].every(value=>typeof value==='string' && /^(?:yes|no|resume|continue|proceed|wait|pause|stop)(?: (?:now|for now|the task|working))?\.?$/i.test(value.trim()))));
}

export function requestsResume(text) {
  const s=String(text).replace(/[*_\x60"'“”‘’]/g,' ').replace(/\s+/g,' ').trim();
  return /\b(?:say|reply(?: with)?|type|send(?: me)?|tell me to|ask me to)\s+(?:(?:ok|please|go ahead and)\s+)?(?:resume|continue|proceed|go ahead|go)\b/i.test(s) ||
    /\b(?:shall I|should I|would you like me to|do you want me to|want me to|can I)\s+(?:resume|continue|proceed|pick (?:this |it )?(?:back )?up)\b[^?.!]{0,120}\?/i.test(s) ||
    /\b(?:waiting for (?:you|the owner) to (?:resume|continue)|let me know (?:when|if) (?:to|you want me to) (?:resume|continue|proceed))\b/i.test(s);
}

// A failed assignment can be collected by a model's own worker_result call.
// Consult durable child state even when the host didn't have to poll it.
export function inspectBlocker(q,runId,state,recovery) {
  if(state.noProgress || state.hostDenied || state.refusal || state.explicitStop || state.blockerReviews?.length>=2)return;
  const child=q("SELECT id,status,last_error,checkpoint FROM runs WHERE parent_run=? AND delegation_scope='execution' ORDER BY id DESC LIMIT 1").get(runId);
  if(child?.status!=='error' || state.blockerReviews?.includes(child.id))return;
  let failed;
  try { failed=JSON.parse(child.checkpoint); } catch { return; }
  const code=failed?.assignmentFailure?.code;
  if(!['assignment_stalled','assignment_blocked','no_progress','tool_budget_exhausted'].includes(code) ||
    failed.hostDenied||failed.refusal||failed.explicitStop)return;
  // A sibling's uncertain action or hold also rules out automatic recovery.
  if(q(`WITH RECURSIVE tree(id) AS (
    SELECT ? UNION SELECT r.id FROM runs r JOIN tree t ON r.parent_run=t.id
  ) SELECT 1 FROM tree t JOIN runs r ON r.id=t.id WHERE
    r.status IN ('needs_review','stopped','paused','interrupted','waiting_tool','waiting_input','waiting_approval')
    OR EXISTS(SELECT 1 FROM task_questions WHERE run_id=t.id AND status='pending')
    OR EXISTS(SELECT 1 FROM approvals WHERE run_id=t.id AND status IN ('pending','expired','denied'))
    OR EXISTS(SELECT 1 FROM tool_calls WHERE run_id=t.id AND state IN ('running','uncertain'))
    OR EXISTS(SELECT 1 FROM ob_outbox WHERE run_id=t.id AND state IN ('dispatching','uncertain'))
    LIMIT 1`).get(runId))return;
  const branch=q('WITH RECURSIVE tree(id) AS (SELECT ? UNION SELECT r.id FROM runs r JOIN tree t ON r.parent_run=t.id) SELECT id FROM tree').all(runId);
  if(branch.some(row=>recovery.hasDenial(row.id)))return;
  return {id:child.id,code,reason:String(child.last_error||code).slice(0,450)};
}

export const blockerGuidance='Review the failed assignment now. Use existing evidence and the exact original paths. Check the missing prerequisite with a focused read-only inspection if necessary. If the original scope already covers a safe fix, perform it or give a worker a materially different, narrow assignment with explicit checks. Do not end with an offer to do that work. Never replay the failed task, grant permission, remove a check or repeat a side effect. If no safe fix exists, state the specific missing input and what remains blocked. No new owner instruction or permission was received.';

// Only a direct coordinator chat caught in flight at this boot is eligible.
// Preserve owner-armed recovery, questions, explicit stops and other holds.
export function recoverChatLeaders(q, ids, recovery) {
  const eligible=[];
  for(const id of new Set(ids)){
    const leader=q("SELECT r.id FROM runs r JOIN bots b ON b.id=r.bot_id WHERE r.id=? AND r.status='interrupted' AND r.parent_run IS NULL AND r.source IN ('user','the user') AND r.thread='bot:'||r.bot_id AND b.template='orchestrator' AND NOT EXISTS (SELECT 1 FROM runs newer WHERE newer.thread=r.thread AND newer.parent_run IS NULL AND newer.id>r.id)").get(id);
    if(!leader || recovery.get(id))continue;
    const blocked=q("WITH RECURSIVE branch(id) AS (SELECT ? UNION SELECT r.id FROM runs r JOIN branch b ON r.parent_run=b.id) SELECT 1 FROM branch b JOIN runs r ON r.id=b.id WHERE (r.id<>? AND r.status<>'done') OR EXISTS(SELECT 1 FROM task_questions WHERE run_id=b.id AND status='pending') OR EXISTS(SELECT 1 FROM approvals WHERE run_id=b.id AND status IN ('pending','expired','denied')) OR EXISTS(SELECT 1 FROM ob_outbox WHERE run_id=b.id AND state IN ('dispatching','uncertain')) LIMIT 1").get(id,id);
    if(!blocked)eligible.push(id);
  }
  return eligible.length ? recovery.pump({bootLeaders:eligible}) : [];
}
