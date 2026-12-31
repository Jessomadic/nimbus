// Queue acknowledgements in a saved conversation describe the past. Rebuild
// the small status view from host rows. Never merge another task's transcript.
import {inOwnChat} from './chat-key.js';
const ended=new Set(['done','stopped','interrupted','paused','error','needs_review']);
const eligible=run=>!run.parent_run && ['user','the user'].includes(run.source) && inOwnChat(run);
function parsed(text){try{return JSON.parse(text);}catch{return null;}}

export function coordinatorActivity(q,run,prompt,{notes=false}={}){
  if(!eligible(run))return null;
  const parents=q("SELECT id FROM runs WHERE parent_run IS NULL AND bot_id=? AND thread=? AND id<>? AND source IN ('user','the user','api') ORDER BY id DESC LIMIT 24").all(run.bot_id,run.thread,run.id);
  if(!parents.length)return null;
  const ids=parents.map(row=>row.id),slots=ids.map(()=>'?').join(',');
  const children=q("SELECT id,parent_run,status,ended_at FROM runs WHERE parent_run IN ("+slots+") AND delegation_scope IN ('execution','conversation','legacy') ORDER BY id DESC LIMIT 12").all(...ids);
  // A directly named old task may no longer be in the recent window. Enforce
  // both worker and thread ownership even when the prompt supplies the ID.
  const named=[...String(prompt).matchAll(/(?:\b(?:task|run)\s*#?\s*|#)(\d{1,12})\b/gi)].slice(-4);
  for(const [,id] of named){
    if(children.some(row=>row.id===Number(id)))continue;
    const row=q("SELECT c.id,c.parent_run,c.status,c.ended_at FROM runs c JOIN runs p ON p.id=c.parent_run WHERE c.id=? AND p.bot_id=? AND p.thread=? AND p.parent_run IS NULL AND p.source IN ('user','the user','api')").get(Number(id),run.bot_id,run.thread);
    if(row)children.push(row);
  }
  const receipts=new Map(),keys=new Set();
  for(const row of q("SELECT run_id,name,result FROM tool_calls WHERE run_id IN ("+slots+") AND state='done' AND name IN ('worker_result','shared_note') ORDER BY rowid DESC LIMIT 100").all(...ids)){
    const value=parsed(row.result);
    if(row.name==='worker_result' && value?.id && ended.has(value.status) && !receipts.has(value.id))
      receipts.set(value.id,{collector:row.run_id,status:value.status,end:value.ended_at});
    if(notes && row.name==='shared_note' && value?.saved===true && typeof value.key==='string' &&
       /^(?:[\w.-]+\/)*current\.md$/i.test(value.key) && !value.key.includes('..') && value.key.length<=200 && keys.size<3)keys.add(value.key);
  }
  if(!children.length&&!keys.size)return null;
  const lines=children.map(child=>{
    const found=receipts.get(child.id);
    const collected=found && found.status===child.status && found.end===child.ended_at;
    if(collected)child.collectedBy=found.collector;
    return 'Run #'+child.id+' (from #'+child.parent_run+'): '+child.status+(ended.has(child.status)?', inactive':'')+(collected?', result collected by #'+found.collector:'');
  });
  const note=['Nimbus live task records for this chat. These supersede old queue receipts and earlier status reports. A finished assignment can still report a blocker. Never infer project completion or active work from a chat message. Check worker_result for details before reporting an outcome. Absence from this recent list proves nothing.',...lines];
  if(keys.size)note.push('For project status or continuation, first read the relevant latest shared_note. Recent checkpoint keys: '+[...keys].join(', '));
  return {text:note.join('\n'),children};
}

// Display only. Preserve the original trace and tool journal, including any
// uncertain effects. A previous attempt cannot become active again on resume.
export function chatMessageView(q,message){
  if(!message.run_id)return message;
  if(message.kind==='note' && /^Context added to task #\d+\. It will be read at the next model step; current work continues\.$/.test(message.body)){
    const run=q('SELECT status FROM runs WHERE id=? AND thread=?').get(message.run_id,message.thread);
    if(run&&ended.has(run.status))return {...message,body:'Context saved with task #'+message.run_id+' ('+run.status.replaceAll('_',' ')+').'};
  }
  if(message.kind!=='trace')return message;
  const trace=parsed(message.body);
  if(!['running','queued','waiting_tool'].includes(trace?.status))return message;
  const run=q('SELECT status,ended_at FROM runs WHERE id=? AND thread=?').get(message.run_id,message.thread);
  if(!run)return message;
  const next=q("SELECT created_at FROM messages WHERE thread=? AND run_id=? AND kind='trace' AND id>? ORDER BY id LIMIT 1").get(message.thread,message.run_id,message.id);
  if(!next&&!ended.has(run.status))return message;
  // An earlier attempt that parked for a tool was genuinely waiting then.
  if(next&&trace.status==='waiting_tool')return message;
  trace.status=next?'interrupted':run.status;
  trace.ended=trace.ended||((next?.created_at||run.ended_at||message.created_at)*1000);
  for(const step of Array.isArray(trace.steps)?trace.steps:[])if(['running','queued'].includes(step?.state))step.state='interrupted';
  return {...message,body:JSON.stringify(trace)};
}

// A draft may still quote a historical dispatch as if it were current.
// Match present-tense assertions about a named task, not historical reports.
export function staleDispatch(reply,activity){
  if(!activity)return null;
  for(const match of String(reply).matchAll(/(?:\b(?:task|run)\s*#?\s*|#)(\d+)\b[^.?!\n]{0,32}?\b(?:uncollected|(?:has not|hasn't|hasn’t|not yet) (?:yet )?(?:been )?collected)\b/gi)){
    const old=activity.children.find(row=>row.id===Number(match[1])&&row.collectedBy);
    if(old)return old;
  }
  for(const match of String(reply).matchAll(/(?:\b(?:task|run)\s*#?\s*|#)(\d+)\b(?:\s+\(just dispatched\)|\s+(?:is|remains|has been)\s+(?:still |just )?(?:queued|dispatched|running|working|in progress|underway|active)\b)/gi)){
    const row=activity.children.find(child=>child.id===Number(match[1]));
    if(row&&ended.has(row.status))return row;
  }
  return null;
}
