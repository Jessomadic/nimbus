// Evidence in a report must exist.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {citationProblems,citedFolders} from '../runtime/citations.js';
const setup=t=>{const root=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'nimbus-cite-')));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const build=path.join(root,'work/build');fs.mkdirSync(path.join(build,'dev'),{recursive:true});
  fs.writeFileSync(path.join(build,'background.js'),'line\n'.repeat(320));fs.writeFileSync(path.join(build,'content.js'),'line\r\n'.repeat(688));fs.writeFileSync(path.join(build,'dev/automation.test.mjs'),'line\n'.repeat(590)+'last');return{root,build:build.replaceAll('\\','/')};};
test('files that do not exist and lines behind the end are named; real places are not',t=>{
  const {build}=setup(t),report=JSON.stringify({a:'challenge.js is detection-only (challenge.js:17-34); background.js:1080-1101 stops the scan',b:'content.js:437-463, dev/automation.test.mjs:591 and automation.test.mjs line 401, background.js:320; '+build+'/content.js:688 content.js lines 21-26',c:'Ran at 10:30, version 4.0.0:12, https://www.affirm.com:443, ratio 3:4, node.js 26'});
  const problems=citationProblems(report,[build]);assert.equal(problems.length,2,problems.join('|'));assert.match(problems[0],/^challenge\.js:17-34: there is no challenge\.js/);assert.match(problems[1],/^background\.js:1080-1101: background\.js has only 320 lines/);
  const spaced=path.join(path.dirname(build),'My Build');fs.mkdirSync(spaced);fs.writeFileSync(path.join(spaced,'a.js'),'x\n');assert.deepEqual(citationProblems(spaced+path.sep+'a.js:1',[spaced]),[]);assert.equal(citationProblems(spaced+path.sep+'a.js:2',[spaced]).length,1);
  assert.equal(citationProblems('server.js:5',[build]).length,1);assert.deepEqual(citationProblems('background.js:5, a.js:1',[build],[path.join(spaced,'a.js')]),[],'a file that was really opened elsewhere');
  assert.equal(citationProblems('dev/automation.test.mjs:592 and content.js:0',[build]).length,2);assert.equal(citationProblems(build+'/missing.py:3',[build]).length,1);
  assert.equal(citationProblems(build.replaceAll('/','\\\\')+'\\\\dev\\\\automation.test.mjs:99999',[build]).length,1,'a Windows path inside JSON');assert.deepEqual(citationProblems('challenge.js:17',[]),[],'nothing to compare with');
});
test('the folders come from the assignment, without the own result folder and without whole drives',t=>{
  const {root,build}=setup(t),own=path.join(root,'work/receipts').replaceAll('\\','/');fs.mkdirSync(own);
  assert.deepEqual(citedFolders('Build folder (read-only): '+build+'\nYour output folder: '+own+'\nChecks run in C:/ .',own).map(f=>f.replaceAll('\\','/')),[build]);
});
