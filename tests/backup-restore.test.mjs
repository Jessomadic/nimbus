// Restoring on this PC, with the real restic program. Temporary folders only.
import nodeTest from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath,pathToFileURL} from 'node:url';
const ROOT=fileURLToPath(new URL('..',import.meta.url));
const dir=path.join(ROOT,'runtime'),load=n=>import(pathToFileURL(path.join(dir,n)).href),R=await load('backup-restore.mjs'),J=await load('backup-job.mjs'),{openRestic}=await load('restic.mjs');
const exe=process.env.RESTIC_EXE||path.join(ROOT,'data','tools','restic','restic.exe');
// These run the real program, which is not part of the repository.
const test=process.platform==='win32'&&fs.existsSync(exe)?nodeTest:nodeTest.skip;
async function setup(t){const root=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'nimbus-back-')));let db;t.after(()=>{try{db.close();}catch{}fs.rmSync('\\\\?\\'+root,{recursive:true,force:true,maxRetries:5,retryDelay:200});});
  const p=(...x)=>path.join(root,...x),put=(n,d='x')=>{const f=p(n);fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,d);return f;},read=n=>fs.readFileSync(p(n),'utf8');
  put('N/server.js','one');put('N/[a] b/x.txt','x1');put('N/data/backups/old.nbak','old');put('L/tool.py','lumos');put('N/data/supervisor.lock','lock1');const odd='\\\\?\\'+p('N','odd ');fs.mkdirSync(odd);fs.writeFileSync(odd+'\\in.txt','odd');const configFile=put('N/nimbus.config.json','{}'),dbFile=p('N','data','nimbus.db');fs.symlinkSync(p('L'),p('N','link'),'junction');
  const openDb=()=>{db=new DatabaseSync(dbFile);db.exec('PRAGMA journal_mode=WAL;PRAGMA wal_autocheckpoint=0');},sql=q=>db.exec(q),value=()=>{const d=new DatabaseSync(dbFile,{readOnly:true});try{return d.prepare('SELECT v FROM t').get().v;}finally{d.close();}};openDb();sql("CREATE TABLE settings(key TEXT,value TEXT);CREATE TABLE t(v);INSERT INTO t VALUES('one')");
  fs.mkdirSync(p('net'));const store=openRestic({exe,repo:p('net','repo'),key:randomBytes(32),cacheDir:p('cache')});let n=0;
  const backup=type=>J.runBackup({store,type,setup:{},configFile,dbFile,folders:[{name:'nimbus',path:p('N'),required:true},{name:'lumos',path:p('L')}],leftOut:[p('N','data','backups'),p('N','data','backup-stage')],stage:p('N','data','backup-stage'),lockFile:p('N','data','backup.lock'),windows:async()=>({tasks:[],services:[],firewall:[],userPath:'',machinePath:''}),now:Date.now()+1000*n++});
  const log=[],o={store,root:p('N'),work:p('N','data','backup-stage'),safety:async()=>{const r=await backup('before-restore');assert.equal(r.ok,true,JSON.stringify(r.problems));log.push('safety');return r.run;},stop:async()=>{log.push('stop');try{db.close();}catch{}},start:async()=>{log.push('start');}};
  const first=await backup('manual');assert.equal(first.ok,true,JSON.stringify(first.problems));
  // Afterwards the program changes: a file differs, one is new, one is gone, the database holds something else.
  put('N/server.js','two!');put('N/new.txt','new');fs.rmSync(p('N','[a] b','x.txt'));fs.rmdirSync(p('N','link'));sql("UPDATE t SET v='two'");put('L/tool.py','lumos changed');put('N/data/supervisor.lock','lock2');
  // Links made later lead outside: only the links may go, never what they lead to.
  fs.symlinkSync(p('L'),p('N','later'),'junction');fs.mkdirSync(p('N','made','deep'),{recursive:true});fs.symlinkSync(p('L'),p('N','made','deep','later'),'junction');
  return {p,put,read,store,o,log,value,first,backup};}

