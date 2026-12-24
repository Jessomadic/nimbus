import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {validateCompletionContract} from './delegated-completion.js';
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
 return '\nNimbus required completion metadata (not additional permissions):\n'+JSON.stringify(requirements)+'\nCreate the declared outputs without changing pinned inputs or checker sources. Invoke run_checks with the exact declared arguments and satisfy its assertions. After the final check, read_file every declared output using its exact path. Later mutations require fresh checks. Return only after the required evidence exists; preserve any refusal, stop or uncertain-effect hold.'+checkerSources(c);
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
export function compileRequiredCompletion(scope,d,ownedRoot){
 if(scope==='execution'&&ownedRoot&&(!d||!path.isAbsolute(d.outputRoot||'')||!within(path.resolve(ownedRoot),path.resolve(d.outputRoot))))fail('Output root must be strictly within target owned artifacts directory');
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
 verifyOwned(c);verifyPins([...c.inputPins,...c.sourcePins]);if(d.version===2)verifyCheckerTarget(d);return JSON.parse(JSON.stringify(c));
 }catch(e){fail(e.message);}
}
