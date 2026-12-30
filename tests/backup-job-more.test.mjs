// The nightly job, second half, with the real restic program. Temporary folders only, no network drive.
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
  put('N/server.js','code');put('N/data/backups/old.nbak','old');put('N/data/note.txt','note');put('L/tool.py','lumos');const configFile=put('N/nimbus.config.json',JSON.stringify({tool:p('L','tool.py')}));db=new DatabaseSync(p('N/data/nimbus.db'));db.exec("PRAGMA journal_mode=WAL;PRAGMA wal_autocheckpoint=0;CREATE TABLE settings(key TEXT,value TEXT);CREATE TABLE t(v);INSERT INTO t VALUES('kept')");fs.symlinkSync(p('L'),p('N','link'),'junction');
  const key=randomBytes(32),seen=[],store=openRestic({exe,repo:p('net','repo'),key,cacheDir:p('cache'),onProgress:x=>seen.push(x.phase)});fs.mkdirSync(p('net'));
  const o={store,setup:{home:p('home'),nimbus:p('N'),lumos:p('L')},configFile,dbFile:p('N','data','nimbus.db'),folders:[{name:'nimbus',path:p('N'),required:true},{name:'lumos',path:p('L'),required:true}],leftOut:[p('N','data','backups'),p('N','data','backup-stage')],stage:p('N','data','backup-stage'),lockFile:p('N','data','backup.lock'),windows:async()=>({tasks:[],services:[],firewall:[],userPath:'',machinePath:''}),onProgress:x=>seen.push(x.phase)};
  return {root,p,put,db,store,seen,o,run:(x={})=>J.runBackup({...o,...x})};}

test('D5 old runs are removed with all their parts; removing one by hand leaves the others whole',{timeout:120000},async t=>{
  const s=setup(t);for(let i=1;i<4;i++)await s.run({type:'nightly',now:at(i,4)});let l=await J.listRuns(s.store);assert.equal(l.length,3);const r=await s.run({type:'nightly',now:at(4,4),rules:{daily:1,weekly:1,monthly:1}});assert.equal(r.cleanupProblem,null);assert.equal(r.removed,3);l=await J.listRuns(s.store);assert.deepEqual(l.map(x=>x.run),[r.run]);assert.equal((await s.store.list()).length,5);
  const safe=await s.run({type:'before-restore',now:at(4,20),rules:{daily:1,weekly:1,monthly:1}});assert.equal(safe.removed,0,'nothing goes before a restore: it could be the chosen backup');assert.equal((await J.listRuns(s.store)).length,2);await J.removeRuns(s.store,[safe.run]);
  const b=await s.run({now:at(5,4)});assert.equal(await J.removeRuns(s.store,[r.run]),5);l=await J.listRuns(s.store);assert.deepEqual(l.map(x=>x.run),[b.run]);assert.equal((await s.store.check({part:'all'})).ok,true);
});
test('D6 damage in the store is repaired by itself; a second run at the same time is refused; a lock left by a crash is not in the way',{timeout:120000},async t=>{
  const s=setup(t);s.put('L/big',randomBytes(30*2**20));s.put('L/note.txt','first');await s.run();s.put('L/note.txt','second, and longer');const packs=fs.readdirSync(s.p('net/repo/data'),{recursive:true,withFileTypes:true}).filter(e=>e.isFile()).map(e=>path.join(e.parentPath,e.name)).sort((a,b)=>fs.statSync(b).size-fs.statSync(a).size);fs.chmodSync(packs[0],0o600);fs.rmSync(packs[0]);
  const r=await s.run();assert.equal(r.ok,true,JSON.stringify(r.problems));assert.match(r.notes.join(),/repair/i);assert.match(r.notes.join(),/older backups lost files/);assert.deepEqual((await J.listRuns(s.store)).map(x=>x.state),['good','incomplete'],'a file that has changed since is lost in the older one');assert.equal((await s.store.check({part:'all'})).ok,true);
  fs.writeFileSync(s.o.lockFile,JSON.stringify({pid:process.pid}));await assert.rejects(s.run(),/running/);assert.ok(fs.existsSync(s.o.lockFile));fs.writeFileSync(s.o.lockFile,JSON.stringify({pid:99999999}));assert.equal((await s.run()).ok,true);
  // Started again since: the same number now belongs to another program. A sign-in that stays locked is a real gap.
  fs.writeFileSync(s.o.lockFile,JSON.stringify({pid:process.pid,boot:Date.now()-9e8}));s.put('L/a.token',Buffer.concat([Buffer.from('01000000d08c9ddf','hex'),randomBytes(80)]));const l=await s.run({unprotect:async x=>x.map(()=>null)});assert.equal(l.ok,false);assert.match(l.problems.join(),/could not unlock.*a\.token/);
});
test('D7 an error leaves no lock and no copies behind, and the run is shown as unfinished',{timeout:120000},async t=>{
  const s=setup(t),broken={...s.store,check:async()=>({ok:false,problems:['pack x: broken'],brokenPacks:[]})};await assert.rejects(s.run({store:broken}),/did not pass its check.*broken/);assert.equal(fs.existsSync(s.o.lockFile),false);assert.equal(fs.existsSync(s.o.stage),false);assert.equal((await J.listRuns(s.store))[0].state,'unfinished');
  await assert.rejects(s.run({store:openRestic({exe,repo:s.p('gone','x','repo'),key:randomBytes(32),cacheDir:s.p('c2')})}),/cannot be reached/);
});
