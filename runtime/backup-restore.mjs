// Backups part E: restoring on this PC. Node built-ins and the three finished files only.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

import {resticPath} from './restic.mjs';
import {listRuns,ODD_NAMES} from './backup-job.mjs';
import {stagePath} from './backup-sources.mjs';

// ---------- Step 1: KEEP and readRun ----------
// These paths belong to the running program and are never touched.
export const KEEP=[
  'data/backups','data/backup-stage','data/backup-cache','data/backup.lock',
  'data/supervisor.lock','data/server.pid','data/stop.request','data/restore-result.json',
  'data/server.stdout.log','data/server.stderr.log','data/tools/restic',
  // Lumos runs beside Nimbus and is not stopped by a restore. Older backups do not hold it here, and a mirror would delete it.
  'data/hermes','data/leftovers',
];

const low=p=>path.resolve(p).toLowerCase();
const inside=(p,folder)=>{const a=low(p),b=low(folder);return a===b||a.startsWith(b.endsWith(path.sep)?b:b+path.sep);};

// A restic pattern: written from root, with /, a / in front, and [ written as [[]].
const pattern=(p,root)=>'/'+path.relative(root,p).split(path.sep).join('/').replaceAll('[','[[]');
// KEEP paths are already written from root; they never go through path.relative.
const keepPattern=k=>'/'+k.replaceAll('[','[[]');

export async function readRun({store,run}){
  const runs=await listRuns(store);
  const found=runs.find(r=>r.run===run);
  if(!found)throw new Error(`This backup does not exist: ${run}`);
  const ids=found.ids??{};
  if(!['info','databases','sign-ins','files'].every(p=>ids[p]))throw new Error(`This backup is not complete: ${run}`);
  let info;
  try{info=JSON.parse((await store.readData({id:ids.info,name:'info.json'})).toString('utf8'));}
  catch{throw new Error(`This backup is not complete: ${run}`);}
  if(info.version!==1)throw new Error(`This backup is not of a known version: ${run}`);
  return {...found,info};
}

// ---------- Step 2: applyRun ----------
export async function applyRun({store,found,root,work,keep=KEEP,onProgress=()=>{}}){
  const {ids,info}=found;
  const abs=root.endsWith(path.sep)?root.slice(0,-1):root;
  const linkPaths=(info.links??[]).map(l=>l.path).filter(p=>inside(p,abs));
  // 1. The files, mirrored: only what differs is written, what the backup does not hold is deleted.
  // Names that Windows programs cannot open are not in the backup and stay as they are.
  const exclude=[...ODD_NAMES,...keep.map(keepPattern),...linkPaths.map(p=>pattern(p,abs)),pattern(work,abs)];
  const files=await store.restore({id:ids.files,from:resticPath(abs),target:abs,exclude,mirror:true});

  // 2. Databases: restore the copies into an empty folder, then move each into place.
  let databases=0;
  const wanted=(info.databases??[]).filter(d=>inside(d.from,abs));
  if(wanted.length){
    await fsp.rm(work,{recursive:true,force:true,maxRetries:5,retryDelay:200});
    await fsp.mkdir(work,{recursive:true});
    await store.restore({id:ids.databases,from:resticPath(stagePath(info.stage,abs)),target:work});
    // Every copy must be there before the first database is touched.
    for(const d of wanted)await fsp.access(path.join(work,path.relative(abs,d.from)));
    for(const d of wanted){
      // The snapshot is restored from stagePath(info.stage,abs), so the copy lies at the same place under work.
      const copy=path.join(work,path.relative(abs,d.from));
      // A leftover -wal beside a new database damages it: an error here must stop the restore.
      for(const s of ['','-wal','-shm','-journal']){
        await fsp.rm(d.from+s,{force:true,maxRetries:10,retryDelay:300});
      }
      await fsp.mkdir(path.dirname(d.from),{recursive:true});
      // Moved, not copied: it lies on the same drive, so this needs no space and is done in one step.
      await fsp.rename(copy,d.from);
      databases++;
    }
    await fsp.rm(work,{recursive:true,force:true,maxRetries:5,retryDelay:200});
  }

  // 3. Links inside root: a junction, made again when nothing is at the path and the target exists.
  let links=0;
  for(const l of info.links??[]){
    if(!inside(l.path,abs))continue;
    if(fs.existsSync(l.path)){links++;continue;} // a working link or folder stays; never delete a real folder
    let targetOk=false;
    try{targetOk=(await fsp.stat(l.target))!==null;}catch{}
    if(targetOk){
      await fsp.rm(l.path,{force:true,maxRetries:10,retryDelay:300}); // a dead link
      await fsp.mkdir(path.dirname(l.path),{recursive:true});
      await fsp.symlink(l.target,l.path,'junction');links++;
    }
  }
  onProgress({phase:'restored',files:files.files??0,databases,links});
  return {files:files.files??0,databases,links};
}

// ---------- Step 3: restoreHere ----------
export async function restoreHere({store,run,root,work,safety,stop,start,keep=KEEP,allowIncomplete=false,onProgress=()=>{}}){
  // 1. Nothing on the PC may change until stop is called.
  const found=await readRun({store,run});
  const abs=root.endsWith(path.sep)?root.slice(0,-1):root;
  if(!(found.info.paths??[]).some(p=>low(p)===low(abs)))throw new Error(`This backup does not hold ${root}`);
  if(found.state!=='good'&&!(allowIncomplete&&found.state==='incomplete'))throw new Error(`This backup never passed its check: ${run}`);

  // 2. The store must be sound before anything is touched.
  onProgress({phase:'check'});
  const check=await store.check();
  if(!check.ok)throw new Error(`The backup store is damaged: ${(check.problems??[])[0]??'unknown problem'}`);

  // 3. A safety backup of the present state, read back like any other run.
  onProgress({phase:'safety backup'});
  const safetyRun=await safety();
  const safetyFound=await readRun({store,run:safetyRun});

  // 4. Stop, restore, start. If it fails, put the state from before back.
  let result=null;
  try{
    onProgress({phase:'stop'});
    await stop();
    onProgress({phase:'restore'});
    const done=await applyRun({store,found,root:abs,work,keep,onProgress});
    onProgress({phase:'start'});
    await start();
    result={ok:true,run,safety:safetyRun,...done};
  }catch(e){
    const first=e?.message??String(e);
    try{
      onProgress({phase:'put back'});
      await stop();
      await applyRun({store,found:safetyFound,root:abs,work,keep,onProgress});
      await start();
      result={ok:false,run,safety:safetyRun,error:first,putBack:true};
    }catch(e2){
      throw new Error(`The restore failed (${first}) and the old state could not be put back completely (${e2?.message??String(e2)}). The state from before is in backup ${safetyRun}.`);
    }
  }
  return result;
}
