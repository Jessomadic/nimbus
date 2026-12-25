// Nimbus fills in the fields of an assignment that follow from the others, and nothing else.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {compileRequiredCompletion,completedDescriptor} from '../runtime/required-completion.js';
const setup=t=>{const root=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'nimbus-descriptor-')));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const owned=path.join(root,'bots/5/artifacts'),outputRoot=path.join(owned,'qa'),output=path.join(outputRoot,'receipt.json'),file=path.join(root,'check.test.mjs'),body="readFileSync('"+output.replaceAll('\\','/')+"')";fs.mkdirSync(owned,{recursive:true});fs.writeFileSync(file,body);
  const pin={path:file,sha256:createHash('sha256').update(body).digest('hex')};return{owned,outputRoot,output,file,pin,full:{version:2,outputRoot,inputPins:[pin],sourcePins:[pin],outputs:[output],steps:[{id:'check-1',check:{args:{runner:'node_test',path:root,files:[file]},assertions:[{path:'pass',equals:true}]}}]}};};
const compile=(d,owned)=>compileRequiredCompletion('execution',completedDescriptor(d),owned);
test('each field that follows from the others may be missing, also all of them at once',t=>{
  const {owned,output,pin,full}=setup(t),expected=compile(full,owned);
  for(const key of ['version','outputRoot','inputPins','steps'])assert.deepEqual(compile({...full,[key]:undefined},owned),expected,key);
  assert.deepEqual(compile({...full,sourcePins:undefined},owned),expected,'the pinned check file');assert.deepEqual(compile({...full,inputPins:[]},owned),expected);
  assert.deepEqual(compile({outputs:[output],sourcePins:[pin]},owned),expected);
  const step=structuredClone(full.steps[0]);delete step.id;delete step.check.args.path;delete step.check.args.runner;delete step.check.assertions;assert.deepEqual(compile({...full,steps:[step]},owned),expected);
});
test('nothing given is changed, and nothing is guessed',t=>{
  const {owned,output,file,pin,full}=setup(t),before=JSON.stringify(full);assert.deepEqual(completedDescriptor(full),full);assert.equal(JSON.stringify(full),before);
  for(const bad of [undefined,'x',{},{...full,outputs:undefined},{...full,sourcePins:undefined,inputPins:undefined},{...full,sourcePins:[{path:file}],inputPins:undefined},{...full,outputRoot:undefined,outputs:[output,path.join(owned,'other/x.json')]},{...full,outputRoot:undefined,outputs:[path.join(path.dirname(owned),'x.json')]},{...full,outputRoot:owned},{...full,sourcePins:[pin,{...pin,path:file+'2'}]}])
    assert.throws(()=>compile(bad,owned),e=>e.code==='completion_setup_hold',JSON.stringify(bad)?.slice(0,120));
  assert.throws(()=>compile({...full,sourcePins:[{...pin,sha256:'0'.repeat(64)}]},owned),/mismatch/);
});
