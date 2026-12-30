// The restore folder on the network drive must work alone: only its own files, the store and the key.
import nodeTest from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {spawnSync,execFileSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath,pathToFileURL} from 'node:url';
const ROOT=fileURLToPath(new URL('..',import.meta.url));
const dir=path.join(ROOT,'runtime'),top=ROOT,load=n=>import(pathToFileURL(path.join(dir,n)).href),J=await load('backup-job.mjs'),S=await load('backup-sources.mjs'),{openRestic,resticPath}=await load('restic.mjs'),{writeRestoreKit}=await import(pathToFileURL(path.join(dir,'backup-kit.mjs')).href);
const exe=process.env.RESTIC_EXE||path.join(ROOT,'data','tools','restic','restic.exe');
// These run the real program, which is not part of the repository.
const test=process.platform==='win32'&&fs.existsSync(exe)?nodeTest:nodeTest.skip;

test('K1 with only the restore folder, the store and the key, databases, links and sign-ins come back in new places',{timeout:120000,skip:process.platform!=='win32'},async t=>{
  const root=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'nimbus-kit-'))),p=(...x)=>path.join(root,...x);let db;t.after(()=>{try{db.close();}catch{}fs.rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:200});});
  const put=(n,d='x')=>{fs.mkdirSync(path.dirname(p(n)),{recursive:true});fs.writeFileSync(p(n),d);};put('N/nimbus.config.json','{}');put('L/tool.py','lumos');fs.mkdirSync(p('N/data'));const [locked]=await S.protectMany([Buffer.from('sign-in')]);put('N/data/x.token',locked);fs.symlinkSync(p('L'),p('N','link'),'junction');fs.symlinkSync(p('N','link'),p('N','second'),'junction');
  db=new DatabaseSync(p('N/data/nimbus.db'));db.exec("PRAGMA journal_mode=WAL;PRAGMA wal_autocheckpoint=0;CREATE TABLE settings(key TEXT,value TEXT);CREATE TABLE bots(id);INSERT INTO bots VALUES(1),(2);CREATE TABLE messages(id);INSERT INTO messages VALUES(1)");
  const key=randomBytes(32);fs.mkdirSync(p('net'));const store=openRestic({exe,repo:p('net','repo'),key,cacheDir:p('cache')});const r=await J.runBackup({store,setup:{home:p('H'),nimbus:p('N'),lumos:p('L')},configFile:p('N','nimbus.config.json'),dbFile:p('N','data','nimbus.db'),folders:[{name:'n',path:p('N')},{name:'l',path:p('L')}],leftOut:[p('N','data','stage')],stage:p('N','data','stage'),lockFile:p('N','data','lock'),windows:async()=>({tasks:[],services:[],firewall:[],userPath:'',machinePath:''})});assert.equal(r.ok,true,JSON.stringify(r.problems));
  for(let i=0;i<2;i++)await writeRestoreKit({target:p('net'),root:top,modules:dir});const kit=p('net','restore');assert.deepEqual(fs.readdirSync(p('net')).sort(),['repo','restore']);for(const f of ['Restore-Nimbus.cmd','Restore-Nimbus.ps1','Install-Programs.ps1','finish.mjs','restic.exe','README.txt'])assert.ok(fs.existsSync(path.join(kit,f)),f);assert.match(fs.readFileSync(path.join(kit,'README.txt'),'utf8'),/recovery key/i);
  // The files part, the way the PowerShell program does it, but to other folders; the store is read-only like a share without write access.
  const ids=(await J.listRuns(store))[0].ids;for(const x of ['N','L'])await store.restore({id:ids.files,from:resticPath(p(x)),target:p('PC2',x)});execFileSync('icacls',[p('net'),'/deny','*S-1-1-0:(OI)(CI)(WD,AD,DC)'],{stdio:'ignore',windowsHide:true});
  try{const run=k=>spawnSync(process.execPath,['--no-warnings',path.join(kit,'finish.mjs')],{input:k,encoding:'utf8',cwd:os.tmpdir(),windowsHide:true,env:{...process.env,NIMBUS_RESTORE:JSON.stringify({backup:r.run,repo:p('net','repo'),restic:path.join(kit,'restic.exe'),place:{[p('N')]:p('PC2','N'),[p('L')]:p('PC2','L')}})}});
    const bad=run(randomBytes(32).toString('base64'));assert.equal(bad.status,1);assert.match(bad.stdout,/recovery key/i);const good=run(key.toString('base64'));assert.equal(good.status,0,good.stdout+good.stderr);const out=JSON.parse(good.stdout);assert.deepEqual([out.ok,out.databases,out.agents,out.messages,out.check,out.signIns,out.notes],[true,1,2,1,'ok',1,[]]);assert.equal((good.stdout+good.stderr).includes(key.toString('base64')),false);
  }finally{execFileSync('icacls',[p('net'),'/remove:d','*S-1-1-0'],{stdio:'ignore',windowsHide:true});}
  assert.equal(fs.readFileSync(p('PC2','N','second','tool.py'),'utf8'),'lumos');assert.match(fs.realpathSync.native(p('PC2','N','link')),/PC2\\L$/);const again=fs.readFileSync(p('PC2/N/data/x.token'));assert.equal(again.equals(locked),false,'locked again');assert.equal((await S.unprotectMany([again]))[0].toString(),'sign-in');
});
