// "a && b" and "a & b" are normal in cmd and Bash. Windows PowerShell 5.1 refuses the whole command
// for them, so nothing runs: 44 of 8,140 commands in 30 days, one more round of the model each time.
// Both are always a syntax error there, so giving them their usual meaning changes no command that works.
//   a & b    -> a; b
//   a && b   -> a; if ($?) { b }     b runs only after success, and a failure of a stays the result
//   cd /d X  -> cd X                 (the switch of cmd that belongs to the same habit)
// Quotes, comments, here-strings, brackets, "2>&1" and the call operator (& "C:/x.exe") are left alone.
const STARTS=/(?:^|[;|&({=,\n])\s*$|\b(?:return|throw)\s+$/i;
export function windowsCommand(command){
  const text=String(command??'');
  if(!text.includes('&')||/@['"][ \t]*\r?\n/.test(text))return text;
  const statements=[[]];let quote='',depth=0,start=0,changed=false;
  const cut=(end,next)=>{statements.at(-1).push(text.slice(start,end));start=next;};
  for(let i=0;i<text.length;i++){
    const c=text[i];
    if(quote){if(quote==='"'&&c==='`')i++;else if(c===quote){if(text[i+1]===quote)i++;else quote='';}continue;}
    if(c==='`'){i++;continue;}
    if(c==='"'||c==="'"){quote=c;continue;}
    if(c==='#'&&(i===0||/[\s;(){}]/.test(text[i-1]))){const end=text.indexOf('\n',i);if(end<0)break;i=end-1;continue;}
    if('({['.includes(c)){depth++;continue;}
    if(')}]'.includes(c)){depth--;continue;}
    if(c==='|'&&text[i+1]==='|')return text;
    if(depth!==0){if(c==='&'&&text[i+1]==='&')return text;continue;}
    if(c==='&'&&text[i+1]==='&'){if(STARTS.test(text.slice(0,i)))return text;cut(i,i+2);changed=true;i++;continue;}
    if(c==='&'){
      if(!/\s/.test(text[i-1]??'')||!/\s/.test(text[i+1]??'')||STARTS.test(text.slice(0,i))||!text.slice(i+1).trim())continue;
      cut(i,i+1);statements.push([]);changed=true;continue;
    }
    // A line that ends with && goes on in the next one.
    if(c===';'||c==='\n'&&text.slice(start,i).trim()){cut(i,i+1);statements.push([]);}
  }
  if(!changed||quote||depth!==0)return text;
  cut(text.length,text.length);
  if(statements.some(parts=>parts.length>1&&parts.some(part=>!part.trim())))return text;
  const plain=part=>part.replace(/^(\s*cd)\s+\/d(?=\s)/i,'$1');
  return statements.map(([first,...rest])=>plain(first)+rest.map(part=>'; if($?){'+plain(part)).join('')+rest.map(()=>'\n}else{$nimbusStop=$true}').join('')).join('\n');
}
// PowerShell read the command itself and refused it: nothing of it ran. (An error in a script that the
// command started names that file instead of "line:1".)
export const neverRan=result=>/^\s*At line:\d+ char:\d+/.test(String(result?.output??result?.stderr??''))&&/\bParserError\b/.test(String(result?.output??'')+String(result?.stderr??''));
