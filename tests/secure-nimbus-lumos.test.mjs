// The rights check at every start must stay quick with the large folder of Lumos inside, and must still look at all of it in the Full scan.
import nodeTest from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync,execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const ROOT=fileURLToPath(new URL('..',import.meta.url)),test=process.platform==='win32'?nodeTest:nodeTest.skip;
test('the quick check skips the inside of data\\hermes, repairs the folder itself, and the full check sees everything',{timeout:120000},t=>{
  const root=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'nimbus-secure-'))),p=(...x)=>path.join(root,...x);t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:200}));
  for(const f of ['server.js','package.json','data/bots/a.txt','data/hermes/deep/secret.txt']){fs.mkdirSync(path.dirname(p(f)),{recursive:true});fs.writeFileSync(p(f),'x');}fs.copyFileSync(path.join(ROOT,'Secure-Nimbus.ps1'),p('Secure-Nimbus.ps1'));
  const scan=mode=>{const r=spawnSync('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',p('Secure-Nimbus.ps1'),'-Mode',mode],{encoding:'utf8',windowsHide:true});assert.equal(r.status,0,r.stdout+r.stderr);const f=fs.readdirSync(p('data/verification')).filter(x=>/^windows-acl-/.test(x)).sort().at(-1);return JSON.parse(fs.readFileSync(p('data/verification',f),'utf8').replace(/^\uFEFF/,''));};
  const open=x=>execFileSync('icacls',[x,'/grant','*S-1-1-0:(R)'],{stdio:'ignore',windowsHide:true}),everyone=x=>/S-1-1-0|Everyone|Jeder/i.test(execFileSync('icacls',[x],{encoding:'utf8',windowsHide:true}));
  assert.equal(scan('Full').verified,true);
  open(p('data/hermes'));open(p('data/hermes/deep/secret.txt'));
  assert.equal(scan('Incremental').verified,true);assert.equal(everyone(p('data/hermes')),false,'the folder itself is repaired');assert.equal(everyone(p('data/hermes/deep/secret.txt')),true,'not looked at in the quick check');
  assert.equal(scan('Full').verified,true);assert.equal(everyone(p('data/hermes/deep/secret.txt')),false,'repaired by the full check');
});
test('one item with other rights among many equal ones is found and repaired, for allow and deny, files and folders',{timeout:120000},t=>{
  const root=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'nimbus-secure-'))),p=(...x)=>path.join(root,...x);t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:200}));
  for(const f of ['server.js','package.json',...Array.from({length:60},(_,i)=>'data/many/d'+(i%6)+'/f'+i+'.txt')]){fs.mkdirSync(path.dirname(p(f)),{recursive:true});fs.writeFileSync(p(f),'x');}fs.copyFileSync(path.join(ROOT,'Secure-Nimbus.ps1'),p('Secure-Nimbus.ps1'));
  const scan=()=>{const r=spawnSync('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',p('Secure-Nimbus.ps1'),'-Mode','Full'],{encoding:'utf8',windowsHide:true});assert.equal(r.status,0,r.stdout+r.stderr);const f=fs.readdirSync(p('data/verification')).filter(x=>/^windows-acl-/.test(x)).sort().at(-1);return JSON.parse(fs.readFileSync(p('data/verification',f),'utf8').replace(/^\uFEFF/,''));};
  const rights=x=>execFileSync('icacls',[x],{encoding:'utf8',windowsHide:true});
  assert.equal(scan().verified,true);assert.equal(scan().repairedItems,0,'nothing to do the second time');
  execFileSync('icacls',[p('data/many/d3/f33.txt'),'/grant','*S-1-1-0:(R)'],{stdio:'ignore',windowsHide:true});execFileSync('icacls',[p('data/many/d5'),'/grant','*S-1-5-32-545:(OI)(CI)(R)'],{stdio:'ignore',windowsHide:true});execFileSync('icacls',[p('data/many/d1/f1.txt'),'/deny','*S-1-5-18:(W)'],{stdio:'ignore',windowsHide:true});
  const r=scan();assert.equal(r.verified,true);const done=[].concat(r.changes).map(c=>c.path);for(const x of ['data/many/d3/f33.txt','data/many/d5','data/many/d1/f1.txt'])assert.ok(done.includes(p(x)),x+' repaired');
  assert.doesNotMatch(rights(p('data/many/d3/f33.txt')),/S-1-1-0|Everyone|Jeder/i);assert.doesNotMatch(rights(p('data/many/d5')),/S-1-5-32-545|BUILTIN\\(Users|Benutzer)/i);assert.doesNotMatch(rights(p('data/many/d1/f1.txt')),/DENY/i);assert.equal(scan().repairedItems,0);
});
