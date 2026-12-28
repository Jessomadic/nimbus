// Waiting for a silent command (runtime/terminals.js): one answer at the end instead of many questions.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Terminals} from '../runtime/terminals.js';
const node=code=>process.platform==='win32'?`& '${process.execPath}' -e "${code}"`:`'${process.execPath}' -e "${code}"`;
test('a silent command is waited for, output and input are answered at once',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nimbus-wait-')),terminals=new Terminals(dir);t.after(async()=>{await terminals.close();fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});});
  const silent=await terminals.execute('1',{command:node("setTimeout(()=>console.log('ready'),4000)"),yieldMs:0},{cwd:dir});assert.equal(silent.status,'running');
  const ended=await terminals.write('1',{sessionId:silent.sessionId,yieldMs:100});assert.equal(ended.status,'done');assert.match(ended.output,/ready/);
  const empty=await terminals.execute('1',{command:node("setTimeout(()=>console.log('later'),3000)"),yieldMs:0},{cwd:dir}),same=await terminals.write('1',{sessionId:empty.sessionId,chars:'',yieldMs:100});assert.equal(same.status,'done','an empty input is only a look');assert.match(same.output,/later/);
  assert.equal((await terminals.write('1',{sessionId:empty.sessionId,chars:''})).status,'done','looking at an ended command shows its result');await assert.rejects(terminals.write('1',{sessionId:empty.sessionId,chars:'x'}),/no longer running/);
  const server=await terminals.execute('1',{command:node("console.log('listening');setTimeout(()=>{},60000)"),yieldMs:0},{cwd:dir});
  const t0=Date.now(),log=await terminals.write('1',{sessionId:server.sessionId,yieldMs:0});assert.match(log.output,/listening/);assert.equal(log.status,'running');
  const again=terminals.write('1',{sessionId:server.sessionId,offset:log.nextOffset,yieldMs:0});let early=false;again.then(()=>{early=true;});await new Promise(r=>setTimeout(r,1500));assert.equal(early,false,'nothing new, so it waits');
  const stopped=await terminals.write('1',{sessionId:server.sessionId,terminate:true,yieldMs:8000});assert.notEqual(stopped.status,'running');await again;assert.equal(early,true);assert.ok(Date.now()-t0<40000);
  const input=await terminals.execute('1',{command:node("process.stdin.once('data',()=>setTimeout(()=>{},60000))"),yieldMs:0},{cwd:dir}),t1=Date.now();
  await terminals.write('1',{sessionId:input.sessionId,chars:'x\n',yieldMs:200});assert.ok(Date.now()-t1<5000,'sending input does not wait');await terminals.write('1',{sessionId:input.sessionId,terminate:true,yieldMs:5000});
});
test('who asks again without saying how far it has read waits for something new',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nimbus-wait-')),terminals=new Terminals(dir);t.after(async()=>{await terminals.close();fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});});
  const run=await terminals.execute('1',{command:node("console.log('begin');setTimeout(()=>console.log('end'),7000)"),yieldMs:0},{cwd:dir}),look=()=>terminals.write('1',{sessionId:run.sessionId,yieldMs:0});
  assert.match((await look()).output,/begin/);const last=await look();assert.equal(last.status,'done');assert.match(last.output,/begin[^]*end/,'the whole output, not only the new part');
});
