// Checks the places that a report cites as evidence ("background.js:1080-1101"). A security review
// (task 3174) approved a build with a file that does not exist and with lines far behind the end
// of a file. Whether a cited place proves the claim is still for a reader to judge; that it exists
// is a fact that Nimbus can check.
import fs from 'node:fs';
import path from 'node:path';
import {namedFolders} from './progress-watch.js';
export const reviews=template=>['reviewer','security-reviewer','qa-engineer'].includes(template);
const PLACE=/(?<![\w@])((?:[A-Za-z]:[\\/])?(?:[\w.@-]+[\\/])*[\w.@-]*[\w-]\.(?:mjs|cjs|jsx?|tsx?|py|json|md|html?|css|ps1|cmd|bat|sh|ya?ml|toml|sql|go|rs|java|cs))(?::|,? lines? |#L)(\d{1,6})(?:\s?(?:-|–|to)\s?L?(\d{1,6}))?/gi;
const SKIP=new Set(['node_modules','.git','__pycache__']);
function listing(folders,limit=20000){
  const files=[],queue=[...folders];let seen=0;
  while(queue.length&&seen<limit){const dir=queue.shift();let entries=[];try{entries=fs.readdirSync(dir,{withFileTypes:true});}catch{continue;}
    for(const entry of entries){if(++seen>limit)break;const file=path.join(dir,entry.name);if(entry.isDirectory()){if(!SKIP.has(entry.name))queue.push(file);}else if(entry.isFile())files.push(file.replaceAll('\\','/'));}}
  return{files,complete:seen<limit&&!queue.length};
}
const lineCount=file=>{const text=fs.readFileSync(file,'utf8');return text.split('\n').length-(text.endsWith('\n')?1:0);};
// opened: files that the worker really read, also outside the folders of its assignment.
export function citationProblems(text,folders,opened=[]){
  const roots=[...new Set((folders||[]).map(folder=>path.resolve(folder)))];if(!roots.length)return[];
  let known=null,plain=String(text||'').replaceAll('\\\\','/').replaceAll('\\','/');const problems=new Map(),lengths=new Map(),extra=[...new Set(opened)].map(file=>String(file).replaceAll('\\','/'));
  // A folder name may contain spaces: a place in a named folder is compared by the rest of its path.
  for(const root of roots){const start=root.replaceAll('\\','/').replace(/\/$/,'')+'/';for(let at=plain.toLowerCase().indexOf(start.toLowerCase());at>=0;at=plain.toLowerCase().indexOf(start.toLowerCase(),at))plain=plain.slice(0,at)+plain.slice(at+start.length);}
  for(const match of plain.matchAll(PLACE)){
    const cited=match[1].replaceAll('\\','/').replace(/^\.\//,''),last=Math.max(Number(match[2]),Number(match[3]||0)),key=cited+':'+match[2]+(match[3]?'-'+match[3]:'');if(problems.has(key))continue;
    let files;
    if(path.isAbsolute(cited))files=fs.existsSync(cited)?[cited]:[];
    else{known??=listing(roots);files=[...known.files,...extra].filter(file=>file.toLowerCase().endsWith('/'+cited.toLowerCase()));if(!files.length&&!known.complete)continue;}
    if(!files.length){problems.set(key,key+': there is no '+cited+' in the folders of this task');continue;}
    const longest=Math.max(...files.map(file=>{if(!lengths.has(file)){let n=0;try{n=lineCount(file);}catch{n=Infinity;}lengths.set(file,n);}return lengths.get(file);}));
    if(last>longest||Number(match[2])<1)problems.set(key,key+': '+cited+' has only '+longest+' lines');
    if(problems.size>=20)break;
  }
  return[...problems.values()];
}
// The folders that the assignment names, without the worker's own result folder.
export function citedFolders(prompt,outputRoot){
  const own=outputRoot?path.resolve(outputRoot).toLowerCase():null;
  return namedFolders(String(prompt||'')).filter(folder=>path.resolve(folder).toLowerCase()!==own&&path.resolve(folder).split(path.sep).length>3);
}
