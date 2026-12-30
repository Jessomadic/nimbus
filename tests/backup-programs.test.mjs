// Programs that a restore installs again: only left out of the backup when exactly this version can be had.
import nodeTest from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath,pathToFileURL} from 'node:url';
const ROOT=fileURLToPath(new URL('..',import.meta.url)),load=n=>import(pathToFileURL(path.join(ROOT,'runtime',n)).href);
const {findPrograms}=await load('backup-programs.mjs'),J=await load('backup-job.mjs'),{openRestic,resticPath}=await load('restic.mjs');
const exe=process.env.RESTIC_EXE||path.join(ROOT,'data','tools','restic','restic.exe');
const winTest=process.platform==='win32'?nodeTest:nodeTest.skip,test=process.platform==='win32'&&fs.existsSync(exe)?nodeTest:nodeTest.skip;
const answer=(status,body='',headers={})=>({ok:status<400,status,json:async()=>JSON.parse(body),text:async()=>body,headers:new Headers(headers)});
function pc(t){const root=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'nimbus-prog-')));const open=[];t.after(()=>{for(const d of open)try{d.close();}catch{}fs.rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:200});});
  const p=(...x)=>path.join(root,...x),put=(n,d='x')=>{fs.mkdirSync(path.dirname(p(n)),{recursive:true});fs.writeFileSync(p(n),d);};put('tool/bin/helper.txt');put('tool/bin/own.txt','not of the program');put('tool/key.txt','of the owner');fs.copyFileSync(process.execPath,p('tool/bin/tool.exe'));
  const version=process.version.slice(1),list=()=>[{name:'Tool',exe:p('tool/bin/tool.exe'),version:/v(\d+\.\d+\.\d+)/,kind:'file',target:p('tool'),copies:[p('tool/bin/tool.exe')],parts:[p('tool/bin/tool.exe'),p('tool/bin/helper.txt'),p('tool/bin/missing.txt')],find:async(v,w)=>({url:'https://maker.test/'+v,sha256:(await w.text('https://maker.test/sum')).trim(),bytes:await w.size('https://maker.test/'+v)})}];
  return {p,put,open,version,find:ask=>findPrograms({home:p('home'),nimbus:p('N'),cacheFile:p('cache/programs.json'),list,ask})};}

