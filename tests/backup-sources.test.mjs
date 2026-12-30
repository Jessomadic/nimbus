// Clean database copies, and sign-ins that survive a move to another PC. Temporary folders only.
import nodeTest from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath,pathToFileURL} from 'node:url';
const ROOT=fileURLToPath(new URL('..',import.meta.url));
const M=await import(pathToFileURL(path.join(ROOT,'runtime','backup-sources.mjs')).href);
const test=process.platform==='win32'?nodeTest:nodeTest.skip;
const MARK=Buffer.from('01000000d08c9ddf','hex'),flip=b=>Buffer.from(b.map(x=>x^0x5a)),seal=s=>Buffer.concat([MARK,Buffer.from('0115d1118c7a00c04fc297eb','hex'),flip(Buffer.from(s))]),unseal=b=>flip(b.subarray(20));
const fakeUn=async l=>l.map(b=>b.includes('LOCKED')?null:unseal(b)),fakeUp=async l=>l.map(b=>seal('NEWPC'+b));
function setup(t){const root=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'nimbus-src-'))),open=[];t.after(()=>{for(const d of open)try{d.close();}catch{}fs.rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});});
  const p=(...x)=>path.join(root,...x),put=(n,d='x')=>{const f=p(n);fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,d);return f;},live=n=>{fs.mkdirSync(path.dirname(p(n)),{recursive:true});const d=new DatabaseSync(p(n));open.push(d);d.exec("PRAGMA journal_mode=WAL;PRAGMA wal_autocheckpoint=0;CREATE TABLE t(v TEXT);INSERT INTO t VALUES('only in the wal')");return d;};return {root,p,put,live,open,stage:p('stage')};}

