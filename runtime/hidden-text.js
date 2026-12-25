// Workers never see secrets: what looks like one is shown as [REDACTED]. That also hides ordinary
// code such as "token = read_token()". A worker that writes such a line back would replace the real
// code by the placeholder. Here the placeholder is turned back into the line that is in the file;
// the worker still never sees it. What cannot be matched is refused, never written.
import {redact} from '../redact.js';
const MARK='[REDACTED]',eol=line=>line.replace(/\r$/,'');
export function hiddenLines(content){
  if(typeof content!=='string'||redact(content)===content)return[];
  const shown=redact(content).split('\n'),lines=content.split('\n'),same=shown.length===lines.length;
  return lines.flatMap((line,i)=>(same?shown[i]!==line:redact(line)!==line)?[i+1]:[]);
}
// Text that a worker wrote for a file, with every hidden line of that file back in place.
export function restoreHidden(text,before,file){
  if(typeof text!=='string'||!text.includes(MARK))return{text,restored:0};
  const original=String(before??''),known=new Map();
  for(const number of hiddenLines(original)){const line=eol(original.split('\n')[number-1]),masked=redact(line);if(!known.has(masked))known.set(masked,new Set());known.get(masked).add(line);}
  let restored=0;const open=[];
  const lines=text.split('\n').map((raw,i)=>{
    const line=eol(raw);if(!line.includes(MARK))return raw;
    const found=known.get(line);if(found?.size===1){restored++;return[...found][0]+raw.slice(line.length);}
    // The indentation may have changed; the rest of the line must be the same.
    const moved=found?[]:[...known].filter(([masked])=>masked.trim()===line.trim()).flatMap(([,set])=>[...set]);
    if(moved.length===1){restored++;return /^\s*/.exec(line)[0]+moved[0].trim()+raw.slice(line.length);}
    // The placeholder as an ordinary quoted text, for example in a test of the masking, or already in the file.
    if(!found&&!moved.length&&(original.split('\n').some(l=>eol(l)===line)||/(['"`])[^'"`\n]*\[REDACTED\][^'"`\n]*\1/.test(line)&&![...known.keys()].some(masked=>masked.replace(/[^\w]+/g,'').startsWith(line.replace(/[^\w]+/g,'').slice(0,12)))))return raw;
    open.push(i+1);return raw;
  });
  if(open.length)throw Object.assign(new Error('Not written: line '+open.slice(0,8).join(', ')+' of the text for '+file+' contains [REDACTED]. That is only the placeholder that you are shown instead of a hidden value or of code that looks like one; saved, it would destroy that line. Leave such a line exactly as you were shown it (Nimbus puts the real one back), or change only the lines around it with apply_patch.'),{code:'hidden_text'});
  return{text:lines.join('\n'),restored};
}
export const hiddenNote=lines=>'Line '+lines.slice(0,30).join(', ')+(lines.length>30?' and more':'')+(lines.length===1?' contains':' contain')+' a hidden value or code that looks like one, shown as [REDACTED]. When you change this file, leave such a line exactly as it is shown: Nimbus keeps the real one.';
