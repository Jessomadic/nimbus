// The restic runner, tested with the real restic program. Temporary folders only.
import nodeTest from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {execFileSync,spawnSync,spawn} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';
const ROOT=fileURLToPath(new URL('..',import.meta.url));
const file=path.join(ROOT,'runtime','restic.mjs'),{openRestic,resticPath}=await import(pathToFileURL(file).href);
const exe=process.env.RESTIC_EXE||path.join(ROOT,'data','tools','restic','restic.exe');
// These run the real program, which is not part of the repository.
const test=process.platform==='win32'&&fs.existsSync(exe)?nodeTest:nodeTest.skip;
function setup(t,o={}){const root=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'nimbus-restic-')));t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:200}));
  const src=path.join(root,'src'),repo=path.join(root,'net','repo'),key=randomBytes(32);fs.mkdirSync(src);fs.mkdirSync(path.join(root,'net'));const make=(x={})=>openRestic({exe,repo,key,cacheDir:path.join(root,'cache'),...o,...x});
  const put=(n,d)=>{const f=path.join(src,n);fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,d);return f;};return {root,src,repo,key,make,put,r:make()};}
const all=d=>fs.readdirSync(d,{recursive:true,withFileTypes:true}).filter(e=>e.isFile()).map(e=>path.join(e.parentPath,e.name));

