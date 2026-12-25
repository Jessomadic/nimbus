// Deliberate faults: build one fault at a time into a COPY of finished code and run its tests. A fault that no
// test notices marks a protection that a later change could remove without anybody seeing it. The project itself
// is never changed. (Affirm, 2026-12-24: 107 passing tests, yet seven protections could be taken out unnoticed.)
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {capture} from './process.js';
const JS=/\.[cm]?jsx?$/i,TS=/\.[cm]?tsx?$/i,PY=/\.py$/i;
export const languageOf=file=>JS.test(file)?'js':TS.test(file)?'ts':PY.test(file)?'py':null;
export const isTestFile=file=>/(?:^|[\\/])(?:tests?|__tests__|spec)[\\/]|(?:^|[\\/])(?:test_[^\\/]*|[^\\/]*_test)\.py$|\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(file);
const fail=message=>{throw new Error(message);};

// The same text without what is no code, position by position: comments become blanks, texts and patterns a mark.
export function codeOnly(source,language){
 const out=source.split('');
 const blank=(from,to,mark)=>{for(let k=from;k<to&&k<out.length;k++)if(out[k]!=='\n')out[k]=mark;};
 let i=0,word='';
 while(i<source.length){
  const c=source[i],two=source.slice(i,i+2);let end=0;
  if(language==='py'){
   if(c==='#')end=source.indexOf('\n',i);
   else if(c==='"'||c==="'"){
    const triple=source.slice(i,i+3)===c.repeat(3),mark=triple?c.repeat(3):c;let k=i+mark.length;
    while(k<source.length&&source.slice(k,k+mark.length)!==mark){if(source[k]==='\\')k++;else if(!triple&&source[k]==='\n')break;k++;}
    end=k+mark.length;
   }
  }else if(two==='//')end=source.indexOf('\n',i);
  else if(two==='/*'){const k=source.indexOf('*/',i+2);end=k<0?-1:k+2;}
  else if(c==='"'||c==="'"||c==='`'){
   let k=i+1;while(k<source.length&&source[k]!==c){if(source[k]==='\\')k++;else if(c!=='`'&&source[k]==='\n')break;k++;}
   end=k+1;
  }else if(c==='/'&&(/^$|[(,=:[!&|?{};+\n~<>%*-]$/.test(word)||/(?:^|\W)(?:return|typeof|case|in|of|do|else)$/.test(source.slice(Math.max(0,i-12),i).trimEnd()))){
   let k=i+1,set=false;while(k<source.length&&source[k]!=='\n'&&(source[k]!=='/'||set)){if(source[k]==='\\')k++;else if(source[k]==='[')set=true;else if(source[k]===']')set=false;k++;}
   if(source[k]==='/')end=k+1;
  }
  if(end){if(end<0)end=source.length;blank(i,end,c==='#'||two==='//'||two==='/*'?' ':'\u0001');word='x';i=end;continue;}
  if(c==='\n'||/\S/.test(c))word=c;
  i++;
 }
 return out.join('');
}
function closing(code,open){let depth=0;for(let k=open;k<code.length;k++){if(code[k]==='(')depth++;else if(code[k]===')'&&--depth===0)return k;}return -1;}
const SWAPS={'===':'!==','!==':'===','==':'!=','!=':'==','<=':'<','>=':'>','<':'<=','>':'>=','&&':'||','||':'&&'};
// Faults that a person makes too: a condition that never holds, a comparison the wrong way, a limit off by one.
export function faultsFor(source,language,{lines=null}={}){
 const code=codeOnly(source,language),starts=[0];for(let k=0;k<source.length;k++)if(source[k]==='\n')starts.push(k+1);
 const lineAt=at=>{let lo=0,hi=starts.length-1;while(lo<hi){const mid=(lo+hi+1)>>1;if(starts[mid]<=at)lo=mid;else hi=mid-1;}return lo+1;};
 const found=[],add=(rank,kind,start,end,text)=>{const line=lineAt(start);if(lines&&!lines.has(line))return;const own=code.slice(starts[line-1],starts[line]??code.length);if(/^\s*(?:import|from|export\s+\*|export\s+\{)\b/.test(own))return;found.push({rank,kind,line,start,end,text});};
 const each=(re,use)=>{for(const m of code.matchAll(re))use(m,m.index);};
 if(language==='py')each(/^([ \t]*(?:el)?if[ \t]+)([^\n]+?):[ \t]*(?=\n|$)/gm,(m,at)=>add(0,'the condition never holds',at+m[1].length,at+m[1].length+m[2].length,'False'));
 else each(/\bif\s*\(/g,(m,at)=>{const open=at+m[0].length-1,close=closing(code,open);if(close>open)add(0,'the condition never holds',open+1,close,'false');});
 each(language==='py'?/(?<![<>=!:\-+*/%&|^@])(==|!=|<=|>=|<|>)(?![<>=])/g:/(?<![<>=!+\-*/%&|^?])(===|!==|==|!=|<=|>=|<|>)(?![<>=])/g,(m,at)=>{
  if(language==='ts'&&/^[<>]$/.test(m[1]))return;add(1,'the comparison is changed',at,at+m[1].length,SWAPS[m[1]]);});
 if(language==='py')each(/\b(and|or)\b/g,(m,at)=>add(2,'"and" and "or" are exchanged',at,at+m[1].length,m[1]==='and'?'or':'and'));
 else each(/&&|\|\|(?!=)/g,(m,at)=>{if(source[at+2]!=='=')add(2,'"and" and "or" are exchanged',at,at+2,SWAPS[m[0]]);});
 if(language==='py')each(/\bnot[ \t]+(?!in\b)/g,(m,at)=>{if(!/\bis\s*$/.test(code.slice(Math.max(0,at-6),at)))add(2,'"not" is missing',at,at+m[0].length,'');});
 else each(/!(?![=])(?=[\w$(])/g,(m,at)=>add(2,'"not" is missing',at,at+1,''));
 each(language==='py'?/\b(True|False)\b/g:/(?<![.\w$])(true|false)(?![\w$]|\s*:)/g,(m,at)=>add(3,'true and false are exchanged',at,at+m[1].length,{True:'False',False:'True',true:'false',false:'true'}[m[1]]));
 if(language==='py')each(/^([ \t]*return[ \t]+)(\S[^\n]*?)[ \t]*(?=\n|$)/gm,(m,at)=>{const from=at+m[1].length,to=from+m[2].length;if(!/^(?:None|False)$/.test(m[2])&&!/[([{,\\]$/.test(m[2]))add(4,'nothing is returned',from,to,'None');});
 else each(/\breturn\b[ \t]*([^;\n{}]+);/g,(m,at)=>{const from=at+m[0].length-1-m[1].length;if(!/^(?:undefined|null|false)$/.test(m[1].trim()))add(4,'nothing is returned',from,from+m[1].length,(/^\w/.test(m[1])||source[from-1]===' '?'':' ')+'undefined');});
 each(/(?<![\w.$])\d+(?![\w.])/g,(m,at)=>{if(m[0].length<10)add(5,'the number is one higher',at,at+m[0].length,String(Number(m[0])+1));});
 return found.sort((a,b)=>a.start-b.start||a.rank-b.rank);
}
// One fault per line first, spread over the whole file, then the second one of each line, and so on. Changed
// numbers come last: many of them are only sizes. Always the same order, so the next call goes on where this one ended.
export function ordered(faults){return[...spread(faults.filter(f=>f.rank<5)),...spread(faults.filter(f=>f.rank>=5))];}
function spread(faults){
 const perLine=new Map();for(const f of [...faults].sort((a,b)=>a.rank-b.rank||a.start-b.start)){const key=(f.file||'')+':'+f.line;if(!perLine.has(key))perLine.set(key,[]);perLine.get(key).push(f);}
 const rounds=[];for(const list of [...perLine.values()].sort((a,b)=>(a[0].file||'').localeCompare(b[0].file||'')||a[0].line-b[0].line))list.forEach((f,n)=>(rounds[n]??=[]).push(f));
 return rounds.flatMap(round=>round.map((f,n)=>[(n*0.6180339887)%1,n,f]).sort((a,b)=>a[0]-b[0]||a[1]-b[1]).map(x=>x[2]));
}
const inside=(root,file)=>{const full=path.resolve(root,String(file)),relative=path.relative(root,full);if(!relative||relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative))fail('This file is not in the project folder: '+file);return relative;};
const SKIP=/^(?:\.git|node_modules|__pycache__|\.venv|venv|\.pytest_cache)$/;
function inventory(root){
 let files=0,bytes=0;const walk=dir=>{for(const e of fs.readdirSync(dir,{withFileTypes:true})){if(SKIP.test(e.name)||e.isSymbolicLink())continue;const p=path.join(dir,e.name);if(e.isDirectory())walk(p);else if(e.isFile()){files++;bytes+=fs.statSync(p).size;}
  if(files>20000||bytes>300e6)fail('This folder is too large to copy (more than 20,000 files or 300 MB). Give the folder of the changed program instead of the whole project.');}};
 walk(root);return{files,bytes};
}
// Installed packages are linked, not copied. Node also finds those of a folder above the program, so the copy
// gets the nearest ones too (the tests of Nimbus itself could not start in a copy without them).
async function copyProject(root){
 let temporary=os.tmpdir();try{temporary=fs.realpathSync.native(temporary);}catch{/* the short name works for most programs */}
 const dir=fs.mkdtempSync(path.join(temporary,'nimbus-faults-')),links=[],packages=[];
 await fs.promises.cp(root,dir,{recursive:true,filter:source=>{if(source===root)return true;const name=path.basename(source);if(name==='node_modules')packages.push(source);if(SKIP.test(name))return false;return !fs.lstatSync(source).isSymbolicLink();}});
 const link=(from,to)=>{try{fs.symlinkSync(fs.realpathSync(from),to,'junction');links.push(to);}catch{/* tests without packages still run */}};
 for(const from of packages)link(from,path.join(dir,path.relative(root,from)));
 if(!links.includes(path.join(dir,'node_modules')))for(let up=path.dirname(root);;up=path.dirname(up)){const from=path.join(up,'node_modules');if(fs.existsSync(from)){link(from,path.join(dir,'node_modules'));break;}if(up===path.dirname(up))break;}
 return{dir,links};
}
async function removeCopy({dir,links}){
 // Only the links go, never the packages behind them.
 for(const link of links)try{if(fs.lstatSync(link).isSymbolicLink())fs.unlinkSync(link);}catch{/* already gone */}
 try{await fs.promises.rm(dir,{recursive:true,force:true,maxRetries:8,retryDelay:150});}catch{/* the system cleans its temporary folder */}
}
// A test that opens the original folder by its full path would never see a fault in the copy.
export function readsOriginal(text,root){
 const plain=s=>s.replaceAll('\\\\','/').replaceAll('\\','/').toLowerCase();return plain(text).includes(plain(root).replace(/\/$/,''));
}
async function changedLines(root,base,file,execute){
 const target=path.join(root,file);let argv;
 if(base==='git')argv=['-C',root,'diff','--no-ext-diff','--no-textconv','--unified=0','HEAD','--',file];
 else{const before=path.join(base,file);if(!fs.existsSync(before))return null;argv=['diff','--no-index','--no-ext-diff','--no-textconv','--unified=0','--',before,target];}
 const r=await execute('git',argv,{cwd:root,timeout:30000});if(r.exitCode!==0&&!(base!=='git'&&r.exitCode===1))return null;
 const lines=new Set();for(const [,from,count] of r.stdout.matchAll(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/gm))for(let k=0;k<Number(count??1);k++)lines.add(Number(from)+k);
 return lines;
}
async function start(executable,argv,{cwd,timeout,signal,env}){
 try{const r=await capture(executable,argv,{cwd,timeout,signal,env,resultEvidence:true});return{exitCode:0,stdout:r.stdout,stderr:r.stderr};}
 catch(error){
  if(signal?.aborted)throw error;
  if(error.evidence?.timedOut)return{exitCode:null,stdout:error.stdout||'',stderr:error.stderr||'',timedOut:true};
  if(error.exitCode===0)return{exitCode:0,stdout:'',stderr:''}; // only the output was too long
  if(Number.isInteger(error.exitCode))return{exitCode:error.exitCode,stdout:error.stdout||'',stderr:error.stderr||''};
  throw error;
 }
}
export async function tryFaults({root,sources,testFiles,python,base,faults:own,limit=12,offset=0,timeoutSeconds=120,lanes,signal,environment=process.env,execute}){
 root=path.resolve(root);if(path.parse(root).root===root||!fs.statSync(root).isDirectory())fail('path must be the folder of the program');
 const env={...environment,PYTHONDONTWRITEBYTECODE:'1',PYTHONUTF8:'1',NIMBUS_FAULT_TRIAL:'1'};delete env.NODE_TEST_CONTEXT;
 const go=execute||((exe,argv,options)=>start(exe,argv,{env,signal,...options}));
 if(!Array.isArray(testFiles)||!testFiles.length)fail('testFiles must name the test files of this program');
 if(!Array.isArray(sources)||!sources.length)fail('sources must name the program files in which faults are tried');
 const tests=testFiles.map(f=>inside(root,f)),programs=[...new Set(sources.map(f=>inside(root,f)))];
 for(const f of [...tests,...programs])if(!fs.existsSync(path.join(root,f)))fail('This file does not exist: '+f);
 for(const f of tests)if(!['js','py'].includes(languageOf(f)))fail('Only Node test files (.mjs, .cjs, .js) and Python unittest files (.py) can be run: '+f);
 for(const f of programs){if(!languageOf(f))fail('Faults can be tried in JavaScript, TypeScript and Python files: '+f);if(isTestFile(f)||tests.includes(f))fail('sources are program files, not tests: '+f);}
 if(python&&!(path.isAbsolute(python)&&/^python(?:3(?:\.\d+)?)?(?:\.exe)?$/i.test(path.basename(python))&&fs.existsSync(python)))fail('python must be the full path of an existing python.exe');
 for(const f of tests)if(readsOriginal(fs.readFileSync(path.join(root,f),'utf8'),root))fail('The test '+f+' opens the original folder by its full path, so it would not see a fault in the copy. Use the tests that belong to the program and find it by a relative path.');
 if(base&&base!=='git'&&!(path.isAbsolute(base)&&fs.existsSync(base)))fail('base must be "git" or the full path of the folder with the version before the change');
 const read=file=>fs.readFileSync(path.join(root,file),'utf8');let list=[],everything=[];
 if(own?.length){
  for(const f of own){const file=inside(root,f.file);if(!programs.includes(file))fail('List '+f.file+' in sources too');const text=read(file).replaceAll('\r\n','\n'),n=typeof f.find==='string'&&f.find?text.split(f.find).length-1:0;
   if(n!==1)fail('The text to replace must be in '+f.file+' exactly once; it is there '+n+' times: '+JSON.stringify(String(f.find).slice(0,120)));
   const at=text.indexOf(f.find);list.push({file,kind:String(f.name||'own fault').slice(0,200),line:text.slice(0,at).split('\n').length,start:at,end:at+f.find.length,text:String(f.replace??'')});}
 }else{
  for(const file of programs){const text=read(file).replaceAll('\r\n','\n'),lines=base?await changedLines(root,base,file,go):null;if(base&&lines&&!lines.size)continue;for(const f of faultsFor(text,languageOf(file),{lines}))everything.push({...f,file});}
  list=ordered(everything);
 }
 const total=list.length,part=list.slice(offset,offset+limit);if(!total)return{path:root,pass:true,total:0,tried:0,noticed:0,unnoticed:[],note:'There is nothing to try: no changed line in these files holds a condition, comparison, number or result.'};
 inventory(root);
 const js=tests.filter(f=>languageOf(f)==='js'),py=tests.filter(f=>languageOf(f)==='py'),interpreter=python||(process.platform==='win32'?'python.exe':'python3');
 const runTests=async(dir,timeout)=>{
  const why=r=>{const all=(r.stdout+'\n'+r.stderr).split('\n'),first=all.findIndex(l=>/\b\w*Error\b/.test(l));return (first<0?all.slice(-25):all.slice(first,first+12)).join('\n').trim().slice(0,1500);};
  const said=r=>/^\s*not ok \d+ - (.+)$/m.exec(r.stdout)?.[1]||/^(?:FAIL|ERROR): (\S+)/m.exec(r.stderr)?.[1]||'';
  for(const [exe,argv,use] of [[process.execPath,['--no-warnings','--test','--test-reporter=tap','--test-concurrency=1',...js.map(f=>path.join(dir,f))],js.length],[interpreter,['-B','-m','unittest','-f',...py.map(f=>f.replaceAll('\\','/'))],py.length]]){
   if(!use)continue;const r=await go(exe,argv,{cwd:dir,timeout});if(r.timedOut)return{failed:true,by:'the tests no longer end'};if(r.exitCode!==0)return{failed:true,by:said(r).slice(0,200),output:why(r)};
  }
  return{failed:false};
 };
 const syntaxOk=async(dir,file)=>{
  const language=languageOf(file);if(language==='ts'||/\.jsx$/i.test(file))return true;
  const r=language==='py'?await go(interpreter,['-I','-c','import ast,sys;ast.parse(open(sys.argv[1],encoding="utf-8").read())',path.join(dir,file)],{cwd:dir,timeout:30000}):await go(process.execPath,['--check',path.join(dir,file)],{cwd:dir,timeout:30000});
  return r.exitCode===0;
 };
 const copies=[],results=[],blind=[];
 try{
  copies.push(await copyProject(root));const first=copies[0].dir,t0=Date.now(),before=await runTests(first,timeoutSeconds*1000),took=Date.now()-t0;
  if(before.failed)return{path:root,pass:false,total,tried:0,error:'The tests already fail without a fault'+(before.by?' ('+before.by+')':'')+'. Repair them first; then try the faults.',output:before.output};
  const longest=Math.max(15000,Math.min(timeoutSeconds*1000,took*5));
  // Does a test use the file at all? An empty file has to be noticed, or every trial in it says nothing.
  for(const file of new Set(part.map(f=>f.file))){const p=path.join(first,file),text=fs.readFileSync(p);fs.writeFileSync(p,'');if(!(await runTests(first,longest)).failed)blind.push(file);fs.writeFileSync(p,text);}
  const jobs=part.filter(f=>!blind.includes(f.file)),width=Math.max(1,Math.min(lanes??Math.min(3,Math.floor(os.cpus().length/4)),jobs.length));
  while(copies.length<width)copies.push(await copyProject(root));
  await Promise.all(copies.slice(0,width).map(async({dir})=>{
   for(let f;(f=jobs.shift());){
    signal?.throwIfAborted();const p=path.join(dir,f.file),original=fs.readFileSync(p),text=original.toString('utf8').replaceAll('\r\n','\n');
    const line=t=>t.slice(t.lastIndexOf('\n',f.start-1)+1).split('\n')[0].trim().slice(0,220),changed=text.slice(0,f.start)+f.text+text.slice(f.end);
    fs.writeFileSync(p,changed);
    try{
     if(!own?.length&&!(await syntaxOk(dir,f.file))){results.push({f,invalid:true});continue;}
     const r=await runTests(dir,longest);results.push({f,noticed:r.failed,by:r.by,before:line(text),after:line(changed)});
    }finally{fs.writeFileSync(p,original);}
   }
  }));
  const valid=results.filter(r=>!r.invalid),missed=valid.filter(r=>!r.noticed).sort((a,b)=>a.f.file.localeCompare(b.f.file)||a.f.line-b.f.line),next=offset+part.length;
  return{path:root,pass:missed.length===0&&!blind.length,total,tried:valid.length,noticed:valid.length-missed.length,
   unnoticed:missed.map(r=>({file:r.f.file.replaceAll('\\','/'),line:r.f.line,fault:r.f.kind,before:r.before,after:r.after})),
   ...(blind.length?{noTestUses:blind.map(f=>f.replaceAll('\\','/'))}:{}),testSeconds:Math.round(took/100)/10,...(next<total?{nextOffset:next,remaining:total-next}:{}),
   note:missed.length||blind.length?'Every fault in "unnoticed" is either a missing test or a change without any effect. Decide for each one which it is and give the reason; write the missing tests. No test uses the files in "noTestUses" at all.':'Every fault that was tried is noticed by a test.'};
 }finally{for(const copy of copies)await removeCopy(copy);}
}