test('E1 a restore brings back exactly the chosen state, after a safety backup, and leaves other folders alone',{timeout:120000},async t=>{
  const s=await setup(t),seen=[],r=await R.restoreHere({...s.o,run:s.first.run,onProgress:x=>seen.push(x.phase)});assert.equal(r.ok,true);assert.deepEqual(s.log,['safety','stop','start']);assert.notEqual(r.safety,s.first.run);
  assert.equal(s.read('N/server.js'),'one');assert.equal(s.read('N/[a] b/x.txt'),'x1');assert.equal(fs.existsSync(s.p('N/new.txt')),false,'a file made later is gone');assert.equal(fs.existsSync(s.p('N/later')),false);assert.equal(fs.existsSync(s.p('N/made')),false);assert.equal(fs.readFileSync('\\\\?\\'+s.p('N','odd ')+'\\in.txt','utf8'),'odd','a folder that Windows cannot open is left alone');assert.equal(s.value(),'one');assert.equal(s.read('N/link/tool.py'),'lumos changed');assert.equal(s.read('L/tool.py'),'lumos changed');
  assert.equal(s.read('N/data/backups/old.nbak'),'old');assert.equal(s.read('N/data/supervisor.lock'),'lock2','files of the running program stay');assert.equal(fs.existsSync(s.o.work),false);assert.deepEqual(fs.readdirSync(s.p('N/data')).sort(),['backups','nimbus.db','supervisor.lock']);
  assert.deepEqual((await J.listRuns(s.store)).map(x=>[x.run,x.type]),[[r.safety,'before-restore'],[s.first.run,'manual']]);
});
test('E2 when the restored program does not start, the state from before comes back and runs',{timeout:120000},async t=>{
  const s=await setup(t);let n=0;const r=await R.restoreHere({...s.o,run:s.first.run,start:async()=>{s.log.push('start');if(++n===1)throw new Error('does not answer');}});
  assert.equal(r.ok,false);assert.equal(r.putBack,true);assert.match(r.error,/does not answer/);assert.deepEqual(s.log,['safety','stop','start','stop','start']);assert.equal(s.read('N/server.js'),'two!');assert.equal(s.read('N/new.txt'),'new');assert.equal(fs.existsSync(s.p('N/[a] b/x.txt')),false);assert.equal(s.value(),'two');
});
test('E3 nothing is stopped or changed when the backup is unknown, not good, damaged, or no safety backup can be made',{timeout:120000},async t=>{
  const s=await setup(t),go=x=>R.restoreHere({...s.o,run:s.first.run,...x});await assert.rejects(go({run:'20200101-000000'}),/does not exist/);await assert.rejects(go({root:s.p('other')}),/does not hold/);await assert.rejects(go({store:{...s.store,check:async()=>({ok:false,problems:['pack gone']})}}),/damaged.*pack gone/);await assert.rejects(go({safety:async()=>{throw new Error('disk full');}}),/disk full/);
  const result=(await J.listRuns(s.store))[0].ids.result;await s.store.remove([result]);await assert.rejects(go({allowIncomplete:true}),/never passed its check/,'an unfinished one is never used');
  const tags=['result','run-'+s.first.run,'type-manual','incomplete'];await s.store.saveData({name:'result.json',data:Buffer.from('{}'),tags});await assert.rejects(go(),/never passed its check/);await assert.rejects(go({allowIncomplete:true,safety:async()=>{throw new Error('got this far');}}),/got this far/);assert.deepEqual(s.log,[]);assert.equal(s.read('N/server.js'),'two!');
});
test('E4 when putting back fails too, the message names the backup that holds the old state',{timeout:120000},async t=>{
  const s=await setup(t);await assert.rejects(R.restoreHere({...s.o,run:s.first.run,start:async()=>{throw new Error('dead');}}),e=>{assert.match(e.message,/dead/);assert.match(e.message,/\d{8}-\d{6}/);assert.match(e.message,/could not be put back/);return true;});
});
