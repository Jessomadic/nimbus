// Watches delegated work while it runs. A worker that produces nothing for a while is shown to
// the coordinator that assigned it, early enough to correct it, with what it actually did.
// (Task 3170: 24 inspections in 26 minutes because of a wrong path in its assignment. Its
// coordinator got one look in that time and saw only "is running".)
import fs from 'node:fs';
import path from 'node:path';
export const REVIEW_AFTER_MS=12*60000,REVIEW_MIN_CALLS=6,MAX_REVIEWS=3,MAX_FRESH_STARTS=2;

// Reading is the work of these roles: a review of seven requirements with a line of evidence for
// each needs more than the 24 reads after which a builder without a result is stopped. Each
// further file, search or command that they look at gives them two more reads, up to three times
// the limit; going over one file again and again gives nothing. A builder gets one more read for each,
// up to twice the limit: task 3231 had to change six files and was stopped after 24 different looks,
// just before its first change.
const READING_ROLES=new Set(['reviewer','security-reviewer','qa-engineer','researcher','architect']);
export function inspectionLimitFor(template,limit=60,state={},name,args){
  if(!state.assignmentInspections)delete state.readTargets;
  if(name){
    const target=(name+' '+String(args?.path||args?.key||'')+' '+String(args?.query||args?.command||'')).toLowerCase().replaceAll('\\','/').slice(0,300);
    if(!state.readTargets?.includes(target))state.readTargets=[...(state.readTargets||[]),target].slice(-limit*3);
  }
  const [each,most]=READING_ROLES.has(template)?[2,3]:[1,2];
  return Math.min(limit*most,limit+each*Math.max(0,(state.readTargets?.length||0)-1));
}

// The coordinator looks at a builder after half of the plain limit, however much further it may read.
export const lookLimitFor=(template,limit=60,raised=limit)=>READING_ROLES.has(template)?raised:limit;
// Call after observeAssignment: it clears assignmentInspections when a change or a check succeeded.
export function reviewDue(state,limit=60,now=Date.now(),look=limit){
  const previous=state.review;
  if(!state.assignmentInspections){state.review={since:now,calls:0,asked:previous?.asked||0};return null;}
  const review=state.review??={since:now,calls:0,asked:0};review.calls++;
  const inspections=state.assignmentInspections.split('1').length-1,quietMs=now-review.since;
  // Half of the reads, not a third: on one local model each look costs the worker about two minutes, because
  // its conversation has to be read again afterwards, and three of the five earliest looks led to nothing.
  const reading=inspections>=Math.ceil(look/2),long=quietMs>=REVIEW_AFTER_MS&&review.calls>=REVIEW_MIN_CALLS;
  if(review.open||review.asked>=MAX_REVIEWS||!reading&&!long)return null;
  review.open=true;review.asked++;
  return{reason:reading?'only_reading':'no_result_for_long',inspections,limit,minutesWithoutResult:Math.round(quietMs/60000)};
}
// A correction from the coordinator deserves a fair try: the count starts again, twice at most.
export function reviewAnswered(state,now=Date.now()){
  const starts=state.review?.freshStarts||0;
  if(starts<MAX_FRESH_STARTS){delete state.assignmentInspections;delete state.assignmentPages;}
  state.review={since:now,calls:0,asked:state.review?.asked||0,freshStarts:starts+1};
}

// Other tasks of the same coordinator that ended while it waited for this one. (Task 3162 waited for a security
// review; the QA part beside it had ended, and its next part started nine minutes later.) What it has collected
// already is no news, also when that was in the same second.
export function endedMeanwhile(query,parentId,waitingFor,since){
  return query("SELECT r.id AS runId,w.name AS worker,r.status FROM runs r JOIN bots w ON w.id=r.bot_id WHERE r.parent_run=? AND r.id<>? AND r.status IN ('done','error','stopped','needs_review') AND r.ended_at>=? AND NOT EXISTS(SELECT 1 FROM tool_calls c WHERE c.run_id=r.parent_run AND c.name='worker_result' AND c.state='done' AND json_valid(c.args) AND json_valid(c.result) AND CAST(json_extract(c.args,'$.runId') AS INTEGER)=r.id AND json_extract(c.result,'$.status')=r.status) ORDER BY r.id").all(Number(parentId),Number(waitingFor),since);
}

// A pause or restart is not time without a result, and a look asked for before it was lost with it.
export function reviewResumed(state,now=Date.now()){
  if(state.review)state.review={...state.review,since:now,calls:0,open:false};
}
// Files a task changed itself. Copies keep their old date, so a folder that was only copied
// shows none. (Task 3172: its coordinator took a copied receipt for finished work.)
export function changedFiles(root,sinceMs,limit=3000){
  const found=[],queue=[root];let seen=0;
  while(queue.length&&seen<limit){
    const dir=queue.shift();let entries=[];try{entries=fs.readdirSync(dir,{withFileTypes:true});}catch{continue;}
    for(const entry of entries){
      if(++seen>limit)break;const file=path.join(dir,entry.name);
      if(entry.isDirectory()){if(!['node_modules','.git','__pycache__'].includes(entry.name))queue.push(file);continue;}
      if(!entry.isFile())continue;
      try{const at=fs.statSync(file).mtimeMs;if(at>=sinceMs)found.push({at,file:path.relative(root,file).replaceAll('\\','/')});}catch{}
    }
  }
  return{files:found.sort((a,b)=>b.at-a.at).slice(0,15).map(x=>x.file),count:found.length,partial:seen>=limit};
}

