// Work that Nimbus stopped by itself also goes on by itself.
//
// In 30 days 22 of 24 pauses of a coordinator had one cause: no model could be reached for a moment.
// Nothing took them up again, and after a restart only the owner's own chat tasks went on; work that
// Lumos had handed over waited for a person (task 3162: 31 times in two days).
//
// A task goes on only when it is certain what it did. An action with an unknown result, a refusal, a
// stop, an open approval or question: all of these stay as they are.
import {hasStructuredUncertainty} from './project-continuation.js';
import {inOwnChat} from './chat-key.js';

const MINUTE=60000;
export const SOURCES=new Set(['user','the user','lumos','api']);
// Waiting for a model costs nothing, so it never gives up; only the time between two attempts grows.
export const WAITS=[1,2,5,10,20,30].map(m=>m*MINUTE);
// The same place again and again without one new action in between: a person has to look.
export const MAX_RESTARTS=3,MAX_LOOPS=3;
// A message to Lumos is answered late when Nimbus was off for a while, but not the next morning.
export const MESSAGE_AGE=2*3600;
const KINDS={waterfall_exhausted:'no_model',no_progress:'loop'};

const RESTARTED='Nimbus was restarted. Nothing in the work was changed meanwhile. Continue exactly where you were: use the evidence you have, collect the results of tasks you gave out, and never repeat a completed or uncertain effect. No new permission was granted.';
const MODEL_BACK='No model could be reached for a while; now one can. Nothing in the work was changed meanwhile. Continue exactly where you were and never repeat a completed or uncertain effect.';
const loopNote=reason=>`You were stopped because the same step came again without anything new: ${reason} Do not send that step again. First look at what you already have: the results of your tasks, the newest instruction, and the exact text of the last refusal. Then take a different step. If nothing else is possible, finish with a report that says what is done, what is open and what exactly blocks it.`;

