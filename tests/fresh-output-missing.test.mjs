import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {observeFreshCheck} from '../runtime/fresh-output.js';

test('a check started before its output exists says what to write, and does not run',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'nimbus-fresh-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const output=path.join(root,'receipt.json'),args={runner:'node_test',path:root,files:[path.join(root,'a.test.mjs')]};
  const contract={version:2,outputRoot:root,inputPins:[],sourcePins:[],outputs:[output],checks:[{args,assertions:[]}]};
  const db={prepare:sql=>({get:()=>/required_completion_bindings/.test(sql)?{binding:JSON.stringify({runId:5,parentRun:4,contract})}:{id:5,parent_run:4}})};
  let ran=0;const execute=async()=>{ran++;return {pass:true,exitCode:0,command:{executable:'node'}};};
  const check=()=>observeFreshCheck({db,runId:5,callId:'c',name:'run_checks',args,execute});
  await assert.rejects(check(),error=>/must exist first/.test(error.message)&&error.message.includes(output));assert.equal(ran,0);
  fs.writeFileSync(output,'{}');
  assert.equal((await check()).freshOutputObservation.files.length,1);assert.equal(ran,1);
});