winTest('P1 only the parts of the program are left out, and only while its maker offers this version',async t=>{
  const s=pc(t),good=async(url,o)=>o.method==='HEAD'?answer(200,'',{'content-length':'7'}):answer(200,'abc123\n');
  const r=await s.find(good);assert.deepEqual(r.notes,[]);assert.deepEqual(r.leftOut,[s.p('tool/bin/tool.exe'),s.p('tool/bin/helper.txt')]);
  const [x]=r.programs;assert.deepEqual([x.name,x.version,x.stage,x.sha256,x.bytes,x.url],['Tool',s.version,'before','abc123',7,'https://maker.test/'+s.version]);assert.match(x.exeSha256,/^[0-9a-f]{64}$/);
  // Without internet the last answer counts, so that one bad night does not change what is saved.
  const off=await s.find(async()=>{throw new Error('no internet');});assert.equal(off.programs.length,1);assert.equal(off.leftOut.length,2);
  const busy=await s.find(async()=>answer(503));assert.equal(busy.programs.length,1);
  const gone=await s.find(async()=>answer(404));assert.deepEqual([gone.programs,gone.leftOut],[[],[]]);assert.match(gone.notes[0],/Tool is saved in the backup, because it is not offered any more/);
  // Never confirmed before and no internet: it is saved.
  const first=await s.find(async()=>{throw new Error('no internet');});assert.deepEqual(first.leftOut,[]);assert.match(first.notes[0],/no internet/);
  const noSum=await s.find(async(u,o)=>o.method==='HEAD'?answer(200):answer(200,'\n'));assert.deepEqual(noSum.leftOut,[]);assert.match(noSum.notes[0],/no checksum/);
});
test('P2 the backup names the programs, does not hold them, keeps the files beside them and stays complete',{timeout:120000},async t=>{
  const s=pc(t),{p}=s;s.put('N/server.js','code');s.put('N/nimbus.config.json',JSON.stringify({tool:p('tool/bin/tool.exe')}));fs.mkdirSync(p('N/data'));fs.mkdirSync(p('net'));
  const db=new DatabaseSync(p('N/data/nimbus.db'));db.exec('PRAGMA journal_mode=WAL;CREATE TABLE settings(key TEXT,value TEXT)');s.open.push(db);
  const store=openRestic({exe,repo:p('net/repo'),key:randomBytes(32),cacheDir:p('rc')}),o={store,setup:{home:p('home'),nimbus:p('N'),lumos:p('N')},configFile:p('N/nimbus.config.json'),dbFile:p('N/data/nimbus.db'),folders:[{name:'n',path:p('N')},{name:'tool',path:p('tool'),required:true}],leftOut:[p('N/data/stage')],stage:p('N/data/stage'),lockFile:p('N/data/lock'),windows:async()=>({tasks:[],services:[],firewall:[]})};
  const good=async(url,x)=>x.method==='HEAD'?answer(200,'',{'content-length':'7'}):answer(200,'abc123');
  const r=await J.runBackup({...o,programs:()=>s.find(good)});assert.deepEqual(r.problems,[]);assert.match(r.notes.join('\n'),/Installed again by a restore, not saved: Tool/);
  let [{ids}]=await J.listRuns(store);const info=JSON.parse(await store.readData({id:ids.info,name:'info.json'}));assert.equal(info.programs[0].name,'Tool');
  await store.restore({id:ids.files,from:resticPath(p('tool')),target:p('out')});assert.deepEqual(fs.readdirSync(p('out'),{recursive:true}).sort(),['bin','bin\\own.txt','key.txt']);
  // When the programs cannot be looked up at all, they are saved.
  const two=await J.runBackup({...o,now:Date.now()+5000,programs:async()=>{throw new Error('broken');}});assert.deepEqual(two.problems,[]);assert.match(two.notes.join('\n'),/All programs are saved in the backup, because broken/);
  [{ids}]=await J.listRuns(store);await store.restore({id:ids.files,from:resticPath(p('tool')),target:p('out2')});assert.ok(fs.existsSync(p('out2/bin/tool.exe')));
});
winTest('P3 the installer leaves a program alone that is there, and never installs an unchecked download',{timeout:120000},t=>{
  const s=pc(t),script=path.join(ROOT,'restore','Install-Programs.ps1'),before=fs.statSync(s.p('tool/bin/tool.exe')).mtimeMs;
  const go=x=>{fs.writeFileSync(s.p('list.json'),JSON.stringify({programs:[{name:'Tool',version:s.version,kind:'file',stage:'before',target:s.p('tool'),exe:s.p('tool/bin/tool.exe'),ask:['--version'],copies:[s.p('tool/bin/new.exe')],url:'http://127.0.0.1:9/tool.exe',bytes:1,...x}]}));return spawnSync('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',script,'-ProgramList',s.p('list.json')],{encoding:'utf8',windowsHide:true,env:{...process.env,SystemDrive:s.p('home'),TEMP:s.p('temp')}});};
  fs.mkdirSync(s.p('home'));fs.mkdirSync(s.p('temp'));const there=go({});assert.equal(there.status,0,there.stdout+there.stderr);assert.match(there.stdout,/already there/);
  // Not https, so nothing may arrive.
  const no=go({version:'0.0.1'});assert.equal(no.status,1,no.stdout);assert.match(no.stdout,/could not be downloaded/);assert.equal(fs.existsSync(s.p('tool/bin/new.exe')),false);assert.equal(fs.statSync(s.p('tool/bin/tool.exe')).mtimeMs,before);
});
winTest('P4 the restore for a new PC refuses where Nimbus already is, but goes on after an interruption',{timeout:60000},t=>{
  const s=pc(t),db=s.p('F/Nimbus/data/nimbus.db'),begun=s.p('begun'),script=path.join(ROOT,'restore','Restore-Nimbus.ps1');s.put('F/Nimbus/data/nimbus.db');s.put('marked','20261223-120000');
  // Only this one function is taken out of the program; nothing of it is started.
  const code=`$a=[Management.Automation.Language.Parser]::ParseFile($env:S,[ref]$null,[ref]$null);. ([scriptblock]::Create($a.Find({param($x)$x -is [Management.Automation.Language.FunctionDefinitionAst] -and $x.Name -eq 'Test-NotFresh'},$true).Extent.Text))
foreach($c in @(@($env:NO,$env:B,$false),@($env:DB,$env:B,$false),@($env:DB,$env:M,$false),@($env:DB,$env:M,$true),@($env:NO,$env:B,$true))){'['+(Test-NotFresh -Database $c[0] -Begun $c[1] -Installed $c[2])+']'}`;
  const r=spawnSync('powershell.exe',['-NoProfile','-Command',code],{encoding:'utf8',windowsHide:true,env:{...process.env,S:script,DB:db,NO:s.p('none/data/nimbus.db'),B:begun,M:s.p('marked')}});
  const [fresh,data,resumed,installed,installedElsewhere]=r.stdout.trim().split(/\r?\n/);assert.equal(fresh,'[]',r.stderr);assert.match(data,/already a Nimbus with its own data in .*F\\Nimbus\./);assert.equal(resumed,'[]');assert.match(installed,/already on this PC/);assert.match(installedElsewhere,/already on this PC/);
  // Asked before the first change to the PC and before anything is installed.
  const text=fs.readFileSync(script,'utf8'),at=x=>{const i=text.indexOf(x);assert.ok(i>0,x);return i;};assert.ok(at('if ($notFresh) { throw')<at("Step 'Preparing drives"));assert.ok(at("Step 'Preparing drives")<at("Step 'Installing programs'"));
});
winTest('P5 the chats of Codex are never saved, its sign-in and settings are',async t=>{
  const s=pc(t),{defaultLeftOut}=await load('backup-inventory.mjs');for(const f of ['sessions/2026/a.jsonl','thread_history_2.sqlite','thread_history_2.sqlite-wal','state_5.sqlite','auth.json','config.toml','skills/x.md'])s.put('home/.codex/'+f);
  const out=defaultLeftOut({home:s.p('home'),nimbus:s.p('N')}).filter(x=>x.includes('.codex')).map(x=>path.basename(x));
  for(const f of ['sessions','archived_sessions','thread_history_2.sqlite','thread_history_2.sqlite-wal','state_5.sqlite'])assert.ok(out.includes(f),f);for(const f of ['auth.json','config.toml','skills'])assert.equal(out.includes(f),false,f);
});
winTest('P6 a step that is stuck is stopped, one that works or fails is not mistaken for it',{timeout:90000},t=>{
  const s=pc(t),script=path.join(ROOT,'restore','Install-Programs.ps1');fs.mkdirSync(s.p('temp'));s.put('stuck.js','setInterval(()=>{},1000)');s.put('ends.js','console.log(process.argv[2]);process.exitCode=7');
  const code=`$log=$env:L;function Say($t,$c){};. $env:S;$ErrorActionPreference='Stop';"code $(Invoke-Watched $env:N @($env:E,'two words'))";try{Invoke-Watched $env:N @($env:K) -QuietMinutes 0.1}catch{"stopped: $($_.Exception.Message)"};"left $(@(Get-CimInstance Win32_Process|Where-Object{$_.Name -eq 'node.exe' -and "$($_.CommandLine)".Contains($env:K)}).Count)"`;
  const r=spawnSync('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-Command',code],{encoding:'utf8',windowsHide:true,env:{...process.env,S:script,L:s.p('log.txt'),N:process.execPath,E:s.p('ends.js'),K:s.p('stuck.js'),TEMP:s.p('temp')}});
  assert.match(r.stdout,/code 7/,r.stdout+r.stderr);assert.match(r.stdout,/stopped: it did nothing/);assert.match(r.stdout,/left 0/);assert.match(fs.readFileSync(s.p('log.txt'),'utf8'),/two words/);
});