test('A1 a new store is made once; it never replaces files that are already there',async t=>{
  const s=setup(t);assert.deepEqual(await s.r.open(),{created:true});assert.deepEqual(await s.r.open(),{created:false});
  await assert.rejects(s.make({key:randomBytes(32)}).open(),/wrong recovery key/i);assert.throws(()=>s.make({key:Buffer.from('short')}),/key/i);
  fs.renameSync(path.join(s.repo,'config'),path.join(s.root,'config'));const n=all(s.repo).length;await assert.rejects(s.r.open(),/no usable backup store/i);assert.equal(all(s.repo).length,n);
  await assert.rejects(s.make({repo:path.join(s.root,'gone','x','repo')}).open(),/cannot be reached/i);
});
test('A2 files come back exactly; a second backup stores only changes; names are not readable in the store',async t=>{
  const s=setup(t);await s.r.open();const big=randomBytes(90*2**20);s.put('big.bin',big);s.put('[a] ünï 名/private-name.txt','secret words');s.put('empty','');
  const seen=[],r=s.make({args:['--limit-upload','40000'],onProgress:p=>seen.push(p)}),one=await r.backup({paths:[s.src],tags:['files','run-1']});
  assert.match(one.id,/^[0-9a-f]{64}$/);assert.equal(one.files,3);assert.deepEqual(one.unreadable,[]);assert.ok(one.newBytes>89*2**20);assert.ok(seen.some(p=>p.phase==='copy'&&Number.isFinite(p.files)&&Number.isFinite(p.bytes)));
  const two=await s.r.backup({paths:[s.src],tags:['files','run-2']});assert.ok(two.newBytes<100000,String(two.newBytes));
  for(const f of all(s.repo))assert.equal(fs.readFileSync(f).includes('private-name'),false,f);
  const out=path.join(s.root,'out'),back=await s.r.restore({id:one.id,from:resticPath(s.src),target:out});assert.ok(back.files>=3);assert.ok(fs.readFileSync(path.join(out,'big.bin')).equals(big));assert.equal(fs.readFileSync(path.join(out,'[a] ünï 名','private-name.txt'),'utf8'),'secret words');assert.ok(fs.existsSync(path.join(out,'empty')));
  const l=await s.r.list({tag:'files'});assert.deepEqual(l.map(x=>x.id),[two.id,one.id]);assert.equal(l[1].files,3);assert.ok(l[1].tags.includes('run-1'));assert.ok(l[0].time>=l[1].time);
});
test('A3 a file that may not be opened is named and does not stop the others; left-out folders stay out',{skip:process.platform!=='win32'},async t=>{
  const s=setup(t);await s.r.open();s.put('ok.txt','fine');s.put('Skip me/x.txt','no');const f=s.put('closed.txt','no');execFileSync('icacls',[f,'/deny','*S-1-1-0:(RD)'],{stdio:'ignore',windowsHide:true});t.after(()=>{try{execFileSync('icacls',[f,'/remove:d','*S-1-1-0'],{stdio:'ignore',windowsHide:true});}catch{}});
  const b=await s.r.backup({paths:[s.src],exclude:[path.join(s.src,'skip ME')],tags:['files']});assert.equal(b.files,1);assert.equal(b.unreadable.length,1);assert.equal(path.basename(b.unreadable[0].path),'closed.txt');assert.match(b.unreadable[0].reason,/denied/i);
});
test('A4 data can be saved from memory and read back, without a file on disk',async t=>{
  const s=setup(t);await s.r.open();const data=Buffer.from(JSON.stringify({a:'ü',b:'x'.repeat(200000)}));const {id}=await s.r.saveData({name:'sign-ins.json',data,tags:['sign-ins','run-1']});
  assert.ok((await s.r.readData({id,name:'sign-ins.json'})).equals(data));assert.equal((await s.r.list({tag:'files'})).length,0);assert.equal((await s.r.list({tag:'sign-ins'})).length,1);
});
test('A5 a killed backup is not counted, its lock is cleared, and the next one continues from it',{timeout:90000},async t=>{
  const s=setup(t);await s.r.open();for(let i=0;i<8;i++)s.put('p'+i,randomBytes(50*2**20));
  const helper=path.join(s.root,'helper.mjs');fs.writeFileSync(helper,`import {openRestic} from ${JSON.stringify(pathToFileURL(file).href)};const r=openRestic({exe:${JSON.stringify(exe)},repo:${JSON.stringify(s.repo)},key:Buffer.from('${s.key.toString('hex')}','hex'),cacheDir:${JSON.stringify(path.join(s.root,'cache'))},args:['--limit-upload','40000']});await r.backup({paths:[${JSON.stringify(s.src)}],tags:['files']});`);
  const packs=()=>all(path.join(s.repo,'data')).length,child=spawn(process.execPath,['--no-warnings',helper],{windowsHide:true,stdio:'ignore'});const gone=new Promise(r=>child.on('exit',r));
  for(let i=0;i<1500&&packs()<2;i++)await new Promise(r=>setTimeout(r,20));spawnSync('taskkill',['/PID',String(child.pid),'/T','/F'],{windowsHide:true});await gone;await new Promise(r=>setTimeout(r,500));
  assert.equal((await s.r.list({tag:'files'})).length,0);await s.r.clearDeadLocks();const b=await s.r.backup({paths:[s.src],tags:['files']});assert.equal(b.files,8);assert.equal((await s.r.check({part:'all'})).ok,true);await s.r.prune();
});
test('A12 with a snapshot to compare with, unchanged files are not read again although a folder was added',{timeout:90000},async t=>{
  const s=setup(t);await s.r.open();for(let i=0;i<30;i++)s.put('one/f'+i,'file '+i);const a=await s.r.backup({paths:[path.join(s.src,'one')],tags:['seed']});for(let i=0;i<5;i++)s.put('two/g'+i,'other '+i);
  const both=[path.join(s.src,'one'),path.join(s.src,'two')],b=await s.r.backup({paths:both,tags:['files']}),c=await s.r.backup({paths:both,tags:['files'],parent:a.id});assert.equal(b.unchanged,0);assert.equal(c.unchanged,30);assert.equal(c.files,35);
});
test('A6 the check finds altered and missing data; repair and a new backup make it whole again',{timeout:90000},async t=>{
  const s=setup(t);await s.r.open();for(let i=0;i<4;i++)s.put('p'+i,randomBytes(40*2**20));await s.r.backup({paths:[s.src],tags:['files']});assert.deepEqual(await s.r.check(),{ok:true,problems:[],brokenPacks:[]});
  const packs=all(path.join(s.repo,'data')).sort((a,b)=>fs.statSync(b).size-fs.statSync(a).size),hit=packs[0];fs.chmodSync(hit,0o600);const h=fs.openSync(hit,'r+');fs.writeSync(h,'XXXX',5000);fs.closeSync(h);
  let c=await s.r.check({part:'all'});assert.equal(c.ok,false);assert.ok(c.problems.length>0);assert.ok(c.brokenPacks.includes(path.basename(hit)));
  await s.r.repair(c.brokenPacks);await s.r.backup({paths:[s.src],tags:['files']});assert.equal((await s.r.check({part:'all'})).ok,true);
  const other=all(path.join(s.repo,'data')).sort((a,b)=>fs.statSync(b).size-fs.statSync(a).size)[0];fs.chmodSync(other,0o600);fs.rmSync(other);c=await s.r.check();assert.equal(c.ok,false);assert.ok(c.brokenPacks.includes(path.basename(other)));
  await s.r.repair(c.brokenPacks);await s.r.backup({paths:[s.src],tags:['files']});assert.equal((await s.r.check({part:'all'})).ok,true);
});
test('A7 single backups can be removed; the store stays whole',async t=>{
  const s=setup(t);await s.r.open();s.put('a','1');for(let i=0;i<3;i++)await s.r.backup({paths:[s.src],tags:['files','run-'+i]});const {id}=await s.r.saveData({name:'x.json',data:Buffer.from('{}'),tags:['sign-ins','run-9']});
  await s.r.remove([]);assert.equal((await s.r.list()).length,4);await s.r.remove([id,(await s.r.list({tag:'run-1'}))[0].id]);assert.deepEqual((await s.r.list()).map(x=>x.tags.find(t=>/^run/.test(t))),['run-2','run-0']);await s.r.prune();assert.equal((await s.r.check()).ok,true);
});
test('A8 only a real standstill stops the program; stopping by hand works; a missing program is explained',{timeout:60000},async t=>{
  const s=setup(t);await s.r.open();s.put('big',randomBytes(60*2**20));
  const slow=['--limit-upload','10000'],stop=new AbortController(),r=s.make({args:slow,signal:stop.signal,onProgress:()=>stop.abort(new Error('stopped by hand'))});await assert.rejects(r.backup({paths:[s.src],tags:['files']}),/stopped by hand/);assert.equal((await s.r.list({tag:'files'})).length,0);
  
  // A stand-in for restic: one keeps moving for longer than the limit, the other repeats the same status for ever.
  const standIn=(name,moves)=>{const js=path.join(s.root,name+'.mjs');fs.writeFileSync(js,`let n=0;setInterval(()=>{n++;console.log(JSON.stringify({message_type:'status',files_done:${moves?'n':'1'},bytes_done:${moves?'n':'1'},total_files:9,seconds_elapsed:n}));if(${moves}&&n===12){console.log(JSON.stringify({message_type:'summary',snapshot_id:'a'.repeat(64),total_files_processed:9,total_bytes_processed:9,data_added_packed:1}));process.exit(0);}},250);`);return s.make({exe:process.execPath,args:[js],stallMs:1500});};
  const t0=Date.now(),b=await standIn('moving',true).backup({paths:[s.src],tags:['files']});assert.equal(b.files,9);assert.ok(Date.now()-t0>2500,'slow work that moves on is not stopped');
  await assert.rejects(standIn('stuck',false).backup({paths:[s.src],tags:['files']}),/no progress/i);
  await assert.rejects(s.make({exe:path.join(s.root,'none.exe')}).open(),/could not be started/i);
});
test('A9 the key is never on the command line or in an error, and foreign RESTIC_ settings have no effect',async t=>{
  const s=setup(t),old=process.env.RESTIC_REPOSITORY;process.env.RESTIC_REPOSITORY=path.join(s.root,'wrong');process.env.RESTIC_PASSWORD='wrong';t.after(()=>{delete process.env.RESTIC_PASSWORD;if(old===undefined)delete process.env.RESTIC_REPOSITORY;else process.env.RESTIC_REPOSITORY=old;});
  await s.r.open();assert.ok(fs.existsSync(path.join(s.repo,'config')));assert.equal(fs.existsSync(path.join(s.root,'wrong')),false);
  const text=s.key.toString('base64');for(const e of [await s.r.restore({id:'0'.repeat(64),from:'/C',target:path.join(s.root,'o')}).catch(e=>e),await s.make({key:randomBytes(32)}).open().catch(e=>e)]){assert.ok(e instanceof Error);assert.equal((e.message+JSON.stringify(e)).includes(text),false);}
  assert.equal(fs.readFileSync(file,'utf8').includes('--password'),false);
  assert.equal(resticPath('F:\\Nimbus\\data'),'/F/Nimbus/data');assert.equal(resticPath('c:/x/'),'/C/x');assert.throws(()=>resticPath('x/y'));
});
test('A10 a long check and a long restore are not stopped, and letters of several bytes stay whole',{timeout:60000},async t=>{
  const s=setup(t),standIn=(name,code)=>{const js=path.join(s.root,name+'.mjs');fs.writeFileSync(js,code);return x=>s.make({exe:process.execPath,args:[js],stallMs:1500,...x});},seen=[],onProgress=p=>seen.push(p);
  const every="let n=0;const say=o=>console.log(typeof o==='string'?o:JSON.stringify(o));const t=setInterval(()=>{n++;";
  const c=standIn('check',every+"say('[1:02:'+String(10+n)+'] '+(n*10)+'.00%  '+n+' / 12 packs');if(n===12)process.exit(0);},250);")({onProgress});assert.equal((await c.check({part:'all'})).ok,true);assert.deepEqual(seen.at(-1),{phase:'check',done:12,total:12});
  const r=standIn('restore',every+"say({message_type:'status',files_restored:n,bytes_restored:n*5,total_files:12,total_bytes:60});if(n===12){say({message_type:'summary',files_restored:12,bytes_restored:60});process.exit(0);}},250);")({onProgress});assert.deepEqual(await r.restore({id:'a',from:'/C',target:s.root}),{files:12,bytes:60});assert.deepEqual(seen.at(-1),{phase:'restore',files:12,bytes:60,totalFiles:12,totalBytes:60});
  const b=standIn('bytes',"const m=Buffer.from(JSON.stringify({message_type:'error',error:{message:'nö'},item:'C:/ü'})),i=m.indexOf(0xc3)+1;process.stderr.write(m.subarray(0,i));setTimeout(()=>{process.stderr.write(m.subarray(i));console.log(JSON.stringify({message_type:'summary',snapshot_id:'x'}));process.exitCode=3;},300);")({});assert.deepEqual((await b.backup({paths:[s.src]})).unreadable,[{path:'C:/ü',reason:'nö'}]);
});
test('A11 only locks of programs that are gone are removed',async t=>{
  const s=setup(t),gone=spawnSync(process.execPath,['-e','0']).pid,make=(host,pid)=>{const js=path.join(s.root,'lock'+pid+'.mjs'),log=js+'.txt';fs.writeFileSync(js,`import fs from 'node:fs';const a=process.argv.slice(2).join(' ');if(a==='unlock --remove-all')fs.writeFileSync(${JSON.stringify(log)},'x');if(a.startsWith('list locks'))console.log('a'.repeat(64));if(a.startsWith('cat lock'))console.log(JSON.stringify({hostname:${JSON.stringify(host)},pid:${pid}},null,2));`);return [s.make({exe:process.execPath,args:[js]}),()=>fs.existsSync(log)];};
  const [dead,cleared]=make(os.hostname(),gone);assert.equal(await dead.clearDeadLocks(),1);assert.equal(cleared(),true);
  const [alive,touched]=make(os.hostname(),process.pid);await assert.rejects(alive.clearDeadLocks(),/in use/);assert.equal(touched(),false);const [other,no]=make('OTHER-PC',gone+1);await assert.rejects(other.clearDeadLocks(),/in use by OTHER-PC/);assert.equal(no(),false);
});
