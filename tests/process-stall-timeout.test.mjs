import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {capture} from '../runtime/process.js';
import {Maintenance} from '../runtime/maintenance.js';

// A long command that keeps producing output is making progress. Only silence
// (no output for the idle window) stops it; there is no overall time limit.
test('a command that keeps producing output runs past the idle window without an overall limit',async()=>{
 const code="let n=0;const t=setInterval(()=>{process.stdout.write('tick '+(n++)+'\\n');if(n===15)clearInterval(t);},100);";
 const started=Date.now();
 const out=await capture(process.execPath,['-e',code],{timeout:null,idleTimeout:600});
 assert.ok(Date.now()-started>1000,'the command outlived the idle window several times over');
 assert.match(out,/tick 14/);
});

test('a command that stops producing output is stopped as stalled',async()=>{
 const code="process.stdout.write('started\\n');setInterval(()=>{},1000);";
 const started=Date.now();
 let error;try{await capture(process.execPath,['-e',code],{timeout:null,idleTimeout:400});}catch(value){error=value;}
 assert.ok(error,'a silent command must not run forever');
 assert.ok(Date.now()-started<10000);
 assert.equal(error.evidence.stalled,true);assert.equal(error.evidence.timedOut,true);assert.equal(error.uncertain,true);
 assert.match(error.message,/^Process stalled \(no output for 0\.4s\)/);
});

test('an overall timeout still applies when a caller sets one',async()=>{
 const code="setInterval(()=>process.stdout.write('.'),50);";
 let error;try{await capture(process.execPath,['-e',code],{timeout:500,idleTimeout:5000});}catch(value){error=value;}
 assert.ok(error);assert.equal(error.evidence.timedOut,true);assert.notEqual(error.evidence.stalled,true);
 assert.match(error.message,/^Process timed out/);
});

const fixture=(t,body)=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'nimbus-stall-maintenance-'));
 t.after(()=>{assert.equal(path.dirname(root),os.tmpdir());fs.rmSync(root,{recursive:true,force:true});});
 fs.mkdirSync(path.join(root,'tests'));fs.writeFileSync(path.join(root,'package.json'),'{"type":"module"}');
 fs.writeFileSync(path.join(root,'tests','suite.test.mjs'),body);
 return root;
};

test('validation keeps going while the test run makes progress, past the idle window',async t=>{
 const root=fixture(t,"import test from 'node:test';for(let i=0;i<12;i++)test('step '+i,()=>new Promise(r=>setTimeout(r,150)));");
 const manager=new Maintenance({root,dataDir:path.join(root,'data'),validationIdleMs:700}),snapshot=manager.snapshot();
 const started=Date.now();
 const receipt=await manager.validate(snapshot.id);
 assert.ok(Date.now()-started>700,'the suite ran longer than the idle window');
 assert.equal(receipt.state,'validated');
});

test('validation of a test run that goes silent fails as stalled instead of hanging',{timeout:30000},async t=>{
 const root=fixture(t,"import test from 'node:test';test('hangs',()=>new Promise(()=>{setInterval(()=>{},1000);}));");
 const manager=new Maintenance({root,dataDir:path.join(root,'data'),validationIdleMs:1500}),snapshot=manager.snapshot();
 await assert.rejects(manager.validate(snapshot.id),/Process stalled \(no output for 1\.5s\)/);
 assert.equal(manager.load(snapshot.id).state,'validation_failed');
});