winTest('P7 the restore takes the newest usable backup and asks only when something serious is missing',()=>{
  const script=path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))),'restore','Restore-Nimbus.ps1');
  const code=`$a=[Management.Automation.Language.Parser]::ParseFile($env:S,[ref]$null,[ref]$null);. ([scriptblock]::Create($a.Find({param($x)$x -is [Management.Automation.Language.FunctionDefinitionAst] -and $x.Name -eq 'Select-Run'},$true).Extent.Text))
foreach($c in ($env:C|ConvertFrom-Json)){$h=@{};foreach($p in $c.states.PSObject.Properties){$h[$p.Name]=$p.Value};$r=Select-Run -Usable @($c.states.PSObject.Properties.Name|Sort-Object -Descending) -States $h -Problems @($c.problems);"$($r.Run)|$($r.Good)|$($r.Complete)|$($r.Ask)"}`;
  const cases=[{states:{'20261224':'good','20261228':'incomplete'},problems:['Not in the backup: T:\\Movies (not in the backup)']},{states:{'20261224':'good','20261228':'incomplete'},problems:['Not in the backup: x','Databases that could not be copied cleanly: nimbus.db']},
    {states:{'20261227':'incomplete','20261228':'good'},problems:[]},{states:{'20261227':'incomplete','20261228':'incomplete'},problems:['Files that could not be read: x']}];
  const r=spawnSync('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-Command',code],{encoding:'utf8',windowsHide:true,env:{...process.env,S:script,C:JSON.stringify(cases)}});
  assert.equal(r.status,0,r.stderr);
  assert.deepEqual(r.stdout.trim().split(/\r?\n/),['20261228|20261224|False|False','20261228|20261224|False|True','20261228|20261228|True|False','20261228||False|False']);
});

