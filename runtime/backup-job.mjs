// Backups part D: the nightly job. Node built-ins and the three finished files only.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';

import {resticPath} from './restic.mjs';
import {collectReferences,findLinks,findUncovered,wholeSetup} from './backup-inventory.mjs';
import {scanFolders,copyDatabases,exportSignIns} from './backup-sources.mjs';

const DAY=864e5;
const low=p=>path.resolve(p).toLowerCase();
const samePath=(a,b)=>low(a)===low(b);
const inside=(p,folder)=>samePath(p,folder)||low(p).startsWith(low(folder)+path.sep);
const list5=items=>{const a=[...items].slice(0,5);const s=a.join(', ');return items.length>5?`${s} and ${items.length-5} more`:s;};
const pad=n=>String(n).padStart(2,'0');
const fmtRun=t=>{const d=new Date(t);return `${d.getFullYear()}${pad(d.getMonth()+1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;};

// ---------- Step 1: pure functions ----------
export function backupDue({now,startedAt,lastSuccessAt=0,lastAttemptAt=0}){
  if(startedAt&&now-startedAt<10*60_000)return false;
  if(lastAttemptAt&&now-lastAttemptAt<3600_000)return false;
  const d=new Date(now);d.setHours(3,15,0,0);
  if(d.getTime()>now)d.setDate(d.getDate()-1);
  return lastSuccessAt<d.getTime();
}

export function runsToRemove(runs,{daily=14,weekly=8,monthly=12}={}){
  const good=runs.filter(r=>r.state==='good').sort((a,b)=>b.at-a.at);
  if(good.length===0)return [];
  const newest=good[0].at;
  const keep=new Set([good[0].run]);
  const dayOf=t=>{const d=new Date(t);return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;};
  const weekOf=t=>{const d=new Date(t);d.setDate(d.getDate()-((d.getDay()+6)%7));return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;};
  const monthOf=t=>{const d=new Date(t);return `${d.getFullYear()}-${d.getMonth()}`;};
  const keepLatest=(keyFn,n)=>{const seen=new Set();let c=0;for(const r of good){const k=keyFn(r.at);if(seen.has(k))continue;seen.add(k);if(c++>=n)break;keep.add(r.run);}};
  keepLatest(dayOf,daily);keepLatest(weekOf,weekly);keepLatest(monthOf,monthly);
  const out=[];
  for(const r of runs){
    if(r.state==='good'){
      if(keep.has(r.run))continue;
      if((r.type==='manual'||r.type==='before-restore')&&newest-r.at<14*DAY)continue;
      out.push(r.run);
    }else if(newest-r.at>2*DAY)out.push(r.run);
  }
  return out;
}

// ---------- Step 2: listRuns and removeRuns ----------
export async function listRuns(store){
  const snaps=await store.list();
  const groups=new Map();
  for(const s of snaps){
    const tag=s.tags.find(t=>t.startsWith('run-'));
    if(!tag)continue;
    const name=tag.slice(4);
    if(!groups.has(name))groups.set(name,[]);
    groups.get(name).push(s);
  }
  const partOf=s=>{const t=s.tags.find(x=>['info','sign-ins','databases','files','result'].includes(x));return t??null;};
  const out=[];
  for(const [name,list] of groups){
    const ids={};
    for(const s of list){const part=partOf(s);if(part)ids[part]=s.id;}
    const fileSnap=list.find(s=>partOf(s)==='files');
    const resSnap=list.find(s=>partOf(s)==='result');
    let state='unfinished';
    if(resSnap)state=resSnap.tags.includes('good')?'good':'incomplete';
    // Something of this backup was lost in a damaged store and had to be taken out.
    if(state==='good'&&list.some(s=>s.repaired))state='incomplete';
    const type=list.flatMap(s=>s.tags).find(t=>t.startsWith('type-'))?.slice(5)??'';
    const at=Date.parse(name.slice(0,4)+'-'+name.slice(4,6)+'-'+name.slice(6,8)+'T'+name.slice(9,11)+':'+name.slice(11,13)+':'+name.slice(13,15));
    out.push({run:name,at,type,state,files:fileSnap?.files??0,bytes:fileSnap?.bytes??0,newBytes:list.reduce((n,s)=>n+(s.newBytes??0),0),ids});
  }
  out.sort((a,b)=>b.at-a.at);
  return out;
}

export async function removeRuns(store,names,{prune=true}={}){
  if(!names||names.length===0)return 0;
  const all=await listRuns(store);
  const ids=[];
  // The files first: a run that loses only a part of itself is then never taken for a whole one.
  for(const r of all)if(names.includes(r.run))ids.push(...[r.ids.files,...['databases','sign-ins','info','result'].map(p=>r.ids[p])].filter(Boolean));
  if(ids.length===0)return 0;
  await store.remove(ids);
  if(prune)await store.prune();
  return ids.length;
}

// ---------- Step 3: runBackup ----------
const hashOf=async file=>{const h=createHash('sha256');for await(const b of fs.createReadStream(file))h.update(b);return h.digest('hex');};
const readJson=file=>{try{return JSON.parse(fs.readFileSync(file,'utf8'));}catch{return {};}};
const running=pid=>{try{process.kill(pid,0);return true;}catch(e){return e.code==='EPERM';}};

// One backup at a time. A lock left by a crash does not count: its program is gone or stopped touching it, or the PC
// was started again since (then the same number can belong to another program).
const bootTime=()=>Math.round(Date.now()-os.uptime()*1000);
function takeLock(lockFile){
  if(fs.existsSync(lockFile)){
    const held=readJson(lockFile),sameStart=!held.boot||Math.abs(held.boot-bootTime())<120_000;
    if(sameStart&&running(held.pid)&&Date.now()-fs.statSync(lockFile).mtimeMs<30*60_000)throw new Error('Another backup is running');
    fs.rmSync(lockFile);
  }
  fs.writeFileSync(lockFile,JSON.stringify({pid:process.pid,boot:bootTime()}),{flag:'wx'});
  const beat=setInterval(()=>{try{fs.utimesSync(lockFile,new Date(),new Date());}catch{}},60_000);
  return ()=>{clearInterval(beat);fs.rmSync(lockFile,{force:true});};
}

// Names that end with a space or a dot. Windows programs, restic among them, cannot open or replace them, and
// one of them is enough to make a restore fail. So they are neither saved nor touched by a restore.
export const ODD_NAMES=['* ','*.'];

// Files that could not be read, sorted by what they mean for the backup.
function judgeUnreadable({items,copies,optional}){
  const saved=new Set(copies.flatMap(c=>['','-wal','-shm','-journal'].map(x=>low(c.from+x))));
  const paths=[...new Set(items.filter(u=>!/storing the file again/.test(u.reason)&&!saved.has(low(u.path))&&!optional.some(o=>inside(u.path,o))).map(u=>u.path))];
  const odd=paths.filter(p=>/[ .](\\|$)/.test(p)),held=paths.filter(p=>!odd.includes(p)&&/\.(lock|guard)$/i.test(p));
  return {odd,held,lost:paths.filter(p=>!odd.includes(p)&&!held.includes(p)&&fs.existsSync(p))};
}

// Brings three things back into an empty folder and compares them: the main database, the settings, the sign-ins.
async function tryRestore({store,stage,dbSnap,mainCopy,dbFile,fileSnap,configFile,signSnap,signs}){
  const trial=path.join(stage,'trial'),name=path.basename(dbFile),settings=path.basename(configFile);
  await store.restore({id:dbSnap.id,from:resticPath(path.dirname(mainCopy.to)),target:path.join(trial,'db'),include:['/'+name]});
  if(await hashOf(path.join(trial,'db',name))!==await hashOf(mainCopy.to))throw new Error('The trial restore gave back a different main database');
  await store.restore({id:fileSnap.id,from:resticPath(path.dirname(configFile)),target:path.join(trial,'settings'),include:['/'+settings]});
  JSON.parse(await fsp.readFile(path.join(trial,'settings',settings),'utf8'));
  if(!(await store.readData({id:signSnap.id,name:'sign-ins.json'})).equals(signs.data))throw new Error('The trial restore gave back different sign-ins');
}

export async function runBackup({store,type='manual',setup,configFile,dbFile,folders,leftOut,optional=[],stage,lockFile,
  windows,credentials=async()=>[],programs:findPrograms=async()=>({}),gaps:findGaps=()=>[],prepare=async()=>[],unprotect,rules,onProgress=()=>{},signal,now=Date.now()}){
  const began=Date.now(),problems=[],notes=[],unlock=takeLock(lockFile);
  const clean=()=>fs.rmSync(stage,{recursive:true,force:true,maxRetries:5,retryDelay:200});
  try{
    clean();await fsp.mkdir(stage,{recursive:true});
    // Copies from other computers, so that they are in this backup. Without one the backup goes on, and it is told.
    onProgress({phase:'other computers'});const other=await prepare().catch(e=>[{path:'A copy of another computer: '+e.message,from:''}]);
    const {created}=await store.open();await store.clearDeadLocks();
    const before=await listRuns(store);
    let run=fmtRun(now);while(before.some(r=>r.run===run))run+='x';
    // What the files are compared with: the newest backup, or else the largest snapshot there is.
    const parent=before.find(r=>r.ids.files)?.ids.files??(await store.list()).sort((a,b)=>b.files-a.files)[0]?.id;
    const tags=part=>[part,'run-'+run,'type-'+type];

    // What belongs in it, and whether anything Nimbus uses lies outside.
    const win=await windows(),references=collectReferences({configFile,dbFile,windows:win});
    // What a restore can install again is not saved. If that cannot be found out, it is saved like everything else.
    const prog=await findPrograms().catch(e=>({notes:['All programs are saved in the backup, because '+e.message]}));
    // covers: a restore brings it back although no saved folder holds it, for example the model files.
    const open=findUncovered({references,folders,leftOut,optional:[...optional,...prog.covers??[]]}),whole=wholeSetup({folders,leftOut:[...leftOut,...prog.leftOut??[]],references});
    if(open.requiredMissing.length)problems.push('Missing folders: '+list5(open.requiredMissing));
    if(open.uncovered.length)problems.push('Not in the backup: '+list5(open.uncovered.map(u=>`${u.path} (${u.reason})`)));
    if(open.notNeeded.length)notes.push('Not saved, and not needed for Nimbus: '+list5(open.notNeeded.map(u=>u.path)));

    if(prog.programs?.length)notes.push('Installed again by a restore, not saved: '+prog.programs.map(p=>`${p.name} (${p.version})`).join(', '));
    notes.push(...prog.notes??[]);
    // New things that a restore would not bring back. The backup itself is fine, so it stays a good one; the owner hears of it.
    let gaps=[...other];try{gaps.push(...findGaps({folders,leftOut,programs:prog}));}catch(e){notes.push('New things could not be looked for: '+e.message);}
    gaps.push(...(prog.notes??[]).filter(n=>/would be missing after a restore/.test(n)).map(n=>({path:n,from:''})));

    // Databases in use are copied before the files, so that a copy is never newer than the files around it.
    const scan=await scanFolders({paths:whole.paths,exclude:whole.exclude,changedSince:now-2*DAY,onProgress,signal});
    const wanted=[...(scan.databases.some(f=>samePath(f,dbFile))?[]:[dbFile]),...scan.databases];
    const dbs=await copyDatabases({files:wanted,stage:path.join(stage,'db'),onProgress,signal});
    const mainCopy=dbs.copies.find(c=>samePath(c.from,dbFile));
    if(!mainCopy)throw new Error('The main database could not be copied: '+(dbs.failed.find(f=>samePath(f.path,dbFile))?.reason||'it is no database'));
    if(dbs.failed.length)problems.push('Databases that could not be copied cleanly: '+list5(dbs.failed.map(f=>f.path)));
    const signs=await exportSignIns({files:scan.signIns,dbFile,credentials:await credentials(),...(unprotect?{unprotect}:{})});
    if(signs.locked.length)problems.push('Sign-ins that Windows could not unlock: '+list5(signs.locked));

    // A link can lead through another link outside the saved folders; that one is needed too.
    const via=findLinks(scan.links.map(l=>l.target).filter(Boolean));
    const links=[...new Map([...whole.links,...via,...scan.links].map(l=>[low(l.path),l])).values()];
    const info={version:1,run,type,at:now,computer:os.hostname(),node:process.version,setup,paths:whole.paths,singleFiles:whole.paths.filter(p=>fs.statSync(p).isFile()),
      leftOut:whole.exclude,links,windows:win,stage:path.join(stage,'db'),databases:dbs.copies,uncovered:open.uncovered,optional,programs:prog.programs??[]};
    // Links are made again from the list above; restoring them needs special rights. A bracket is a pattern for restic.
    const saveAll=async()=>{
      const infoSnap=await store.saveData({name:'info.json',data:Buffer.from(JSON.stringify(info)),tags:tags('info')});
      const signSnap=await store.saveData({name:'sign-ins.json',data:signs.data,tags:tags('sign-ins')});
      const dbSnap=await store.backup({paths:[path.join(stage,'db')],tags:tags('databases')});
      const lostCopy=dbSnap.unreadable.find(u=>!/storing the file again/.test(u.reason));
      if(lostCopy)throw new Error('A database copy could not be saved: '+lostCopy.path);
      return {infoSnap,signSnap,dbSnap,fileSnap:await saveFiles()};
    };
    const saveFiles=()=>store.backup({paths:whole.paths,exclude:[...whole.exclude,...ODD_NAMES,...scan.links.map(l=>l.path.replaceAll('[','[[]'))],tags:tags('files'),parent});
    let saved=await saveAll();

    // Check first, and only then call it good. A first backup is read back completely, later ones a fourteenth.
    const part=created||!before.some(r=>r.state==='good')?'all':`${Math.floor(now/DAY)%14+1}/14`;
    let check=await store.check({part});
    if(!check.ok&&check.brokenPacks.length){
      notes.push(`Repaired ${check.brokenPacks.length} damaged parts of the store`);
      await store.repair(check.brokenPacks);
      // What was saved a moment ago may lean on the damaged parts, so everything of this backup is saved again.
      const again=await saveAll();await store.remove(Object.values(saved).map(s=>s.id));saved=again;check=await store.check({part});
      if(!check.ok&&!check.brokenPacks.length){
        // Old versions of files that nobody has any more. Without this step no backup would ever pass its check again.
        await store.repairSnapshots();check=await store.check({part});
        const hurt=(await listRuns(store)).filter(r=>r.run!==run&&r.state==='incomplete'&&before.some(b=>b.run===r.run&&b.state==='good'));
        if(hurt.length)notes.push('These older backups lost files and are not complete any more: '+list5(hurt.map(r=>r.run)));
      }
    }
    const {signSnap,dbSnap,fileSnap}=saved;
    if(!check.ok)throw new Error('The backup did not pass its check: '+check.problems.slice(0,2).join('; '));
    const bad=judgeUnreadable({items:[...scan.unreadable,...signs.unreadable,...fileSnap.unreadable],copies:dbs.copies,optional});
    if(bad.odd.length)notes.push('Names that Windows cannot open, not saved: '+list5(bad.odd));
    if(bad.held.length)notes.push('Lock files in use, not saved: '+list5(bad.held));
    if(bad.lost.length)problems.push('Files that could not be read: '+list5(bad.lost));
    onProgress({phase:'trial',files:0});
    await tryRestore({store,stage,dbSnap,mainCopy,dbFile,fileSnap,configFile,signSnap,signs});

    const result={ok:!problems.length,run,type,at:Date.now(),durationMs:Date.now()-began,files:fileSnap.files,bytes:fileSnap.bytes,newBytes:fileSnap.newBytes+dbSnap.newBytes,
      checked:part,databases:dbs.copies.length,signIns:signs.count,problems,notes,gaps:gaps.slice(0,50),unreadable:bad.lost.slice(0,200)};
    await store.saveData({name:'result.json',data:Buffer.from(JSON.stringify(result)),tags:[...tags('result'),problems.length?'incomplete':'good']});

    // Old backups go only after a good one, and a problem with that never spoils the new backup.
    // Never before a restore: the backup that is about to be restored may be the oldest one.
    result.removed=0;result.cleanupProblem=null;
    if(result.ok&&type!=='before-restore')try{
      const old=runsToRemove(await listRuns(store),rules);
      if(old.length){await removeRuns(store,old);result.removed=old.length;const after=await store.check();if(!after.ok)throw new Error(after.problems[0]);}
    }catch(e){result.cleanupProblem=e.message;}
    return result;
  }finally{try{clean();}catch{}unlock();}
}
