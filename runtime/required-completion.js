import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {validateCompletionContract} from './delegated-completion.js';
import {redact} from '../redact.js';
const hash=b=>createHash('sha256').update(b).digest('hex');
const within=(r,p)=>{const x=path.relative(r,p);return x&&x!=='..'&&!x.startsWith('..'+path.sep)&&!path.isAbsolute(x);};
const fail=message=>{throw Object.assign(Error(message),{code:'completion_setup_hold',knownNonexecution:true,hold:true});};
export function verifyPins(pins){for(const p of pins){const s=fs.lstatSync(p.path);if(!s.isFile()||s.isSymbolicLink()||hash(fs.readFileSync(p.path))!==p.sha256)throw Error('Evidence pin mismatch: '+p.path);}}
export function verifyOwned(c){
 for(const output of c.outputs){
 if(!within(path.resolve(c.outputRoot),path.resolve(output)))throw Error('Output outside owned root');
 let p=path.resolve(output);while(true){try{if(fs.lstatSync(p).isSymbolicLink())throw Error('Linked output ancestor');}catch(e){if(e.code!=='ENOENT')throw e;}const next=path.dirname(p);if(next===p)break;p=next;}
 }
}
// Project only the validated task requirements into the child's assignment.
// This is guidance, not authority: terminal acceptance still reloads the immutable
// DB binding and actual journal evidence. Never serialize extra caller fields.
export function completionAssignmentContext(c){
 if(!c)return '';
 const pins=values=>values.map(({path,sha256})=>({path,sha256}));
 const requirements={version:c.version,outputRoot:c.outputRoot,inputPins:pins(c.inputPins),sourcePins:pins(c.sourcePins),outputs:c.outputs,
  ...(c.artifactPins?{artifactPins:pins(c.artifactPins)}:{}),
  steps:c.checks.map((check,index)=>({id:c.stepIds[index],check:{args:check.args,assertions:check.assertions}}))};
 return '\nNimbus required completion metadata (not additional permissions):\n'+JSON.stringify(requirements)+'\nCreate the declared outputs without changing pinned inputs or checker sources. Invoke run_checks with the exact declared arguments and satisfy its assertions. After the final check, read_file every declared output using its exact path. Later mutations require fresh checks. Return only after the required evidence exists; preserve any refusal, stop or uncertain-effect hold.'+checkerSources(c)+inputTexts(c);
}
// Short written instructions go with the assignment, which always stays in view. What a worker reads by
// itself is left out again when the window of the local model is full: task 3176 read its list of findings
// four times in 45 minutes, and in between it planned a repair for a finding that it had made up.
function inputTexts(c,room=9000){
 const own=new Set([...c.sourcePins,...c.checks.flatMap(check=>(check.args.files||[]).map(f=>({path:path.resolve(check.args.path||'.',f)})))].map(p=>path.resolve(p.path).toLowerCase())),parts=[];
 for(const {path:file} of c.inputPins){
  if(!/\.(?:md|txt)$/i.test(file)||own.has(path.resolve(file).toLowerCase()))continue;
  let text;try{if(fs.statSync(file).size>room*3)continue;text=redact(fs.readFileSync(file,'utf8'));}catch{continue;}
  if(text.length>room)continue;
  room-=text.length;parts.push(`--- ${file} ---\n${text}`);
 }
 return parts.length?'\nThe written instructions that belong to this assignment, complete. You do not have to read these files again; look here instead of working from memory.\n'+parts.join('\n'):'';
}
// The checker decides what is accepted, so the worker gets its text with the assignment. (Task
// 3172: the check wanted another version number than the assignment and the copied files had.)
function checkerSources(c,room=9000){
 const parts=[];
 for(const file of new Set(c.checks.flatMap(check=>(check.args.files||[]).map(f=>path.resolve(check.args.path||'.',f))))){
  let source;try{source=fs.readFileSync(file,'utf8');}catch{continue;}
  if(source.length>room){parts.push(`--- ${file} --- (${source.length} characters; read it before you start)`);continue;}
  room-=source.length;parts.push(`--- ${file} ---\n${source}`);
 }
 return parts.length?'\nThese check files decide whether the work is accepted. Compare them with the task before you start: a value they want that the task does not mention (a version, name or count) belongs to the work when it concerns files in the output folder. If a check contradicts the task, report that at once instead of finishing first.\n'+parts.join('\n'):'';
}
// A checker with a fixed artifact path that is neither under this assignment's outputRoot nor
// one of its pins cannot see this assignment's result: it passes or fails on some other run's
// file, whatever the worker does (tasks 3111 and 3113 wrote to -r2 and -r3 while the checker
// read the first attempt's receipt). Checkers that build the path or read the environment are
// left alone.
function verifyCheckerTarget(d){
 const same=p=>path.resolve(p).toLowerCase(),root=same(d.outputRoot),pins=[...d.inputPins,...d.sourcePins].map(p=>same(p.path));
 const foreign=[];
 for(const s of d.steps)for(const file of s.check.args.files){
  const source=fs.readFileSync(path.resolve(s.check.args.path,file),'utf8');
  if(source.includes('process.env')||source.includes(path.basename(d.outputRoot)+'/')||source.includes(path.basename(d.outputRoot)+'\\')||new RegExp('[\'"`]'+path.basename(d.outputRoot).replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'[\'"`]').test(source))return;
  for(const [,raw] of source.matchAll(/['"`]([a-zA-Z]:[\\/][^'"`\n]*[\\/]artifacts[\\/][^'"`\n]+)['"`]/g)){
   const target=same(raw.replaceAll('\\\\','\\'));
   if(target===root||within(root,target))return;
   if(pins.some(p=>p===target||within(target,p)))continue;
   foreign.push(raw);
  }
 }
 if(foreign.length)fail('The checker cannot see this assignment\'s result (no child was created; nothing ran): it reads '+JSON.stringify(foreign[0])+', but outputRoot is '+JSON.stringify(d.outputRoot)+'. Next step: either set outputRoot and outputs to the folder the checker reads, or save a checker that reads the declared output and pin that one.');
}
// A reviewer must be able to finish with a rejection. A checker that accepts only "approved" and no
// findings decides the review before it began: the reviewer can then only approve or fail (tasks
// 3173 and 3174 nearly got such checkers). A gate that reads the receipt of another task, for
// example before publishing, is meant to demand an approval and stays allowed.
export function dictatedVerdict(source){
 const code=String(source).replace(/^\s*\/\/.*$/gm,'').replace(/\/\*[\s\S]*?\*\//g,'');
 for(const statement of code.split(/;|\n(?=\s*(?:assert|test|const|let|if|for|})\b)/)){
  if(!/\bassert\b/.test(statement)||/\bif\s*\(/.test(statement)||/reject|fail|block(?:ed|ing)\b|declin|changes[_ -]?request|incomplete|inconclusive/i.test(statement))continue;
  const verdict=/\b(?:verdict|decision|recommendation)\b/i.test(statement)&&/['"`\/^(](?:approved?|accept(?:ed)?|pass(?:ed)?|clean|green)\b/i.test(statement);
  if(verdict||/\.(?:approved|accepted)\b[^,;]*(?:,|===?)\s*true\b/.test(statement)||/\bassert(?:\.\w+)?\(\s*[\w.?[\]]*\b(?:blockers|findings|issues|vulnerabilities)(?:\s*,\s*\[\s*\]|\.length\s*(?:,|===?)\s*0\b)/i.test(statement))return statement.trim().replace(/\s+/g,' ').slice(0,160);
 }
 return null;
}
function verifyOpenVerdict(d){
 const root=path.resolve(d.outputRoot).toLowerCase();
 for(const s of d.steps)for(const file of s.check.args.files){
  const source=fs.readFileSync(path.resolve(s.check.args.path,file),'utf8'),dictated=dictatedVerdict(source);if(!dictated)continue;
  const gate=[...source.matchAll(/['"`]([a-zA-Z]:[\\/][^'"`\n]*\.json)['"`]/g)].some(([,raw])=>{const target=path.resolve(raw.replaceAll('\\\\','\\')).toLowerCase();return !within(root,target);});
  if(!gate)fail('The checker decides the result of the review in advance (no child was created; nothing ran): '+JSON.stringify(dictated)+'. The worker could then only approve or fail, never report a real problem. Next step: save a checker that accepts an approval and a rejection alike, and pin that one: the verdict is "approved" or "rejected", every requirement has a result ("pass" or "fail") with evidence, commands and counts are recorded as observed, and a rejection names its blockers. When the task is done, read the verdict in its receipt yourself and act on it.');
 }
}
// Fills in what follows without doubt from the rest of the descriptor. In 30 days 174 of 557
// assignments were sent back, most of them for such a field, and each new try costs a local
// coordinator about two minutes. Nothing given is changed, and nothing is guessed: a checksum
// must still come from the coordinator, and every rule is checked afterwards as before.
export function completedDescriptor(d){
 if(!d||typeof d!=='object'||Array.isArray(d))return d;
 const out={...d},list=v=>Array.isArray(v)&&v.length>0,absolute=p=>typeof p==='string'&&path.isAbsolute(p),pinned=v=>list(v)&&v.every(p=>absolute(p?.path)&&/^[a-f0-9]{64}$/.test(p.sha256));
 if(out.version===undefined&&list(out.outputs)&&out.artifactPins===undefined)out.version=2;
 if(out.version!==2)return out;
 const folders=list(out.outputs)&&out.outputs.every(absolute)?[...new Set(out.outputs.map(p=>path.dirname(path.resolve(p))))]:[];
 if(out.outputRoot===undefined&&folders.length===1)out.outputRoot=folders[0];
 const checker=p=>/\.test\.(?:mjs|cjs|js)$/.test(p),checkers=pinned(out.sourcePins)?out.sourcePins.filter(p=>checker(p.path)):[];
 if(out.steps===undefined&&checkers.length===1)out.steps=[{id:'check-1',check:{args:{runner:'node_test',path:path.dirname(path.resolve(checkers[0].path)),files:[checkers[0].path]},assertions:[{path:'pass',equals:true}]}}];
 if(list(out.steps))out.steps=out.steps.map((step,index)=>{
  if(!step||typeof step!=='object'||!step.check||typeof step.check!=='object')return step;
  const check={...step.check},args=check.args&&typeof check.args==='object'?{...check.args}:check.args;
  if(args&&list(args.files)&&args.files.every(absolute)&&args.files.every(checker)){args.runner??='node_test';args.path??=path.dirname(path.resolve(args.files[0]));check.args=args;}
  if(check.assertions===undefined&&args?.runner==='node_test')check.assertions=[{path:'pass',equals:true}];
  return{...step,id:step.id??'check-'+(index+1),check};
 });
 if(!list(out.inputPins)&&pinned(out.sourcePins))out.inputPins=out.sourcePins.map(p=>({...p}));
 if(!list(out.sourcePins)&&pinned(out.inputPins)&&list(out.steps)){
  const used=new Set(out.steps.flatMap(step=>list(step?.check?.args?.files)&&absolute(step.check.args.path)?step.check.args.files.map(f=>path.resolve(step.check.args.path,String(f)).toLowerCase()):[]));
  const own=out.inputPins.filter(p=>used.has(path.resolve(p.path).toLowerCase()));if(used.size&&own.length===used.size)out.sourcePins=own.map(p=>({...p}));
 }
 return out;
}
export function compileRequiredCompletion(scope,d,ownedRoot){
 if(scope==='execution'&&ownedRoot&&(!d||!path.isAbsolute(d.outputRoot||'')||![ownedRoot].flat().some(root=>within(path.resolve(root),path.resolve(d.outputRoot)))))fail('Output root must be strictly within target owned artifacts directory'+([ownedRoot].flat().length>1?' or the project folder: '+[ownedRoot].flat().join(' or '):''));
 if(scope==='conversation'){if(d!==undefined)fail('Conversation cannot carry execution proof');return undefined;}
 if(scope!=='execution')fail('Explicit executionScope required for NEW ask_worker');
 try{
 if(!d||![1,2].includes(d.version)||!path.isAbsolute(d.outputRoot)||!Array.isArray(d.steps)||!d.steps.length||new Set(d.steps.map(s=>s.id)).size!==d.steps.length)fail('Validated execution descriptor required');
 for(const s of d.steps)if(!/^[a-zA-Z0-9._-]+$/.test(s.id)||!s.check)fail('Fixed step IDs and exact checker required');
 for(const name of (d.version===2?['inputPins','sourcePins']:['inputPins','sourcePins','artifactPins']))if(!Array.isArray(d[name])||!d[name].length||d[name].some(p=>!path.isAbsolute(p.path)||!/^[a-f0-9]{64}$/.test(p.sha256)))fail('Explicit '+name+' required');
 if(d.version===2){
 if(d.artifactPins!==undefined)fail('Fresh outputs use outputs, not artifactPins');
 for(const s of d.steps){
 const a=s.check.args;
 if(a?.runner!=='node_test'||!Array.isArray(a.files)||!a.files.length)fail('Fresh outputs require explicit node_test files');
 for(const file of a.files)if(!d.sourcePins.some(p=>path.resolve(p.path)===path.resolve(a.path,file)))fail('Every checker entry must be source-pinned');
 }
 }
 const c={...validateCompletionContract({outputs:d.version===2?d.outputs:d.artifactPins.map(p=>p.path),checks:d.steps.map(s=>s.check)}),version:d.version,outputRoot:d.outputRoot,inputPins:d.inputPins,sourcePins:d.sourcePins,artifactPins:d.artifactPins,stepIds:d.steps.map(s=>s.id)};
 verifyOwned(c);verifyPins([...c.inputPins,...c.sourcePins]);if(d.version===2){verifyCheckerTarget(d);verifyOpenVerdict(d);}return JSON.parse(JSON.stringify(c));
 }catch(e){fail(e.message);}
}
