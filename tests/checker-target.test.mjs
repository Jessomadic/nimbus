// An assignment whose checker reads another run's artifact can never be finished honestly.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {compileRequiredCompletion} from '../runtime/required-completion.js';
const root=fs.mkdtempSync(path.join(os.tmpdir(),'nimbus-checker-target-'));
test.after(()=>fs.rmSync(root,{recursive:true,force:true}));
const pin=p=>({path:p,sha256:createHash('sha256').update(fs.readFileSync(p)).digest('hex')});
const owned=path.join(root,'data','bots','4','artifacts'),outputRoot=path.join(owned,'finite'),output=path.join(outputRoot,'result.json');
const checker=path.join(root,'check.test.mjs'),input=path.join(root,'input.txt');
fs.mkdirSync(outputRoot,{recursive:true});fs.writeFileSync(input,'pinned input');
fs.writeFileSync(checker,"import test from 'node:test';test('fixture',()=>{});\n");
const valid=()=>({version:2,outputRoot,inputPins:[pin(input)],sourcePins:[pin(checker)],outputs:[output],steps:[{id:'check-1',check:{args:{runner:'node_test',path:root,files:[checker]},assertions:[{path:'pass',equals:true}]}}]});

test('a checker fixed on another run\'s artifact is refused before a child is created',()=>{
 const other=path.join(owned,'finite-old','receipt.json'),descriptor=source=>{fs.writeFileSync(checker,source);return valid();};
 const literal=p=>"import fs from 'node:fs';const RECEIPT="+JSON.stringify(p)+";fs.readFileSync(RECEIPT);\n";
 const original=fs.readFileSync(checker,'utf8');
 try{
  for(const p of [other,other.replaceAll('\\','/')])assert.throws(()=>compileRequiredCompletion('execution',descriptor(literal(p)),owned),e=>e.code==='completion_setup_hold'&&e.knownNonexecution&&/checker cannot see this assignment's result/.test(e.message)&&/Next step/.test(e.message));
  for(const source of [literal(output),literal(output.replaceAll('\\','/')),literal(other)+'// '+output+'\nprocess.env.RESULT;\n',"import path from 'node:path';path.join('x','finite','result.json');\n",original])assert.equal(compileRequiredCompletion('execution',descriptor(source),owned).version,2);
  // Checking a pinned candidate while writing a separate report is a normal review.
  fs.mkdirSync(path.dirname(other),{recursive:true});fs.writeFileSync(other,'{}');
  const review=descriptor(literal(other));review.inputPins.push(pin(other));
  assert.equal(compileRequiredCompletion('execution',review,owned).version,2);
 }finally{fs.writeFileSync(checker,original);}
});
