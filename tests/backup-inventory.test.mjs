// What belongs in a complete backup, and the check that nothing is forgotten.
import nodeTest from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath,pathToFileURL} from 'node:url';
const ROOT=fileURLToPath(new URL('..',import.meta.url));
const M=await import(pathToFileURL(path.join(ROOT,'runtime','backup-inventory.mjs')).href);
const test=process.platform==='win32'?nodeTest:nodeTest.skip;
const has=(list,p)=>list.some(x=>(x.path||x).toLowerCase()===path.win32.normalize(p).toLowerCase());
function setup(t){const root=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'nimbus-inv-')));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const put=(n,d='x')=>{const f=path.join(root,n);fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,d);return f;};
  put('N/server.js');put('L/tool/run.py');put('py/python.exe');put('other/helper.exe');put('N/data/backups/old.nbak');const venv=put('L/venv/Scripts/python.exe');put('L/venv/pyvenv.cfg','home = '+path.join(root,'py')+'\nversion = 3.12\n');
  const script=put('L/start.ps1',`# starts it\n& "${path.join(root,'other','helper.exe')}" --go\n# see ${path.join(root,'not','there.txt')}`);
  const config=put('N/nimbus.config.json',JSON.stringify({python:venv,mcpServers:{a:{command:venv,args:[path.join(root,'L/tool/run.py')]}},url:'http://127.0.0.1:1/x'}));
  const windows={tasks:[{name:'Start',xml:`<Task xmlns="http://schemas.microsoft.com/x"><Actions><Exec><Command>powershell.exe</Command><Arguments>-File &quot;${script}&quot; -Quiet</Arguments></Exec></Actions></Task>`}],services:[{name:'S',command:`"${path.join(root,'N/server.js')}" run`}],firewall:[],userPath:'',machinePath:''};
  const folders=[{name:'nimbus',path:path.join(root,'N'),required:true},{name:'lumos',path:path.join(root,'L'),required:true}];return {root,put,config,windows,folders,p:(...x)=>path.join(root,...x)};}

