// The nightly job with the real restic program. Temporary folders only, no network drive.
import nodeTest from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath,pathToFileURL} from 'node:url';
const ROOT=fileURLToPath(new URL('..',import.meta.url));
const dir=path.join(ROOT,'runtime'),load=n=>import(pathToFileURL(path.join(dir,n)).href),J=await load('backup-job.mjs'),{openRestic,resticPath}=await load('restic.mjs');
const exe=process.env.RESTIC_EXE||path.join(ROOT,'data','tools','restic','restic.exe'),at=(d,h,m=0)=>new Date(2026,11,d,h,m).getTime();
// These run the real program, which is not part of the repository.
const test=process.platform==='win32'&&fs.existsSync(exe)?nodeTest:nodeTest.skip;
function setup(t){const root=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'nimbus-job-')));let db;t.after(()=>{try{db.close();}catch{}fs.rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:200});});
  const p=(...x)=>path.join(root,...x),put=(n,d='x')=>{const f=p(n);fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,d);return f;};
  put('N/server.js','code');put('N/data/backups/old.nbak','old');put('N/data/note.txt','note');put('L/tool.py','lumos');const configFile=put('N/nimbus.config.json',JSON.stringify({tool:p('L','tool.py')}));db=new DatabaseSync(p('N/data/nimbus.db'));db.exec("PRAGMA journal_mode=WAL;PRAGMA wal_autocheckpoint=0;CREATE TABLE settings(key TEXT,value TEXT);CREATE TABLE t(v);INSERT INTO t VALUES('kept')");fs.symlinkSync(p('L'),p('N','link'),'junction');fs.symlinkSync(p('L'),p('way'),'junction');fs.symlinkSync(p('way'),p('N','through'),'junction');
  const key=randomBytes(32),seen=[],store=openRestic({exe,repo:p('net','repo'),key,cacheDir:p('cache'),onProgress:x=>seen.push(x.phase)});fs.mkdirSync(p('net'));
  const o={store,setup:{home:p('home'),nimbus:p('N'),lumos:p('L')},configFile,dbFile:p('N','data','nimbus.db'),folders:[{name:'nimbus',path:p('N'),required:true},{name:'lumos',path:p('L'),required:true}],leftOut:[p('N','data','backups'),p('N','data','backup-stage')],stage:p('N','data','backup-stage'),lockFile:p('N','data','backup.lock'),windows:async()=>({tasks:[],services:[],firewall:[],userPath:'',machinePath:''}),onProgress:x=>seen.push(x.phase)};
  return {root,p,put,db,store,seen,o,run:(x={})=>J.runBackup({...o,...x})};}