test('C1 folders are searched for databases in use, sign-ins and links; left-out folders and links are not entered',async t=>{
  const s=setup(t);s.live('N/data/nimbus.db');s.put('N/plain.db');s.put('N/a.db');s.put('N/a.db-journal','');s.put('N/b.db');s.put('N/b.db-journal','x');s.put('N/x/key.DPAPI');s.put('N/x/Local State');s.put('N/skip/no.token');s.put('L/c.credential');s.put('single.token');fs.symlinkSync(s.p('L'),s.p('N/link'),'junction');
  const seen=[],r=await M.scanFolders({paths:[s.p('N'),s.p('L'),s.p('single.token')],exclude:[s.p('N','SKIP')],onProgress:x=>seen.push(x)}),names=l=>l.map(f=>path.relative(s.root,f.path||f).replaceAll('\\','/')).sort();
  assert.deepEqual(names(r.databases),['N/b.db','N/data/nimbus.db']);assert.deepEqual(names(r.signIns),['L/c.credential','N/x/Local State','N/x/key.DPAPI','single.token'].sort());assert.deepEqual(r.links.map(l=>[path.basename(l.path),l.target]),[['link',s.p('L')]]);assert.ok(r.files>=10&&r.folders>=4);assert.deepEqual(r.unreadable,[]);assert.ok(seen.every(x=>x.phase==='look'));
  await assert.rejects(M.scanFolders({paths:[s.p('gone')]}),/ENOENT/);const stop=new AbortController();stop.abort(new Error('by hand'));await assert.rejects(M.scanFolders({paths:[s.p('N')],signal:stop.signal}),/by hand/);
});
test('C1b databases that nobody changed lately are listed apart; one new side file is enough to count as in use',async t=>{
  const s=setup(t),old=new Date(Date.now()-10*864e5);for(const n of ['old.db','busy.db']){s.put('N/'+n);s.put('N/'+n+'-wal','w');for(const x of ['','-wal'])fs.utimesSync(s.p('N',n+x),old,old);}fs.utimesSync(s.p('N/busy.db-wal'),new Date(),new Date());
  const r=await M.scanFolders({paths:[s.p('N')],changedSince:Date.now()-2*864e5});assert.deepEqual(r.databases,[s.p('N','busy.db')]);assert.deepEqual(r.restingDatabases,[s.p('N','old.db')]);assert.deepEqual((await M.scanFolders({paths:[s.p('N')]})).databases.length,2);
});
test('C2 a database in use is copied whole to a mirrored place; the original stays as it is and usable',async t=>{
  const s=setup(t),db=s.live('N/data/nimbus.db'),f=s.p('N/data/nimbus.db'),before=fs.readFileSync(f),wal=fs.readFileSync(f+'-wal');const {copies,failed}=await M.copyDatabases({files:[f],stage:s.stage});
  assert.deepEqual(failed,[]);assert.equal(copies.length,1);assert.equal(copies[0].from,f);assert.equal(copies[0].to,M.stagePath(s.stage,f));assert.equal(copies[0].to,path.join(s.stage,f[0].toUpperCase(),f.slice(3)));
  const c=new DatabaseSync(copies[0].to);s.open.push(c);assert.equal(c.prepare('SELECT v FROM t').get().v,'only in the wal');assert.equal(c.prepare('PRAGMA integrity_check').get().integrity_check,'ok');assert.deepEqual(fs.readdirSync(path.dirname(copies[0].to)),['nimbus.db'],'no side files');
  assert.ok(fs.readFileSync(f).equals(before));assert.ok(fs.readFileSync(f+'-wal').equals(wal));db.exec("INSERT INTO t VALUES('still writable')");
});
test('C3 a database left behind with only its -wal file is copied without adding files next to it',async t=>{
  const s=setup(t),db=s.live('a/x.db'),f=s.put('b/x.db',fs.readFileSync(s.p('a/x.db')));fs.copyFileSync(s.p('a/x.db-wal'),f+'-wal');db.close();const {copies}=await M.copyDatabases({files:[f],stage:s.stage});
  assert.deepEqual(fs.readdirSync(s.p('b')).sort(),['x.db','x.db-wal']);const c=new DatabaseSync(copies[0].to);s.open.push(c);assert.equal(c.prepare('SELECT v FROM t').get().v,'only in the wal');
});
test('C4 damaged databases are named and leave no copy; files that are no database are passed over; too little space is an error',async t=>{
  const s=setup(t),bad=s.put('bad.db',Buffer.concat([Buffer.from('SQLite format 3\0'),Buffer.alloc(3000,7)]));s.put('bad.db-wal','w');const text=s.put('text','not a database');s.put('text-wal','z');const good=s.p('g.db');s.live('g.db');
  const seen=[],r=await M.copyDatabases({files:[bad,text,good],stage:s.stage,onProgress:p=>seen.push(p)});assert.deepEqual(r.failed.map(x=>x.path),[bad]);assert.ok(r.failed[0].reason);assert.deepEqual(r.copies.map(x=>x.from),[good]);assert.equal(fs.existsSync(M.stagePath(s.stage,bad)),false);assert.deepEqual(seen.at(-1),{phase:'databases',done:3,total:3});
  const big=s.put('big.db','SQLite format 3\0');s.put('big.db-wal','');execFileSync('fsutil',['sparse','setflag',big],{windowsHide:true,stdio:'ignore'});fs.truncateSync(big,60*2**40/4);await assert.rejects(M.copyDatabases({files:[big],stage:s.stage}),/free space/i);
});
test('C5 every form of locked sign-in is unlocked for the backup and locked again at its new place',async t=>{
  const s=setup(t),b64=x=>seal(x).toString('base64'),D='N/data/';const files={raw:s.put(D+'local.token',seal('raw')),text:s.put(D+'auth-key.dpapi','dpapi:'+b64('text')),hex:s.put(D+'cloud.dpapi',seal('hex').toString('hex')),sealed:s.put(D+'claude.dpapi',JSON.stringify({v:1,sealed:'dpapi:'+b64('sealed')})),cal:s.put(D+'cal.credential',JSON.stringify({account:'me',password_dpapi:b64('cal')})),chrome:s.put(D+'p/Local State',JSON.stringify({os_crypt:{encrypted_key:Buffer.concat([Buffer.from('DPAPI'),seal('chrome')]).toString('base64')},a:1})),bad:s.put(D+'other.dpapi',Buffer.concat([seal('x'),Buffer.from('LOCKED')])),plain:s.put(D+'admin.token','plain')};
  const db=s.live(D+'nimbus.db'),dbFile=s.p(D+'nimbus.db');db.exec('CREATE TABLE plugins(id INTEGER PRIMARY KEY,secrets TEXT);CREATE TABLE auth_sessions(id TEXT);INSERT INTO auth_sessions VALUES(1)');db.prepare('INSERT INTO plugins VALUES(7,?),(8,NULL)').run('dpapi:'+b64('{"api":"plugin"}'));const cred=[{target:'git:https://github.com',user:'u',value:'c2VjcmV0'}];
  const x=await M.exportSignIns({files:[...Object.values(files),s.p('gone.token')],dbFile,credentials:cred,unprotect:fakeUn});assert.equal(x.count,8);assert.deepEqual(x.locked,[files.bad]);assert.deepEqual(x.unreadable.map(u=>u.path),[s.p('gone.token')]);assert.ok(Buffer.isBuffer(x.data));
  fs.cpSync(s.p('N'),s.p('NEW'),{recursive:true,filter:f=>!/-(wal|shm)$/.test(f)&&!/cloud\.dpapi$/.test(f)});db.exec('PRAGMA wal_checkpoint(TRUNCATE)');fs.copyFileSync(dbFile,s.p('NEW/data/nimbus.db'));const saved=[];
  const r=await M.importSignIns({data:x.data,dbFile:s.p('NEW/data/nimbus.db'),place:f=>f.replace(s.p('N'),s.p('NEW')),protect:fakeUp,writeCredentials:async l=>saved.push(...l)});assert.deepEqual(r,{files:5,connectors:1,credentials:1,missing:[s.p('NEW','data','cloud.dpapi')]});assert.deepEqual(saved,cred);
  const at=n=>fs.readFileSync(s.p('NEW/data',n)),un=b=>unseal(b).toString(),b=x=>Buffer.from(x,'base64');assert.equal(un(at('local.token')),'NEWPCraw');assert.equal(un(b(at('auth-key.dpapi').toString().slice(6))),'NEWPCtext');const j=JSON.parse(at('claude.dpapi'));assert.equal(j.v,1);assert.equal(un(b(j.sealed.slice(6))),'NEWPCsealed');
  const c=JSON.parse(at('cal.credential'));assert.equal(c.account,'me');assert.equal(un(b(c.password_dpapi)),'NEWPCcal');const l=JSON.parse(at('p/Local State'));assert.equal(l.a,1);assert.equal(b(l.os_crypt.encrypted_key).subarray(0,5).toString(),'DPAPI');assert.equal(un(b(l.os_crypt.encrypted_key).subarray(5)),'NEWPCchrome');assert.equal(at('admin.token').toString(),'plain');
  const d=new DatabaseSync(s.p('NEW/data/nimbus.db'));s.open.push(d);assert.equal(un(b(d.prepare('SELECT secrets FROM plugins WHERE id=7').get().secrets.slice(6))),'NEWPC{"api":"plugin"}');assert.equal(d.prepare('SELECT count(*) n FROM auth_sessions').get().n,1);
  await assert.rejects(M.importSignIns({data:x.data,protect:async l=>l.map(()=>null)}),/could not protect/i);assert.equal(un(at('local.token')),'NEWPCraw','nothing is changed when locking fails');
});
test('C7 Chrome keys really open with Windows, a restore without own helpers works, and a database that cannot be read is an error',{skip:process.platform!=='win32',timeout:60000},async t=>{
  const s=setup(t),[box]=await M.protectMany([Buffer.from('chrome key')]),f=s.put('N/p/Local State',JSON.stringify({os_crypt:{encrypted_key:Buffer.concat([Buffer.from('DPAPI'),box]).toString('base64')}})),bad=s.put('N/bad.db','no database, but long enough to be taken for one when somebody opens it');
  const x=await M.exportSignIns({files:[f],dbFile:s.p('N/none.db'),credentials:[]}).catch(e=>e);assert.match(x.message,/could not be read/i);const db=s.live('N/n.db');const y=await M.exportSignIns({files:[f],dbFile:s.p('N/n.db')});assert.deepEqual(y.locked,[]);assert.equal(y.count,1);
  assert.deepEqual(await M.importSignIns({data:y.data,dbFile:s.p('N/n.db')}),{files:1,connectors:0,credentials:0,missing:[]});const k=Buffer.from(JSON.parse(fs.readFileSync(f,'utf8')).os_crypt.encrypted_key,'base64');assert.equal(k.subarray(0,5).toString(),'DPAPI');assert.equal((await M.unprotectMany([k.subarray(5)]))[0].toString(),'chrome key');
  await assert.rejects(M.exportSignIns({files:[],dbFile:bad}),/could not be read/i);
});
test('C6 Windows locks and unlocks in one batch, and its password store gives back what was saved',{skip:process.platform!=='win32',timeout:60000},async t=>{
  const boxes=await M.protectMany([Buffer.from('one'),Buffer.from('zwei ü'),randomBytes(3000)]);assert.ok(boxes.every(b=>b.subarray(0,8).equals(MARK)));const back=await M.unprotectMany([boxes[0],Buffer.from('rubbish'),boxes[1]]);assert.equal(back[0].toString(),'one');assert.equal(back[1],null);assert.equal(back[2].toString(),'zwei ü');assert.deepEqual(await M.unprotectMany([]),[]);
  const target='nimbus-backup-test-'+process.pid,value=Buffer.from('gehéim','utf16le').toString('base64');t.after(()=>{try{execFileSync('cmdkey',['/delete:'+target],{windowsHide:true,stdio:'ignore'});}catch{}});await M.writeCredentials([{target,user:'me ü',value}]);assert.deepEqual(await M.readCredentials('^'+target+'$'),[{target,user:'me ü',value}]);
  const names=(await M.readCredentials()).map(c=>c.target);assert.ok(names.every(n=>/github\.com/.test(n)),'only GitHub entries by default');
});
