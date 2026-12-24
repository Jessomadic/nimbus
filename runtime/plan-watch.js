// Keeps a task's checklist true. On the local model a plan was updated about twice per 113 actions,
// and 25 of 54 finished tasks still had open steps: the chat showed "Copy files" long after that was done.
const REMIND_AFTER=2,REMIND_QUIET=8,REMIND_AGAIN=6;
const clip=text=>{const s=String(text||'').replace(/\s+/g,' ').trim();return s.length>90?s.slice(0,89).trimEnd()+'…':s;};
export const openSteps=plan=>Array.isArray(plan?.steps)?plan.steps.filter(step=>step?.status!=='completed'):[];
// After a change and one more action, or after many actions, the current step is probably over.
// The worker knows best, so it is asked; Nimbus never ticks a step on its own.
export function observePlan(state,name,changed){
  if(name==='update_plan'){state.planWatch={actions:0,changes:0,at:-REMIND_AGAIN};return{notice:''};}
  const open=openSteps(state.plan);if(!open.length)return{notice:''};
  const watch=state.planWatch??={actions:0,changes:0,at:-REMIND_AGAIN};watch.actions++;if(changed)watch.changes++;
  const due=watch.changes>0&&watch.actions>=REMIND_AFTER||watch.actions>=REMIND_QUIET;
  if(!due||watch.actions-watch.at<REMIND_AGAIN)return{notice:''};
  watch.at=watch.actions;
  const current=open.find(step=>step.status==='in_progress')||open[0];
  return{notice:`The checklist in the chat still shows "${clip(current.step)}" as the current step. If that is over, send update_plan with the true status of every step in the same answer as your next action. If it is still going on, ignore this.`};
}
export const closingNotice=plan=>'Nimbus: your final answer is saved and will be delivered. The checklist in the chat still shows these steps as open: '+openSteps(plan).slice(0,8).map(step=>'"'+clip(step.step)+'"').join(', ')+'. Call update_plan once with the true status of every step: completed for what you did, pending for what you did not do. Nothing else is needed.';