const PATH=/[A-Za-z]:[\\/][^\s"'`,;()<>|*?]+/g;
// Existing folders named in a text. A folder name may contain spaces ("C:/Users/Ann Lee/work").
export function namedFolders(text){
  const found=new Set(),isFolder=p=>{try{return fs.statSync(p).isDirectory();}catch{return false;}};
  for(const match of text.matchAll(PATH)){
    let candidate=match[0],rest=text.slice(match.index+candidate.length),best=null;
    for(let words=0;words<5;words++){
      const clean=candidate.replace(/[.:]+$/,'');if(isFolder(clean))best=clean;
      const next=/^( [^\s"'`,;()<>|*?]+)/.exec(rest);if(!next)break;
      candidate+=next[1];rest=rest.slice(next[1].length);
    }
    if(best)found.add(best);if(found.size>=8)break;
  }
  return[...found];
}
const brief=(name,args)=>{
  const a=args&&typeof args==='object'?args:{},text=a.path||a.command||a.query||a.name||a.key||a.action||(a.args&&JSON.stringify(a.args))||'';
  return(name+' '+String(text).replace(/\s+/g,' ')).trim().slice(0,220);
};
// What a running task did so far, from its action journal. Facts only; the coordinator judges.
export function progressReport(calls,{state={},limit=60,startedAt=null,outputs=[],outputRoot=null,now=Date.now()}={}){
  const since=(startedAt||0)*1000,changed=startedAt&&outputRoot?changedFiles(outputRoot,since):null;
  const output=file=>{let at=null;try{at=fs.statSync(file).mtimeMs;}catch{}return{path:file,exists:at!==null,...(at!==null&&startedAt?{madeByThisTask:at>=since}:{})};};
  const reads=new Map(),recent=[];
  for(const call of calls){
    let args={};try{args=JSON.parse(call.args||'{}');}catch{}
    recent.push(brief(call.name,args)+(call.state==='error'?' (failed)':''));
    for(const file of new Set([...(typeof args.path==='string'&&args.path?[args.path]:[]),...(String(args.command||'').match(PATH)||[])])){const key=file.replaceAll('\\','/').replace(/\/+$/,'');reads.set(key,(reads.get(key)||0)+1);}
  }
  const inspections=(state.assignmentInspections||'').split('1').length-1;
  return{actions:calls.length,...(startedAt?{minutesRunning:Math.max(0,Math.round((now/1000-startedAt)/60))}:{}),
    readsSinceLastResult:inspections,failsAtReads:limit,minutesSinceLastResult:state.review?Math.round((now-state.review.since)/60000):null,
    requiredOutputs:outputs.slice(0,12).map(output),
    ...(changed?{filesChangedByThisTask:changed.count,changedFiles:changed.files,...(changed.partial?{changedFilesIncomplete:true}:{})}:{}),
    mostUsedPaths:[...reads].filter(([,n])=>n>=3).sort((a,b)=>b[1]-a[1]).slice(0,6).map(([file,times])=>({path:file,times})),
    recentActions:recent.slice(-10)};
}
export const reviewAdvice=(runId,review)=>`Task #${runId} is still running but has produced ${review.reason==='only_reading'?`nothing after ${review.inspections} reads (it fails at ${review.limit})`:`no successful change or check for ${review.minutesWithoutResult} minutes`}. This is your turn to help it. Compare its recentActions with the assignment you gave: a wrong path or command, an impossible or contradictory requirement (also in the check file), or too much at once. Judge by changedFiles: a file that exists but was not changed by this task was only copied and proves nothing. If you find a problem, call send_child_context now with the exact correction: which file and place, which command, and the single next action. If it is on the right way, call worker_result again. Do not start a second worker for the same work.`;

// Relative patterns in an assignment ("tests/*.test.mjs") that match nothing in the folders it
// names, although files of that kind are there in another folder. Only this clear case is reported.
const PATTERN=/(?<![\w.\/\\:*-])((?:[\w.-]+\/)+[\w.-]*\*[\w.*-]*)/g;
export function assignmentPathNotes(text,{glob=(pattern,cwd)=>fs.globSync(pattern,{cwd,exclude:file=>/(^|[\\/])(node_modules|\.git)([\\/]|$)/.test(String(file?.name??file))})}={}){
  const source=String(text||''),folders=namedFolders(source);
  if(!folders.length)return[];
  const notes=[];
  for(const pattern of new Set([...source.matchAll(PATTERN)].map(m=>m[1].replace(/\.$/,'')))){
    if(notes.length>=5)break;
    try{
      if(folders.some(folder=>glob(pattern,folder).length))continue;
      const kind=pattern.split('/').at(-1);
      for(const folder of folders){
        const places=new Map();for(const file of [kind,'*/'+kind,'*/*/'+kind].flatMap(p=>glob(p,folder))){const place=path.dirname(file).replaceAll('\\','/');places.set(place,(places.get(place)||0)+1);}
        if(!places.size)continue;
        notes.push(`"${pattern}" matches no file in ${folder}. Files of that kind there: ${[...places].slice(0,5).map(([place,n])=>(place==='.'?'':place+'/')+kind+' ('+n+')').join(', ')}.`);break;
      }
    }catch{}
  }
  return notes;
}
