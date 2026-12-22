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
