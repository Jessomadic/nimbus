// Backups in the running server: status, one failure notice, list, delete and restore requests, settings page text.
// Never reads the real Nimbus folder's data and never stops a real Nimbus.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {backupText,backupRows} from '../public/runtime.js';
import {superviseBackup,startRestore,takeRestoreResult} from '../runtime/backup-supervisor.mjs';
const wait=ms=>new Promise(r=>setTimeout(r,ms)),js=code=>({command:process.execPath,args:['-e',code]});

test('a backup starts in the background; a failure is shown, reported once, and unknown backups are refused',{timeout:120000},async t=>{
  const root=fileURLToPath(new URL('../',import.meta.url)),dir=fs.mkdtempSync(path.join(os.tmpdir(),'nimbus-backup-http-')),data=path.join(dir,'data'),config=path.join(dir,'config.json');
  fs.writeFileSync(config,JSON.stringify({cloud:{enabled:false},claude:{enabled:false},local:{enabled:false,managed:{enabled:false}},browser:{enabled:false},mcpServers:{}}));
  fs.mkdirSync(data);fs.writeFileSync(path.join(data,'restore-result.json'),JSON.stringify({ok:true,run:'20260101-031500',safety:'20260102-101010'}));
  const reserve=http.createServer();await new Promise(r=>reserve.listen(0,'127.0.0.1',r));const port=reserve.address().port;await new Promise(r=>reserve.close(r));
  const env={...process.env};for(const k of Object.keys(env))if(/^NIMBUS_/i.test(k)||/^(HOST|PORT)$/i.test(k))delete env[k];
  Object.assign(env,{HOST:'127.0.0.1',PORT:String(port),NIMBUS_HTTPS_PORT:'0',NIMBUS_DATA:data,NIMBUS_CONFIG:config,NIMBUS_PASSWORD:randomBytes(32).toString('hex'),NIMBUS_ALLOWED_EMAILS:'',NIMBUS_USERNAME:''});
  const child=spawn(process.execPath,['--no-warnings','server.js'],{cwd:root,env,windowsHide:true,stdio:'ignore'}),exit=new Promise(r=>child.on('exit',r));
  t.after(async()=>{child.kill();await exit;fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:200});});
  let up=false;for(let i=0;i<300&&!up;i++){await wait(100);try{up=(await fetch(`http://127.0.0.1:${port}/health`)).ok;}catch{}}assert.ok(up);
  const headers={'content-type':'application/json','x-nimbus-admin':fs.readFileSync(path.join(data,'admin.token'),'utf8').trim()},ask=(p,method='GET',body)=>fetch(`http://127.0.0.1:${port}${p}`,{method,headers,body:body&&JSON.stringify(body)}),api=async(...a)=>(await ask(...a)).json();
  const notes=text=>{const db=new DatabaseSync(path.join(data,'nimbus.db'),{readOnly:true});try{return db.prepare('SELECT count(*) n FROM messages WHERE body LIKE ?').get('%'+text+'%').n;}finally{db.close();}};
  assert.equal(notes('was put back to the backup 20260101-031500'),1);assert.equal(fs.existsSync(path.join(data,'restore-result.json')),false);
  assert.deepEqual(await api('/api/backup'),{last:null,lastSuccessAt:null,list:[],running:false,job:null,progress:null});
  await api('/api/settings','PUT',{backup_target:path.join(dir,'missing','NimBak')});
  const run=async()=>{const s=await api('/api/backup','POST',{});assert.equal(s.started,true);assert.equal(s.job,'backup');assert.equal((await ask('/api/backup','POST',{})).status,409);let b;for(let i=0;i<300;i++){await wait(150);b=await api('/api/backup');if(!b.running)break;}return b;};
  const b=await run();assert.equal(b.last.ok,false);assert.match(b.last.error,/restic is missing/);assert.equal(b.lastSuccessAt,null);await run();assert.equal(notes('Backup failed'),1,'the same failure is reported once');
  const list=await ask('/api/backup/list','POST');assert.equal(list.status,502);assert.ok((await list.json()).error);
  for(const what of ['delete','restore'])assert.equal((await ask('/api/backup/'+what,'POST',{run:'20260101-031500'})).status,404,what);
});
test('with several accounts only the owner may delete or restore backups',()=>{
  const source=fs.readFileSync(new URL('../server.js',import.meta.url),'utf8'),line=source.match(/const backupOwner = (.*);\r?\n/)[1];
  const may=({admin=false,mode=false,accounts=false,user})=>{let status=200;const ok=new Function('adminAuth','OWNER_MODE','OWNER_USERNAME','ACCOUNTS','json','return '+line)(()=>admin,mode,'jo',accounts,(r,s)=>{status=s;})({user},{});assert.equal(!!ok,status===200);return !!ok;};
  assert.equal(may({admin:true,accounts:true}),true);assert.equal(may({}),true,'one password');assert.equal(may({mode:true,user:{username:'jo'}}),true);assert.equal(may({mode:true,user:{email:'x'}}),false);assert.equal(may({accounts:true,user:{email:'x'}}),false);
  for(const what of ['delete','restore'])assert.match(source,new RegExp("'/api/backup/"+what+"', async \\(req, res\\) => \\{\\s*if \\(!backupOwner\\(req, res\\)\\) return;"));
});
test('a backup job is followed line by line and ended only when it stands still',{timeout:60000},async()=>{
  const seen=[];const good=await superviseBackup({...js(`console.log('{"progress":{"phase":"copy","files":1}}');console.log('noise');console.log('{"progress":{"phase":"copy","files":2}}');process.stdout.write('{"ok":true,"run":"r"}')`),onProgress:p=>seen.push(p.files)});
  assert.deepEqual(good,{ok:true,run:'r'});assert.deepEqual(seen,[1,2]);
  const slow=await superviseBackup({...js(`let i=0;const t=setInterval(()=>{console.log(JSON.stringify({progress:{phase:'copy',files:++i}}));if(i===8){clearInterval(t);console.log('{"ok":true}');}},500)`),stallMs:2500});assert.equal(slow.ok,true,'slow but moving is fine');
  const still=await superviseBackup({...js(`setInterval(()=>console.log('{"progress":{"phase":"copy","files":7}}'),200)`),stallMs:2000});assert.equal(still.ok,false);assert.match(still.error,/no progress.*copy/);
  const crash=await superviseBackup(js(`console.error('boom');process.exit(3)`));assert.equal(crash.ok,false);assert.match(crash.error,/boom/);
  assert.equal((await superviseBackup({command:'Z:/no-such-program.exe',args:[]})).ok,false);
});
test('a restore runs on its own, shows progress and leaves one result',{timeout:30000},async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nimbus-restore-run-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:200}));
  const file=path.join(dir,'result.json');let ended;const end=new Promise(r=>ended=r);const job=startRestore({...js(`console.log('{"progress":{"phase":"restore","files":5}}');setTimeout(()=>require('fs').writeFileSync(${JSON.stringify(file)},'{"ok":true,"run":"a"}'),1500)`),log:path.join(dir,'log.txt'),onExit:ended});
  assert.equal(job.progress(),null);for(let i=0;i<50&&!job.progress();i++)await wait(100);assert.deepEqual(job.progress(),{phase:'restore',files:5});await end;assert.deepEqual(takeRestoreResult(file),{ok:true,run:'a'});assert.equal(takeRestoreResult(file),null);
});
test('the settings window is plain about running, failed, incomplete and good backups',()=>{
  assert.match(backupText({last:null}),/No backup/);assert.match(backupText({running:true,job:'backup',progress:{phase:'copy',files:1500,totalFiles:3000,bytes:3e9}}),/Copying files: 1.500 of 3.000 files, 3\.0 GB/);
  assert.match(backupText({last:{ok:false,error:'The backup folder cannot be reached: X'},lastSuccessAt:null}),/failed: .*no good backup/i);
  assert.match(backupText({last:{ok:false,run:'r',problems:['Files that could not be read: Y']},lastSuccessAt:1}),/not complete: Files.*last good backup is from/i);
  assert.match(backupText({last:{ok:true,at:1,files:10,bytes:2e9,newBytes:5e6},lastSuccessAt:1}),/2\.0 GB.*5 MB new/);
  const list=[{run:'a',at:1,type:'nightly',state:'good',files:5,bytes:2e9,newBytes:1e6},{run:'b"<',at:2,type:'manual',state:'incomplete',files:5,bytes:1,newBytes:1},{run:'c',at:3,type:'manual',state:'unfinished'}],esc=s=>String(s).replace(/[&<>"]/g,c=>'&#'+c.charCodeAt()+';');
  const rows=backupRows(list,{esc});assert.equal((rows.match(/data-backup-ask="restore"/g)||[]).length,2,'an unfinished backup cannot be restored');assert.equal((rows.match(/data-backup-ask="delete"/g)||[]).length,3);assert.equal(rows.includes('b"<'),false);assert.equal(rows.includes('data-backup-do'),false,'nothing happens without a second click');
  assert.match(backupRows(list,{esc,ask:{run:'a',action:'restore'}}),/first saves its current state.*data-backup-do="restore"/);assert.match(backupRows(list,{esc,ask:{run:'c',action:'delete'}}),/for good/);assert.equal(backupRows([]),'');
});
test('backup settings are checked',async()=>{
  const {defaults,validateConfig}=await import('../runtime/config.js'),make=b=>({...structuredClone(defaults),backup:{...structuredClone(defaults.backup),...b}});validateConfig(make({lumosFolder:'C:\\x',extraFolders:[{name:'a',path:'C:\\y'}]}));
  for(const b of [{keep:{daily:0,weekly:8,monthly:12}},{keep:14},{lumosFolder:'relative'},{leftOut:['x']},{optional:'C:\\x'},{extraFolders:[{name:'a/b',path:'C:\\x'}]},{extraFolders:[{name:'a',path:'relative'}]}])assert.throws(()=>validateConfig(make(b)),/backup\./,JSON.stringify(b));
});
