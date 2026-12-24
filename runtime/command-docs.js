// The official pages of the Windows commands and PowerShell cmdlets, one file per command, in the
// shared folder reference/windows-terminal. A worker is pointed to the right page when a command fails.
import fs from 'node:fs';
import path from 'node:path';
import {DATA_DIR} from './data-dir.js';
import {neverRan} from './shell-habits.js';
export const COMMAND_DOCS=path.join(DATA_DIR,'shared','reference','windows-terminal');
let cache=null;
function pages(root){
  if(cache?.root===root&&Date.now()-cache.at<600000)return cache.map;
  const map=new Map();
  for(const kind of ['local-help','powershell','commands'])try{for(const file of fs.readdirSync(path.join(root,kind)))if(file.endsWith('.md'))map.set(file.slice(0,-3).toLowerCase(),path.join(root,kind,file));}catch{}
  cache={root,at:Date.now(),map};return map;
}
const ALIASES={copy:'copy-item',cp:'copy-item',move:'move-item',mv:'move-item',del:'remove-item',rm:'remove-item',rmdir:'remove-item',dir:'get-childitem',ls:'get-childitem',gci:'get-childitem',type:'get-content',cat:'get-content',gc:'get-content',sls:'select-string',echo:'write-output',cd:'set-location',sc:'set-content',set:'set-variable',sort:'sort-object',where:'where-object',curl:'invoke-webrequest',wget:'invoke-webrequest',iwr:'invoke-webrequest',start:'start-process',kill:'stop-process',ps:'get-process'};
const KEYWORDS=new Set(['if','else','elseif','for','foreach','while','do','switch','try','catch','finally','return','function','param','break','continue','exit','throw','begin','process','end','in']);
// Commands run in PowerShell: "sc" there is Set-Content, "sc.exe" is the service tool.
// Some tools have a page for each subcommand (schtasks-create.md); that one is the better answer.
export function commandPages(command,root=COMMAND_DOCS){
  const map=pages(root),found=[];if(!map.size)return found;
  const plain=String(command||'').slice(0,20000).replace(/"(?:[^"\`]|\`.)*"|'[^']*'/g,'""');
  for(const match of plain.matchAll(/(?:^|[;|&(){}\n]|\bthen\b)\s*(?:&\s*)?([A-Za-z][\w-]*)(\.exe)?(?:\s+\/?([A-Za-z][\w-]*))?(?=\s|$|[;|)}(.:=\/\\,])/g)){
    const name=match[1].toLowerCase();if(KEYWORDS.has(name))continue;
    const key=match[2]?name:ALIASES[name]||name,sub=match[3]&&map.get(key+'-'+match[3].toLowerCase()),file=sub||map.get(key);
    if(file&&!found.some(page=>page.file===file))found.push({name:match[1]+(match[2]||''),file});
  }
  return found;
}
export function commandHint(state,name,args,result,root=COMMAND_DOCS){
  if(!['exec_command','shell'].includes(name)||!Number.isInteger(result?.exitCode)||result.exitCode===0||result.status==='running')return null;
  const command=String(args?.command||'');
  const refused=neverRan(result);
  if(!refused&&/\brobocopy\b/i.test(command)&&result.exitCode<8&&result.exitCode>0)return{exitCodeNote:'robocopy: an exit code below 8 is a success (1 = files were copied, 2 = extra files at the destination, 3 = both). Nothing has to be repeated.'};
  // Commands already run in Windows PowerShell 5.1. Two habits from other shells fail there; in 14
  // days a second PowerShell inside double quotes failed 28 of 39 times.
  if(/^\s*(?:powershell|pwsh)(?:\.exe)?\b[^"]*-command\s+"/i.test(command)&&/(?:^|[^`])\$/.test(command))return{shellNote:'Your command already runs in Windows PowerShell. Inside powershell -Command "..." the outer PowerShell replaced every $variable before the inner one started, so they were empty there. Send the inner command directly, without powershell -Command and the outer quotes.'};
  if(/'(?:&&|\|\|)' is not a valid statement separator/.test(String(result.output??'')+String(result.stderr??'')))return{shellNote:'Commands run in Windows PowerShell 5.1, which has no && and ||. Nothing ran. Use the full path instead of cd, or write: Set-Location "<folder>"; if ($?) { <next command> }'};
  if(refused)return{shellNote:'Nothing of this command ran: PowerShell refused it because of its syntax. No file was copied, written or tested by it. Correct the place that the message marks and send the whole command again. Commands run in Windows PowerShell 5.1.'};
  // These report "nothing found" as 1. For a check that something is gone this is the good answer.
  if(result.exitCode===1&&!String(result.output??'').trim()&&!String(result.stderr??'').trim()&&/(?:^|[|;&\n]\s*|\s)(?:findstr|grep|rg|where(?:\.exe)?|git\s+grep)(?:\.exe)?\s/i.test(' '+command))return{exitCodeNote:'Exit code 1 without output: the search ran and found no match. That is an answer, not an error. Nothing has to be repeated.'};
  const shown=state.commandPages??=[],page=commandPages(command,root).filter(p=>!/^(?:write-|out-|foreach-|select-object|where-object|format-)/i.test(path.basename(p.file))).find(p=>!shown.includes(p.file));
  if(!page)return null;
  state.commandPages=[...shown.slice(-39),page.file];
  return{documentation:`If the output does not explain it: the official page of ${page.name} is ${page.file.replaceAll('\\','/')} (read_file with a question, for example about an option or the exit codes).`};
}
export const commandDocsBrief=(root=COMMAND_DOCS)=>pages(root).size?` The official documentation of the Windows commands and PowerShell cmdlets is in ${root.replaceAll('\\','/')}: commands/<command>.md, powershell/<Cmdlet-Name>.md, powershell/about_<Topic>.md, INDEX.md. Read the page with a question before you use an option, a syntax or an exit code that you are not sure of; do not guess and do not try variants. Without read_file use shared_note with the key reference/windows-terminal/commands/<command>.md.`:'';