test('P8 the files come back complete, also from a split folder, with long names, and a part that fails goes the slow way',{timeout:120000},async t=>{
  const s=pc(t),key=randomBytes(32),long='d'.repeat(60),put=(n,d)=>{const f='\\\\?\\'+s.p('N',...n.split('/'));fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,d);fs.utimesSync(f,1e9,1e9);};
  const files={'root.txt':'1','data/loose [1].txt':'2','data/bots/7/a b.txt':'3','data/bots/top.txt':'4','data/other/\u00e4\u00f6 & (x).txt':'5','.git/HEAD':'6','data/50% off/in.txt':'7',['data/hermes/'+Array(6).fill(long).join('/')+'/deep.txt']:'8','data/bots/broken/x.txt':'9','data/bots/8/\u754c [1] \ud83d\ude00/\u4e16.txt':'10','data/bots/8/plain.txt':'11'};
  for(const [n,d] of Object.entries(files))put(n,d);fs.mkdirSync(s.p('N/data/bots/7/empty'));put('../one.json','{}');put('../two.json','{}');
  const store=openRestic({exe,repo:s.p('repo'),key,cacheDir:s.p('cache')});await store.open();const snap=await store.backup({paths:[s.p('N'),s.p('one.json')]});
  const script=path.join(ROOT,'restore','Restore-Nimbus.ps1'),info={paths:[s.p('N'),s.p('one.json')],singleFiles:[s.p('one.json')],setup:{nimbus:s.p('N')}};
  // A file is open while its part comes back, so the first way fails for it.
  const code=`$ErrorActionPreference='Stop';$a=[Management.Automation.Language.Parser]::ParseFile($env:S,[ref]$null,[ref]$null);foreach($n in 'Restore-Files','ConvertTo-StorePath'){. ([scriptblock]::Create($a.Find({param($x)$x -is [Management.Automation.Language.FunctionDefinitionAst] -and $x.Name -eq $n},$true).Extent.Text))}
[Console]::OutputEncoding=New-Object Text.UTF8Encoding $false;function Say([string]$t,[string]$c){Write-Host $t};function Get-Place([string]$p){return $p.Replace($env:R,$env:R+'\\PC2')};$info=$env:I|ConvertFrom-Json;$run=@{files=$env:F};$restic=$env:X;$log=$env:R+'\\log.txt';$problems=New-Object Collections.Generic.List[string]
$place=Get-Place ($info.setup.nimbus+'\\data\\bots\\broken');New-Item -ItemType Directory $place -Force|Out-Null;New-Item -ItemType Directory ($place+'\\x.txt') -Force|Out-Null;Set-Content ($place+'\\x.txt\\in the way') 1
$slow=@(Restore-Files);'RESULT '+(@{names=@($slow|?{$_.names}|%{$_.names.Count});slow=@($slow|?{-not $_.names}|%{$_.target});problems=@($problems)}|ConvertTo-Json -Compress)`;
  const r=spawnSync('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-Command',code],{encoding:'utf8',windowsHide:true,env:{...process.env,S:script,R:fs.realpathSync.native(s.p('.')),I:JSON.stringify(info),F:snap.id,X:exe,RESTIC_PASSWORD:key.toString('base64'),RESTIC_REPOSITORY:s.p('repo'),RESTIC_CACHE_DIR:s.p('cache')}});
  assert.equal(r.status,0,r.stdout+r.stderr);const out=JSON.parse(r.stdout.split('RESULT ')[1]);
  assert.deepEqual(out.slow.map(x=>path.basename(x)).sort(),['50% off','broken']);assert.deepEqual(out.names,[1],'only the names that tar cannot write are done again');
  for(const [n,d] of Object.entries(files)){if(n.includes('broken'))continue;const f='\\\\?\\'+s.p('PC2','N',...n.split('/'));assert.equal(fs.readFileSync(f,'utf8'),d,n);assert.equal(fs.statSync(f).mtimeMs,1e12,n);}
  assert.ok(fs.existsSync(s.p('PC2/N/data/bots/7/empty')));assert.ok(fs.existsSync(s.p('PC2/one.json')));assert.equal(fs.existsSync(s.p('PC2/two.json')),false);
  assert.ok(out.problems.some(x=>x.includes('broken'))||fs.readFileSync(s.p('PC2/N/data/bots/broken/x.txt'),'utf8')==='9','what does not come back is told');
});
