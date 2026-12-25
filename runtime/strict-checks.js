// Nimbus checks its own work as strictly as an outsider would:
// 1. A check is run once BEFORE the work. The worker learns what is wrong now instead of tracing the check in
//    its head (task 3197 thought for 14,000 tokens and still got one case wrong), and a check that passes
//    before any work shows that it does not test the work.
// 2. A coordinator does not report changed code as finished until a worker who did not write it has looked at
//    the final state and has tried deliberate faults (see fault-trials.js).
import path from 'node:path';
import {reviews} from './citations.js';
import {isTestFile} from './fault-trials.js';
const parse=x=>{try{return JSON.parse(x);}catch{return null;}};
const same=p=>path.resolve(String(p)).replaceAll('\\','/').toLowerCase();
const PROGRAM=/\.(?:[cm]?[jt]sx?|py|ps1|psm1|bat|cmd|sh|html?|css|sql|rs|go|java|cs|cpp|c|h|vue|svelte)$/i;

// ---- the result of a check ----------------------------------------------------------------
// What failed, in front of the raw output. One failed comparison can print a whole program file (task 3209:
// 58,000 characters), and then the worker never saw the other tests.
export function testSummary(runner,result){
 if(runner==='python_unittest'){
  const text=String(result?.stderr||'')+'\n'+String(result?.evidence?.stderrTail||''),failing=new Map();
  for(const block of text.split(/^={20,}$/m).slice(1)){const name=/^(?:FAIL|ERROR): (.+)$/m.exec(block)?.[1];if(name&&!failing.has(name))failing.set(name,(block.split(/^-{20,}$/m)[1]||'').trim().split('\n').slice(-3).join('\n').slice(0,600));}
  const ran=Number(/^Ran (\d+) tests?/m.exec(text)?.[1]);if(!Number.isFinite(ran))return null;
  return{ran,failing:[...failing].slice(0,20).map(([name,message])=>({name,message})),...(failing.size>20?{moreFailing:failing.size-20}:{})};
 }
 const outcome=checkOutcome(result);if(!outcome.ran)return null;
 return{passing:outcome.passing.length,failing:outcome.failing.slice(0,20).map(f=>({name:f.name,message:f.message.slice(0,1200)})),...(outcome.failing.length>20?{moreFailing:outcome.failing.length-20}:{}),...(outcome.missing?{note:'The output was too long to show every test.'}:{})};
}
export function withoutDumps(text){
 return String(text).replace(/(\bInput:\n)([\s\S]*?)(?=\n {2}(?:code|name|expected|actual|operator|stack):)/g,(all,head,dump)=>dump.length>600?`${head}    (${dump.length} characters left out)`:all)
  .replace(/(\n {2}(?:actual|expected): \|-\n)([\s\S]*?)(?=\n {2}\w+:|\n {2}\.\.\.)/g,(all,head,dump)=>dump.length>1500?`${head}${dump.slice(0,700)}\n    (${dump.length-700} characters left out)`:all);
}
// ---- before the work ----------------------------------------------------------------------
// Which tests of a Node check fail now, and which of them only because a declared output does not exist yet.
export function checkOutcome(result,outputs=[]){
 const passing=[],failing=[],waiting=[],split=text=>String(text||'').split(/^(?=(?:not )?ok \d+ - )/m).filter(p=>/^(?:not )?ok \d+ - /.test(p));
 // Of a long output only the beginning and the end are kept. (Task 3209: one test printed a whole program file
 // of 50,000 characters, and the test with all examples behind it was missing in the note.)
 const cut=!!(result?.evidence?.stdoutTruncated||result?.truncated),seen=new Map(),number=p=>/^(?:not )?ok (\d+)/.exec(p)[1];
 for(const part of split(result?.stdout))seen.set(number(part),part);
 if(cut)for(const part of split(result?.evidence?.stdoutTail))seen.set(number(part),part);
 const parts=[...seen].sort((a,b)=>a[0]-b[0]).map(entry=>entry[1]),numbers=[...seen.keys()].map(Number),missing=cut&&(!numbers.length||Math.max(...numbers)!==numbers.length);
 for(const part of parts){
  const name=/^(?:not )?ok \d+ - (.*?)(?: # .*)?$/m.exec(part)[1].trim();if(part.startsWith('ok ')){passing.push(name);continue;}
  const block=/^\s*error: (?:\|-?\n([\s\S]*?)(?=\n {2}\w+:|\n {2}\.\.\.)|(.+))/m.exec(part),message=(block?.[1]??block?.[2]??'').split('\n').map(l=>l.trim()).filter(Boolean).join('\n').replace(/^'(.*)'$/s,'$1').replace(/\bInput:\n[\s\S]*$/,'(the text is left out here)');
  const plain=part.replaceAll('\\\\','/').replaceAll('\\','/').toLowerCase();
  if(/ENOENT/.test(part)&&outputs.some(o=>plain.includes(same(o))))waiting.push(name);else failing.push({name,message:message.slice(0,1400)});
 }
 return{ran:parts.length>0,passing,failing,waiting,...(missing?{missing}:{}),passedBefore:!!result?.pass&&parts.length>0};
}
export function startNote(outcomes,{oldReports=[]}={}){
 const old=oldReports.length?`These reports are left from an earlier task: ${oldReports.join(', ')}. They describe an earlier state and do not count. Review the present files and write them again, also when the check already passes.`:'';
 const list=outcomes.filter(o=>o.ran);if(!list.length)return old;
 const add=text=>old?text+'\n'+old:text,failing=list.flatMap(o=>o.failing),waiting=list.flatMap(o=>o.waiting),passing=list.flatMap(o=>o.passing);let room=6000;
 const shown=failing.map(f=>{const line=`- fails now: ${f.name}${f.message?'\n  '+f.message.replaceAll('\n','\n  '):''}`;room-=line.length;return room>0?line:null;}).filter(Boolean);
 const head='Nimbus ran the declared check once before your first step. This is the state before your work; it does not count as your own check.';
 if(list.every(o=>o.passedBefore))return add(old?head+' It passes already, because of old reports.':head+' It passes already. Either an earlier attempt did this work, or the check does not test it. Compare the task with the present files first. If the work is missing, do it and say in your result that the check does not notice it.');
 return add(head+'\n'+[...shown,...(shown.length<failing.length?[`- and ${failing.length-shown.length} more; run the check to see them`]:[]),
  ...(list.some(o=>o.missing)?['- the output was too long to show every test; run the check to see the rest']:[]),
  ...(waiting.length?['- waits for a declared output that does not exist yet: '+waiting.join('; ').slice(0,600)]:[]),
  ...(passing.length?['- passes already and must stay so: '+passing.join('; ').slice(0,600)]:[])].join('\n')+
  '\nStart with what fails. Do not work out in your head what the check would do: change something, run it, read the result.');
}

// ---- before a coordinator reports ----------------------------------------------------------
// Code folders that workers of this task changed and nobody else has checked since the last change.
export function reviewGaps(query,runId){
 const children=query(`SELECT r.id,r.bot_id,r.status,r.prompt,r.started_at,r.ended_at,b.template,b.name,c.binding FROM runs r JOIN bots b ON b.id=r.bot_id
  LEFT JOIN required_completion_bindings c ON c.run=r.id WHERE r.parent_run=? AND r.delegation_scope='execution' ORDER BY r.id`).all(Number(runId));
 const folders=new Map();
 for(const child of children){
  const root=parse(child.binding)?.contract?.outputRoot;if(!root)continue;
  const calls=query("SELECT rowid AS n,name,result FROM tool_calls WHERE run_id=? AND state='done' AND name IN ('write_file','apply_patch') ORDER BY rowid").all(child.id);
  for(const call of calls){
   const result=parse(call.result);if(!result||result.error||result.denied||result.notExecuted)continue;
   for(const file of (result.files?.map(f=>f.path)||[result.path]).filter(f=>typeof f==='string')){
    if(!PROGRAM.test(file)||isTestFile(file)||!same(file).startsWith(same(root)+'/'))continue;
    const key=same(root),folder=folders.get(key)||{root,files:new Set(),authors:new Set(),last:0,lastRun:0};
    folder.files.add(path.relative(root,file).replaceAll('\\','/'));folder.authors.add(child.bot_id);folder.last=Math.max(folder.last,call.n);folder.lastRun=Math.max(folder.lastRun,child.id);folders.set(key,folder);
   }
  }
 }
 const gaps=[];
 for(const [key,folder] of folders){
  const mentions=child=>(String(child.prompt)+String(child.binding||'')).replaceAll('\\\\','/').replaceAll('\\','/').toLowerCase().includes(key);
  const reviewers=children.filter(c=>c.status==='done'&&c.id>folder.lastRun&&reviews(c.template)&&!folder.authors.has(c.bot_id)&&mentions(c));
  const trials=query(`SELECT t.args,t.result FROM tool_calls t JOIN runs r ON r.id=t.run_id WHERE (r.parent_run=? OR r.id=?) AND t.name='try_faults' AND t.state='done' AND t.rowid>? ORDER BY t.rowid`).all(Number(runId),Number(runId),folder.last)
   .map(t=>({args:parse(t.args),result:parse(t.result)})).filter(t=>t.result&&!t.result.error&&t.result.path&&(same(t.result.path)===key||same(t.result.path).startsWith(key+'/')||key.startsWith(same(t.result.path)+'/')));
  const triable=[...folder.files].some(f=>/\.(?:[cm]?[jt]sx?|py)$/i.test(f));
  const proofless=children.filter(c=>c.status==='done'&&same(parse(c.binding)?.contract?.outputRoot||'.')===key&&folder.authors.has(c.bot_id)).filter(c=>{const e=query("SELECT body FROM task_events WHERE run_id=? AND type='assignment.start_check' ORDER BY id DESC LIMIT 1").get(c.id);return parse(e?.body)?.passedBefore===true;}).map(c=>c.id);
  if(!reviewers.length||triable&&!trials.length)gaps.push({root:folder.root,files:[...folder.files].slice(0,30),authors:[...folder.authors],lastRun:folder.lastRun,needsReview:!reviewers.length,needsFaults:triable&&!trials.length,proofless,key:key+'@'+folder.last});
 }
 return gaps;
}
export function gapMessage(gaps,workers){
 const names=ids=>workers.filter(w=>ids(w)).slice(0,6).map(w=>`${w.id} (${w.name})`).join(', ');
 return 'Nimbus completion gate: changed code is finished only when somebody who did not write it has checked its final state. Still missing:\n'+gaps.map(gap=>
  `- ${gap.root}: ${[gap.needsReview&&'no review by another worker since the last change (task #'+gap.lastRun+')',gap.needsFaults&&'no deliberate faults were tried since then'].filter(Boolean).join('; ')}. Changed: ${gap.files.join(', ')}. Possible reviewers: ${names(w=>reviews(w.template)&&!gap.authors.includes(w.id))||'none; use another worker that did not write it'}.`+
  (gap.proofless.length?` The check of task ${gap.proofless.map(id=>'#'+id).join(', ')} passed before the work began, so it proves nothing about it; the review must look at that part itself.`:'')).join('\n')+
  '\nGive a reviewer one execution assignment per folder (review only, no change to the program). It asks for: the requirements, each with "pass" or "fail" and the evidence; the real test command with its counts; try_faults with path, sources (the changed program files) and testFiles, and for each unnoticed fault whether a test is missing or the change has no effect; a verdict "approved" or "rejected". A real problem or a missing test goes back to the author as one small assignment, and the final state is checked again. Workers with run_checks also have try_faults. If a review is impossible, say exactly why in your report.';
}
export function gapNote(gaps){
 return '\n\nNot checked independently: '+gaps.map(gap=>path.basename(gap.root)+' ('+[gap.needsReview&&'nobody but its author has reviewed the final code',gap.needsFaults&&'no deliberate faults were tried'].filter(Boolean).join('; ')+')').join('; ')+'.';
}
