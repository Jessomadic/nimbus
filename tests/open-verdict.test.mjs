// A review can end with a rejection: a checker must not decide its result in advance.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {compileRequiredCompletion,dictatedVerdict} from '../runtime/required-completion.js';
test('checkers that only an approval can pass are recognised, open ones are not',()=>{
  for(const line of ["assert.equal(r.verdict, 'approved');","assert.strictEqual(receipt.decision,\"accepted\")","assert.match(r.verdict,/^approved$/)","assert.ok(r.verdict==='pass')","assert.equal(r.approved,true)","assert.deepEqual(r.blockers, []);","assert.equal(r.findings.length,0)"])
    assert.ok(dictatedVerdict("const r=1;\n"+line+"\nassert.equal(r.version,'v4b');"),line);
  for(const line of ["assert.ok(['approved','rejected'].includes(r.verdict))","assert.match(r.verdict,/^(approved|rejected)$/)","if(r.verdict==='rejected')assert.ok(r.blockers.length>0)","if(r.verdict==='approved')assert.equal(r.blockers.length,0)","assert.equal(r.tests_failed,0)","assert.ok(Array.isArray(r.blockers))","// assert.equal(r.verdict,'approved')","assert.equal(r.version,'4.0.0')","assert.ok(['pass','fail'].includes(r.requirements[key].result))"])
    assert.equal(dictatedVerdict(line),null,line);
});
test('such an assignment is refused before anything runs; a gate on another receipt is not',t=>{
  const root=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'nimbus-verdict-')));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const owned=path.join(root,'bots/5/artifacts'),outputRoot=path.join(owned,'qa-v4b'),receipt=path.join(outputRoot,'qa-receipt.json').replaceAll('\\','/'),other=path.join(root,'bots/6/artifacts/sec/receipt.json').replaceAll('\\','/');fs.mkdirSync(owned,{recursive:true});
  const assignment=(name,body)=>{const file=path.join(root,name);fs.writeFileSync(file,body);const pin={path:file,sha256:createHash('sha256').update(body).digest('hex')};
    return()=>compileRequiredCompletion('execution',{version:2,outputRoot,inputPins:[pin],sourcePins:[pin],outputs:[receipt],steps:[{id:'c',check:{args:{runner:'node_test',path:root,files:[file]},assertions:[{path:'pass',equals:true}]}}]},owned);};
  const read=file=>"const r=JSON.parse(readFileSync('"+file+"','utf8'));\n";
  assert.throws(assignment('a.test.mjs',read(receipt)+"assert.equal(r.verdict,'approved');"),e=>e.code==='completion_setup_hold'&&/accepts an approval and a rejection alike/.test(e.message));
  assert.ok(assignment('b.test.mjs',read(receipt)+"assert.ok(['approved','rejected'].includes(r.verdict));")());
  assert.ok(assignment('c.test.mjs',read(receipt)+read(other).replace('const r','const s')+"assert.equal(s.verdict,'approved');")(),'publishing may demand the approval of another task');
});