export function createSelfRecovery({db,q,resume,event,sourceReady=async()=>true,withheld=()=>false,armed=()=>false,held=()=>false,messages=()=>false,background=()=>false,now=Date.now}){
  db.exec('CREATE TABLE IF NOT EXISTS self_recovery(run_id INTEGER PRIMARY KEY,kind TEXT NOT NULL,tries INTEGER NOT NULL,calls INTEGER NOT NULL,next_at INTEGER NOT NULL,given_up INTEGER NOT NULL DEFAULT 0)');
  const row=id=>q('SELECT * FROM self_recovery WHERE run_id=?').get(id);
  const callsOf=id=>q('SELECT count(*) AS n FROM tool_calls WHERE run_id=?').get(id).n;
  const save=(id,kind,tries,calls,nextAt,givenUp=0)=>q('INSERT INTO self_recovery(run_id,kind,tries,calls,next_at,given_up) VALUES(?,?,?,?,?,?) ON CONFLICT(run_id) DO UPDATE SET kind=excluded.kind,tries=excluded.tries,calls=excluded.calls,next_at=excluded.next_at,given_up=excluded.given_up').run(id,kind,tries,calls,nextAt,givenUp);

  // The task at the top, when it is one that Nimbus may take up again: a request of the owner, of
  // Lumos or of the host to a worker with a role, in that worker's own conversation, a message
  // of the owner to Lumos, or work in the background that nobody else would start again.
  function rootOf(id){
    let run=q('SELECT id,parent_run,bot_id,source,thread,status FROM runs WHERE id=?').get(id);
    for(let depth=0;run?.parent_run&&depth<20;depth++)run=q('SELECT id,parent_run,bot_id,source,thread,status FROM runs WHERE id=?').get(run.parent_run);
    if(!run||run.parent_run)return null;
    if(messages(run)||background(run))return run;
    if(!SOURCES.has(run.source)||!inOwnChat(run))return null;
    return q('SELECT template FROM bots WHERE id=?').get(run.bot_id)?.template?run:null;
  }
  // Why a task may not go on by itself, or ''. A loop is the only mark of a stop that may be lifted.
  function hold(id,{loop=false}={}){
    if(withheld(id))return 'held for a handoff';
    if(q("SELECT 1 FROM tool_calls WHERE run_id=? AND state NOT IN ('done','error') LIMIT 1").get(id))return 'an action has an unknown result';
    if(q("SELECT 1 FROM task_questions WHERE run_id=? AND status='pending' LIMIT 1").get(id))return 'a question is open';
    if(q("SELECT 1 FROM approvals WHERE run_id=? AND status IN ('pending','expired','denied') LIMIT 1").get(id))return 'an approval is open or was refused';
    if(q("SELECT 1 FROM ob_outbox WHERE run_id=? AND state IN ('dispatching','uncertain') LIMIT 1").get(id))return 'a message has an unknown result';
    let state;try{state=JSON.parse(q('SELECT checkpoint FROM runs WHERE id=?').get(id)?.checkpoint);}catch{return 'its saved state cannot be read';}
    if(!Array.isArray(state?.messages))return 'it has no saved state';
    if(state.assignmentFailure||state.noProgress&&!loop)return 'it made no progress';
    if(state.explicitStop||state.refusal||state.hostDenied||hasStructuredUncertainty(state))return 'it was stopped or refused';
    for(const call of q('SELECT result FROM tool_calls WHERE run_id=?').all(id))try{if(hasStructuredUncertainty(JSON.parse(call.result)))return 'an action was refused or has an unknown result';}catch{return 'a result cannot be read';}
    return '';
  }
  function giveUp(id,kind,tries,reason){
    save(id,kind,tries,callsOf(id),0,1);
    event(id,'task.recovery_held',{kind,reason});
  }

  // After a start of Nimbus: every task that this restart cut off goes on, the delegated ones too.
  // A restart must not leave the work worse off than it was a second before.
  function continueAfterRestart(cut){
    const ids=[...new Set(cut)].map(Number).sort((a,b)=>a-b),going=new Set(),resumed=[];
    if(held())return resumed;
    for(const id of ids){
      const run=q('SELECT id,parent_run,status FROM runs WHERE id=?').get(id);
      if(run?.status!=='interrupted'||armed(id))continue;
      const root=rootOf(id);if(!root)continue;
      if(messages(root)&&now()/1000-(q('SELECT max(created_at) AS at FROM task_events WHERE run_id=? AND type<>?').get(id,'task.interrupted').at??0)>MESSAGE_AGE)continue;
      // A worker goes on only for a coordinator that goes on too. Parents have the smaller number.
      if(run.parent_run&&!going.has(run.parent_run)&&!['queued','waiting_input','waiting_approval','waiting_tool'].includes(q('SELECT status FROM runs WHERE id=?').get(run.parent_run)?.status))continue;
      const reason=hold(id);if(reason){event(id,'task.recovery_held',{kind:'restart',reason});continue;}
      // A task that takes Nimbus down with it must not do so at every start.
      const before=row(id),calls=callsOf(id),tries=before?.kind==='restart'&&before.calls===calls?before.tries+1:1;
      if(tries>MAX_RESTARTS){giveUp(id,'restart',tries,'Nimbus was restarted '+tries+' times without one new action of this task');continue;}
      try{resume(id,{reason:'Automatic continuation after a restart',continuation:RESTARTED});}
      catch(error){event(id,'task.recovery_held',{kind:'restart',reason:String(error.message).slice(0,300)});continue;}
      save(id,'restart',tries,calls,0);going.add(id);resumed.push(id);
      event(id,run.parent_run?'task.recovered':'coordinator.recovered',{reason:'restart'});
    }
    return resumed;
  }

  // Called when a task pauses. Notes it when the cause is one that passes, or one that a second look can clear.
  function paused(id,code){
    const kind=KINDS[code],root=kind&&!armed(id)&&rootOf(id);
    // A loop in an answer to the owner is not tried again behind his back; he is told.
    if(!root||kind==='loop'&&messages(root))return false;
    const before=row(id),calls=callsOf(id),same=before?.kind===kind;
    if(kind==='no_model'){
      const tries=same&&before.calls===calls?before.tries+1:0;
      save(id,kind,tries,calls,now()+WAITS[Math.min(tries,WAITS.length-1)]);return true;
    }
    // Stopped in a loop, taken up again, and stopped in a loop without one new action: it stays stopped.
    const tries=same?before.tries+1:1;
    if(same&&before.calls===calls||tries>MAX_LOOPS){giveUp(id,kind,tries,'stopped in a loop again');return false;}
    save(id,kind,tries,calls,now()+WAITS[0]);return true;
  }

  let working=null;
  async function pump(){
    const resumed=[];
    if(held())return resumed;
    for(const due of q("SELECT s.*,r.bot_id,r.parent_run,r.last_error FROM self_recovery s JOIN runs r ON r.id=s.run_id WHERE r.status='paused' AND s.kind IN ('no_model','loop') AND s.given_up=0 AND s.next_at<=? ORDER BY s.run_id").all(now())){
      const id=due.run_id;
      // While the coordinator works, a paused worker is its business. Otherwise it goes on with it.
      if(due.parent_run&&!['paused','queued','interrupted'].includes(q('SELECT status FROM runs WHERE id=?').get(due.parent_run)?.status))continue;
      const reason=hold(id,{loop:due.kind==='loop'});
      if(reason){giveUp(id,due.kind,due.tries,reason);continue;}
      let ready=false;try{ready=await sourceReady(due.bot_id);}catch{}
      if(!ready){q('UPDATE self_recovery SET next_at=? WHERE run_id=?').run(now()+MINUTE,id);continue;}
      // The owner may have stopped or continued it while Nimbus was asking.
      if(q('SELECT status FROM runs WHERE id=?').get(id)?.status!=='paused')continue;
      const text=String(due.last_error||'').replace(/\s+/g,' ').trim().slice(0,400);
      try{resume(id,due.kind==='loop'?{reason:'Automatic second look after a loop',continuation:loopNote(/[.!?]$/.test(text)?text:text+'.')}:{reason:'Automatic continuation when a model is available again',continuation:MODEL_BACK});}
      catch(error){giveUp(id,due.kind,due.tries,String(error.message).slice(0,300));continue;}
      event(id,'task.recovered',{reason:due.kind,attempt:due.tries+(due.kind==='loop'?0:1)});resumed.push(id);
    }
    return resumed;
  }
  // One pass at a time; a slow answer of a model source must not start a second one.
  const tick=()=>working??=pump().finally(()=>{working=null;});

  // For reports to the owner: does a task that stands still go on without him?
  function goesOn(id){
    const run=q("SELECT status,CASE WHEN status='interrupted' AND json_valid(checkpoint) THEN json_extract(checkpoint,'$.resumeAtBoot') END AS boot FROM runs WHERE id=?").get(id),known=row(id);
    // Cut off by an orderly stop, and Nimbus is only just starting again.
    if(run?.boot===1&&!held())return true;
    return run?.status==='paused'&&!!known&&!known.given_up&&known.kind!=='restart';
  }
  return {continueAfterRestart,paused,tick,goesOn,held};
}