test('D1 due once per night after 3:15, caught up when the computer was off, tried again an hour after a failure',()=>{
  const due=o=>J.backupDue({startedAt:at(1,0),...o});
  assert.equal(due({now:at(10,3,14),lastSuccessAt:at(9,3,40)}),false);assert.equal(due({now:at(10,3,15),lastSuccessAt:at(9,3,40)}),true);assert.equal(due({now:at(10,23),lastSuccessAt:at(10,3,40)}),false);assert.equal(due({now:at(10,9),lastSuccessAt:at(9,3,40)}),true,'missed at night');assert.equal(due({now:at(10,1),lastSuccessAt:at(8,3,40)}),true);
  assert.equal(due({now:at(10,9),startedAt:at(10,8,55),lastSuccessAt:0}),false,'not in the first ten minutes');assert.equal(due({now:at(10,4),lastSuccessAt:0,lastAttemptAt:at(10,3,15)}),false);assert.equal(due({now:at(10,4,16),lastSuccessAt:0,lastAttemptAt:at(10,3,15)}),true);
});
test('D2 14 days, 8 weeks and 12 months stay; the newest good one always stays; unfinished ones go after two days',()=>{
  const runs=[];for(let i=0;i<500;i++)runs.push({run:'r'+i,at:new Date(2026,11,20-i,3,20).getTime(),state:'good',type:'nightly'});const gone=new Set(J.runsToRemove(runs)),left=runs.filter(r=>!gone.has(r.run));
  for(let i=0;i<14;i++)assert.ok(!gone.has('r'+i),'day '+i);assert.ok(gone.has('r15')||gone.has('r16'));assert.ok(left.length>=26&&left.length<=34,String(left.length));const months=new Set(left.map(r=>new Date(r.at).toISOString().slice(0,7)));assert.equal(months.size,12);
  const same=[{run:'a',at:at(10,3),state:'good'},{run:'b',at:at(10,9),state:'good'},{run:'c',at:at(10,8),state:'incomplete'},{run:'d',at:at(5,8),state:'unfinished'},{run:'e',at:at(4,8),state:'incomplete'},{run:'f',at:at(10,1),state:'good',type:'before-restore'},{run:'g',at:at(10,2),state:'good',type:'manual'}];assert.deepEqual(J.runsToRemove(same).sort(),['a','d','e']);
  assert.deepEqual(J.runsToRemove([{run:'x',at:1,state:'incomplete'},{run:'y',at:2,state:'unfinished'}]),[],'nothing goes while there is no good one');
});
test('D3 a run saves everything, checks it, tries a restore and appears in the list',{timeout:120000},async t=>{
  const s=setup(t);s.put('single.txt','one file');s.o.folders.push({name:'single',path:s.p('single.txt')});const r=await s.run({type:'nightly',credentials:async()=>[{target:'git:https://github.com',user:'u',value:'c2VjcmV0'}]});assert.deepEqual(r.problems,[]);assert.equal(r.ok,true);assert.equal(r.checked,'all','the first one is read back completely');assert.ok(r.files>=5&&r.bytes>0&&r.newBytes>0,JSON.stringify(r));assert.equal(r.databases,1);assert.equal(r.signIns,1);for(const x of ['look','databases','trial'])assert.ok(s.seen.includes(x),x);
  const l=await J.listRuns(s.store);assert.equal(l.length,1);assert.deepEqual([l[0].run,l[0].state,l[0].type,l[0].files],[r.run,'good','nightly',r.files]);assert.deepEqual(Object.keys(l[0].ids).sort(),['databases','files','info','result','sign-ins']);
  const info=JSON.parse(await s.store.readData({id:l[0].ids.info,name:'info.json'}));assert.equal(info.version,1);assert.deepEqual(info.paths,[s.p('N'),s.p('L'),s.p('single.txt')]);assert.deepEqual(info.singleFiles,[s.p('single.txt')]);assert.deepEqual(info.optional,[]);assert.ok(info.links.some(l=>l.path===s.p('way')&&l.target===s.p('L')),'a link on the way to a target is kept too');assert.deepEqual(info.links.map(l=>[l.path,l.target]).sort(),[[s.p('N','link'),s.p('L')],[s.p('N','through'),s.p('way')],[s.p('way'),s.p('L')]].sort());assert.equal(info.databases[0].from,s.o.dbFile);assert.deepEqual(info.setup,s.o.setup);assert.match((await s.store.readData({id:l[0].ids['sign-ins'],name:'sign-ins.json'})).toString(),/c2VjcmV0/);
  await s.store.restore({id:l[0].ids.files,from:resticPath(s.p('N')),target:s.p('out')});assert.equal(fs.readFileSync(s.p('out/data/note.txt'),'utf8'),'note');assert.equal(fs.existsSync(s.p('out/data/backups')),false);assert.equal(fs.existsSync(s.p('out/data/backup-stage')),false);
  await s.store.restore({id:l[0].ids.databases,from:resticPath(path.dirname(info.databases[0].to)),target:s.p('dbs')});const d=new DatabaseSync(s.p('dbs/nimbus.db'),{readOnly:true});assert.equal(d.prepare('SELECT v FROM t').get().v,'kept');d.close();
  assert.equal(fs.existsSync(s.o.stage),false);assert.equal(fs.existsSync(s.o.lockFile),false);assert.ok(fs.existsSync(s.p('N/data/backups/old.nbak')));
  assert.ok(Math.abs(l[0].at-Date.now())<120000);const two=await s.run({type:'nightly',now:Date.now()+864e5});assert.equal(two.ok,true);assert.match(two.checked,/^\d+\/14$/);assert.equal((await J.listRuns(s.store)).length,2);
});
test('D4 a run that misses something says so by name, is not good, and removes nothing',{timeout:120000},async t=>{
  const s=setup(t),old=at(1,4);assert.equal((await s.run({now:old})).ok,true);const f=s.put('L/closed.txt','no');s.put('other/x.exe');fs.writeFileSync(s.o.configFile,JSON.stringify({a:s.p('other','x.exe')}));const held=s.put('L/writer.lock','no'),odd='\\\\?\\'+s.p('L','odd ');fs.mkdirSync(odd);fs.writeFileSync(odd+'\\in.txt','x');for(const x of [f,held])execFileSync('icacls',[x,'/deny','*S-1-1-0:(RD)'],{stdio:'ignore',windowsHide:true});
  try{const fine=await s.run({optional:[f,s.p('other')]});assert.deepEqual(fine.problems,[]);assert.match(fine.notes.join('\n'),/x\.exe/);assert.match(fine.notes.join('\n'),/Lock files.*writer\.lock/);assert.match(fine.notes.join('\n'),/cannot open.*odd /);const r=await s.run();assert.equal(r.ok,false);assert.match(r.problems.join('\n'),/closed\.txt/);assert.match(r.problems.join('\n'),/x\.exe/);assert.equal(r.removed,0);const l=await J.listRuns(s.store);assert.equal(l[0].state,'incomplete');assert.equal(l.length,3);}finally{fs.rmSync(odd,{recursive:true,force:true});for(const x of [f,held])execFileSync('icacls',[x,'/remove:d','*S-1-1-0'],{stdio:'ignore',windowsHide:true});}
  assert.equal((await s.run({folders:[...s.o.folders,{name:'other',path:s.p('other')}]})).ok,true);
});