test('B1 paths are found in JSON, XML and command lines, whole and without options',()=>{
  const f=M.pathsIn;assert.deepEqual(f('{"a":"C:\\\\Program Files (x86)\\\\cf\\\\cf.exe","b":"F:/Nimbus/data"}'),['C:\\Program Files (x86)\\cf\\cf.exe','F:\\Nimbus\\data']);
  assert.deepEqual(f('"C:\\Program Files (x86)\\cloudflared\\cloudflared.exe" tunnel run --token-file C:\\ProgramData\\cloudflared\\token'),['C:\\Program Files (x86)\\cloudflared\\cloudflared.exe','C:\\ProgramData\\cloudflared\\token']);
  assert.deepEqual(f('-File &quot;C:\\A b\\x.ps1&quot; -Quiet'),['C:\\A b\\x.ps1']);assert.deepEqual(f('C:\\A b\\x.exe --flag D:\\y\\'),['C:\\A b\\x.exe','D:\\y']);
  assert.deepEqual(f('http://127.0.0.1:8787/x https://a.b/c s://x'),[]);assert.deepEqual(f('C:\\x\\Y c:/X/y'),['C:\\x\\Y'],'the same path is listed once');
});
test('B2 the folder list covers Nimbus, Lumos, the programs, the sign-ins and the settings',()=>{
  const l=M.defaultFolders({home:'C:\\Users\\J K',nimbus:'F:\\Nimbus',lumos:'F:\\Projects\\Lumos'});
  for(const p of ['F:\\Nimbus','F:\\Projects\\Lumos','C:\\Program Files\\nodejs','C:\\Users\\J K\\AppData\\Local\\Programs\\Python\\Python312','C:\\Program Files\\Git','C:\\Program Files\\GitHub CLI','C:\\FFMPEG','C:\\Program Files (x86)\\cloudflared','C:\\ProgramData\\cloudflared','C:\\Program Files\\Lumos Hermes Backend','C:\\Users\\J K\\AppData\\Local\\Programs\\Nimbus','C:\\Users\\J K\\.codex','C:\\Users\\J K\\AppData\\Local\\Programs\\OpenAI','C:\\Users\\J K\\.claude','C:\\Users\\J K\\.claude.json','C:\\Users\\J K\\.local','C:\\Users\\J K\\.ssh','C:\\Users\\J K\\.gitconfig','C:\\Users\\J K\\AppData\\Roaming\\GitHub CLI','C:\\Users\\J K\\AppData\\Roaming\\npm','C:\\Users\\J K\\AppData\\Roaming\\Python','C:\\Users\\J K\\AppData\\Local\\ms-playwright','C:\\Users\\J K\\AppData\\Local\\hermes','C:\\Users\\J K\\.unsloth','C:\\Users\\J K\\AppData\\Local\\Nimbus','C:\\Users\\J K\\AppData\\Local\\OpenHumanPilot'])assert.ok(has(l,p),p);
  assert.equal(new Set(l.map(x=>x.name)).size,l.length,'names are unique');assert.deepEqual(l.filter(x=>x.required).map(x=>x.name).sort(),['claude','codex','lumos','nimbus','node','python']);
  const out=M.defaultLeftOut({home:'C:\\Users\\J K',nimbus:'F:\\Nimbus'});for(const p of ['F:\\Nimbus\\data\\backups','F:\\Nimbus\\data\\backup-stage','F:\\Nimbus\\data\\backup-cache'])assert.ok(has(out,p),p);
});
test('B8 a folder that the backup settings leave out does not count as used',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'nimbus-inv-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const config=path.join(root,'c.json');fs.writeFileSync(config,JSON.stringify({tool:'C:\\used\\x.exe',backup:{leftOut:['C:\\big\\originals']}}));
  assert.deepEqual(M.collectReferences({configFile:config,windows:{}}).map(r=>r.path),['C:\\used\\x.exe']);
});
test('B9 a whole folder of the list can be left out',t=>{
  const root=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'nimbus-inv-')));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));for(const n of ['a','b'])fs.mkdirSync(path.join(root,n));const folders=['a','b'].map(n=>({name:n,path:path.join(root,n)}));
  assert.deepEqual(M.wholeSetup({folders,leftOut:[path.join(root,'b')],references:[]}).paths,[path.join(root,'a')]);assert.equal(M.wholeSetup({folders,leftOut:[],references:[]}).paths.length,2);
});
test('B7 a path behind an option, inside quotes or after a lone quote is found; an unreadable database is an error',t=>{
  const f=M.pathsIn;assert.deepEqual(f('["--userDataDir=F:\\\\Data\\\\my profile","C:\\\\a b\\\\c.exe"]'),['F:\\Data\\my profile','C:\\a b\\c.exe']);assert.deepEqual(f('it"s in C:\\x\\y.txt'),['C:\\x\\y.txt']);assert.deepEqual(f('"C:\\a\\b.exe C:\\c\\d.txt"'),['C:\\a\\b.exe','C:\\c\\d.txt']);
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'nimbus-inv-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:200}));const config=path.join(root,'c.json'),db=path.join(root,'n.db');fs.writeFileSync(config,'{}');fs.writeFileSync(db,'this is not a database at all, only text that is long enough to be read as one');assert.throws(()=>M.collectReferences({configFile:config,dbFile:db,windows:{tasks:[],services:[]}}),/database/i);
});
test('B3 references are followed through settings, tasks, services, scripts and Python environments',t=>{
  const s=setup(t),db=s.p('N/data/nimbus.db'),d=new DatabaseSync(db);d.exec('CREATE TABLE settings(key TEXT,value TEXT);CREATE TABLE plugins(id INTEGER,name TEXT,command TEXT,secrets TEXT)');s.put('plug/p.exe');s.put('hidden/h.exe');
  d.prepare('INSERT INTO settings VALUES(?,?)').run('backup_last',s.p('hidden','h.exe'));d.prepare('INSERT INTO settings VALUES(?,?)').run('note','see '+s.p('gone','x.exe'));d.prepare('INSERT INTO plugins VALUES(1,?,?,?)').run('Plug',s.p('plug','p.exe'),s.p('hidden','h.exe'));d.close();
  const r=M.collectReferences({configFile:s.config,dbFile:db,windows:s.windows}),from=p=>r.find(x=>x.path.toLowerCase()===p.toLowerCase())?.from.join('|')||'';
  assert.match(from(s.p('L','tool','run.py')),/settings file/);assert.match(from(s.p('py')),/pyvenv\.cfg/i);assert.match(from(s.p('L','start.ps1')),/task Start/);assert.match(from(s.p('other','helper.exe')),/start\.ps1/i,'a path inside a script');
  assert.match(from(s.p('N','server.js')),/service S/);assert.match(from(s.p('plug','p.exe')),/connector Plug/);assert.equal(has(r,s.p('hidden','h.exe')),false,'secrets and old backup results are not searched');assert.equal(has(r,s.p('not','there.txt')),false);assert.equal(has(r,s.p('gone','x.exe')),false,'free text counts only when the file exists');
});
test('B4 everything outside the backup is named, with its source; links are judged by their real place',t=>{
  const s=setup(t);fs.symlinkSync(s.p('L'),s.p('shortcut'),'junction');const refs=M.collectReferences({configFile:s.config,windows:s.windows});refs.push({path:s.p('shortcut','tool','run.py'),from:['x']},{path:s.p('N','data','backups','old.nbak'),from:['y']},{path:'C:\\Windows\\System32\\cmd.exe',from:['z']},{path:s.p('lost.exe'),from:['settings file']});
  const u=M.findUncovered({references:refs,folders:s.folders,leftOut:[s.p('N','data','backups')]}),names=u.uncovered.map(x=>path.relative(s.root,x.path)).sort();
  assert.deepEqual(names,['N\\data\\backups\\old.nbak','other\\helper.exe','py']);assert.ok(u.uncovered.every(x=>x.from.length&&x.reason));assert.deepEqual(u.missing.map(x=>path.basename(x.path)),['lost.exe']);assert.deepEqual(u.requiredMissing,[]);
  const ok=M.findUncovered({references:refs.filter(r=>!/old\.nbak|lost/.test(r.path)),folders:[...s.folders,{name:'py',path:s.p('py')},{name:'o',path:s.p('other')}]});assert.deepEqual(ok.uncovered,[]);
  assert.deepEqual(M.findUncovered({references:[],folders:[...s.folders,{name:'g',path:s.p('gone'),required:true},{name:'h',path:s.p('gone2')}]}).requiredMissing,[s.p('gone')]);
});
test('B4b a file that Nimbus may not read is named; for a part that Nimbus does not need it is only a remark',{skip:process.platform!=='win32'},t=>{
  const s=setup(t),f=s.put('L/token','secret'),references=[{path:f,from:['service S']}];execFileSync('icacls',[f,'/deny','*S-1-1-0:(R)'],{stdio:'ignore',windowsHide:true});try{
  const u=M.findUncovered({references,folders:s.folders});assert.deepEqual(u.missing,[]);assert.equal(u.uncovered.length,1);assert.match(u.uncovered[0].reason,/may not be read/);
  assert.deepEqual(u.notNeeded,[]);const o=M.findUncovered({references,folders:s.folders,optional:[s.p('L').toUpperCase()]});assert.deepEqual(o.uncovered,[]);assert.deepEqual(o.notNeeded.map(x=>x.path),[f]);
  }finally{execFileSync('icacls',[f,'/remove:d','*S-1-1-0'],{stdio:'ignore',windowsHide:true});}
});
test('B5 the backup list uses real places once, and every link on the way is listed so it can be made again',t=>{
  const s=setup(t);fs.mkdirSync(s.p('docs'));fs.symlinkSync(s.p('L'),s.p('docs','Pilot'),'junction');fs.symlinkSync(s.p('docs','Pilot'),s.p('second'),'junction');
  const w=M.wholeSetup({folders:[...s.folders,{name:'same',path:s.p('docs','Pilot')},{name:'inner',path:s.p('L','tool')},{name:'gone',path:s.p('gone')}],leftOut:[s.p('N','data','backups')],references:[{path:s.p('second','tool','run.py'),from:['a']}]});
  assert.deepEqual(w.paths,[s.p('N'),s.p('L')]);assert.deepEqual(w.exclude,[s.p('N','data','backups')]);assert.deepEqual(w.links.map(l=>[path.relative(s.root,l.path),l.target]).sort(),[['docs\\Pilot',s.p('L')],['second',s.p('L')]]);
});
test('B6 tasks, services, firewall rules and the search path are read from Windows',{skip:process.platform!=='win32',timeout:60000},async()=>{
  const w=await M.readWindows();assert.ok(w.tasks.some(t=>t.name==='Nimbus'&&/<Exec>/.test(t.xml)&&typeof t.enabled==='boolean'));assert.ok(w.services.some(s=>/^cloudflared$/i.test(s.name)&&/token/.test(s.command)&&s.account&&s.start));assert.equal(w.services.some(s=>/^(Spooler|EventLog)$/i.test(s.name)),false);
  assert.ok(w.firewall.some(r=>/node\.js/i.test(r.name)&&r.direction&&r.action&&r.protocol));assert.ok(w.firewall.length<40,String(w.firewall.length));assert.match(w.machinePath,/system32/i);assert.match(w.scripts.machine,/^[A-Z]\w+$/);assert.match(w.scripts.user,/^[A-Z]\w+$/);assert.equal(typeof w.longPaths,'boolean');assert.ok(Array.isArray(w.startup));const raw={startup:[{hive:'HKCU',name:'Nimbus Desktop',command:'"C:\\a b\\x.exe" --quiet'},{hive:'HKCU',name:'Other',command:'y'}]};assert.deepEqual((await M.readWindows({read:async()=>JSON.stringify(raw)})).startup.map(x=>x.name),['Nimbus Desktop']);assert.ok(M.collectReferences({configFile:'none',windows:{startup:[raw.startup[0]]}}).some(r=>r.path==='C:\\a b\\x.exe'&&/sign-in/.test(r.from[0])));await assert.rejects(M.readWindows({read:async()=>{throw new Error('no access');}}),/no access/);
});
