import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {sameCheckArgs} from '../runtime/check-args.js';
import {observeFreshCheck} from '../runtime/fresh-output.js';

// A timeout changes how long a check may run, not what it verifies.
test('check arguments match regardless of an added timeout, and only then',()=>{
  const args={runner:'node_test',path:'F:/x',files:['a.test.mjs']};
  assert.equal(sameCheckArgs({...args,timeoutSeconds:120},args),true);
  assert.equal(sameCheckArgs(args,{...args,timeoutSeconds:30}),true);
  assert.equal(sameCheckArgs({...args,files:['b.test.mjs']},args),false);
  assert.equal(sameCheckArgs({...args,runner:'npm_script'},args),false);
  assert.equal(sameCheckArgs(null,args),false);
});
test('a required check run with an added timeout still gets the host-observed fresh-output proof',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nimbus-check-args-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const output=path.join(dir,'report.json');fs.writeFileSync(output,'{"ok":true}');
  const args={runner:'node_test',path:dir,files:[path.join(dir,'a.test.mjs')]};
  const contract={version:2,outputRoot:dir,outputs:[output],checks:[{args,assertions:[]}],inputPins:[],sourcePins:[]};
  const db=new DatabaseSync(':memory:');
  db.exec('CREATE TABLE required_completion_bindings(run INTEGER,binding TEXT);CREATE TABLE runs(id INTEGER PRIMARY KEY,parent_run INTEGER)');
  db.prepare('INSERT INTO runs VALUES(9,8)').run();
  db.prepare('INSERT INTO required_completion_bindings VALUES(9,?)').run(JSON.stringify({runId:9,parentRun:8,contract}));
  const result=await observeFreshCheck({db,runId:9,callId:'9:c',name:'run_checks',args:{...args,timeoutSeconds:120},execute:async()=>({pass:true,exitCode:0,command:{executable:'node'}})});
  assert.ok(result.freshOutputObservation,'the timeout must not hide the required check');
  assert.equal(result.freshOutputObservation.runId,9);
});
