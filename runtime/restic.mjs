// restic runner: starts the restic program and reads what it prints.
import {spawn,execFile} from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

export function resticPath(windowsPath){
  const m=/^([A-Za-z]):[\\/](.*)$/.exec(String(windowsPath));
  if(!m)throw new Error('resticPath: not a full Windows path: '+windowsPath);
  const rest=m[2].replace(/\\/g,'/').replace(/\/+$/,'');
  return '/'+m[1].toUpperCase()+'/'+rest;
}

export function openRestic({exe,repo,key,cacheDir,host=os.hostname(),args=[],readOnly=false,stallMs=20*60_000,onProgress=()=>{},signal}){
  if(!Buffer.isBuffer(key)||key.length!==32)throw new Error('restic key must be a Buffer of 32 bytes');
  const env={};for(const [k,v] of Object.entries(process.env))if(!/^RESTIC_/i.test(k))env[k]=v;
  env.RESTIC_PASSWORD=key.toString('base64');env.RESTIC_REPOSITORY=repo;env.RESTIC_CACHE_DIR=cacheDir;env.RESTIC_PROGRESS_FPS='2';

  const free=readOnly?['--no-lock']:[];

  function run(resticArgs,{input,phase,ok=[0],binary=false}={}){
    return new Promise((resolve,reject)=>{
      let child;
      try{child=spawn(exe,[...args,...resticArgs],{env,windowsHide:true,cwd:os.tmpdir()});}
      catch(e){return reject(new Error('restic could not be started: '+e.message));}
      // The rest of the PC goes first.
      try{os.setPriority(child.pid,os.constants.priority.PRIORITY_BELOW_NORMAL);}catch{}
      let settled=false,timer=null,abort=null;
      const items=[],errors=[],chunks=[];let lastLine=null,lastStatus=null;
      const fail=(err)=>{if(settled)return;settled=true;if(timer)clearTimeout(timer);if(abort)signal?.removeEventListener('abort',abort);try{child.kill();}catch{}reject(err);};
      const arm=()=>{if(timer)clearTimeout(timer);timer=setTimeout(()=>{
        try{child.kill();}catch{}
        fail(new Error(`restic made no progress for ${Math.round(stallMs/60000)} minutes (${phase})`));
      },stallMs);};
      const changed=(line)=>{if(line!==lastLine){lastLine=line;return true;}return false;};
      const parse=(line)=>{try{return JSON.parse(line);}catch{return line;}};
      if(signal){if(signal.aborted){try{child.kill();}catch{}return fail(signal.reason);}
        abort=()=>{try{child.kill();}catch{}fail(signal.reason);};signal.addEventListener('abort',abort,{once:true});}
      arm();
      child.on('error',e=>fail(new Error('restic could not be started: '+e.message)));
      let buf='';
      const handle=(line)=>{
        if(!line)return;
        if(!changed(line))return;
        const item=parse(line);
        if(item&&item.message_type==='status'){
          // A backup counts what is done, a restore what is restored; while it still looks for files only the total moves.
          const s=item,files=s.files_done??s.files_restored??0,bytes=s.bytes_done??s.bytes_restored??0,now=[files,bytes,s.total_files,s.total_bytes].join();
          if(now!==lastStatus){lastStatus=now;arm();}
          onProgress({phase,files,bytes,totalFiles:s.total_files??0,totalBytes:s.total_bytes??0});
          return;
        }
        const t=/^\[[\d:.]+\]\s*[\d.]+%\s+(\d+)\s*\/\s*(\d+)/.exec(line);
        arm();
        if(t){onProgress({phase,done:Number(t[1]),total:Number(t[2])});return;}
        items.push(item);
      };
      // Decoded as a stream, so a letter of several bytes is never cut in two.
      if(!binary)child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
      child.stdout.on('data',d=>{
        if(binary){chunks.push(d);arm();return;}
        buf+=d;
        const lines=buf.split(/[\n\r]/);buf=lines.pop();
        for(const l of lines)handle(l);
      });
      let ebuf='';
      child.stderr.on('data',d=>{
        ebuf+=d;
        const lines=ebuf.split(/[\n\r]/);ebuf=lines.pop();
        for(const l of lines){if(!l)continue;errors.push(parse(l));}
      });
      child.stdin.on('error',()=>{});
      if(input!==undefined&&input!==null){try{child.stdin.end(input);}catch{}}else{try{child.stdin.end();}catch{}}
      child.on('close',(code)=>{
        if(settled)return;
        if(!binary&&buf)handle(buf);
        if(ebuf.trim())errors.push(parse(ebuf));
        const data=binary?Buffer.concat(chunks):undefined;
        if(ok.includes(code)){settled=true;if(timer)clearTimeout(timer);if(abort)signal?.removeEventListener('abort',abort);return resolve({code,items,errors,data});}
        if(code===12){const e=new Error('Wrong recovery key for this backup folder');e.code=code;e.errors=errors;e.items=items;return fail(e);}
        let msg=errors.find(it=>it?.message_type==='exit_error')?.message;
        if(!msg&&errors.length){const last=errors[errors.length-1];msg=last?.message??String(last);}
        if(!msg)msg=`restic ended with code ${code}`;
        msg=String(msg).replace(/^Fatal:\s*/,'').slice(0,500);
        const e=new Error(msg);e.code=code;e.errors=errors;e.items=items;
        fail(e);
      });
    });
  }

  async function open(){
    try{await run(['cat','config','--no-lock'],{phase:'open'});return {created:false};}
    catch(e){if(e.code!==10)throw e;}
    const parent=path.dirname(repo);
    if(!fs.existsSync(parent))throw new Error(`The backup folder cannot be reached: ${repo}`);
    let entries=[];try{entries=fs.readdirSync(repo);}catch(e){if(e.code!=='ENOENT')throw e;}
    if(entries.length>0)throw new Error(`This folder holds files but no usable backup store, so no new one is made: ${repo}`);
    await run(['init'],{phase:'open'});
    return {created:true};
  }

  const summaryOf=(items)=>{for(const it of items)if(it&&it.message_type==='summary')return it;return null;};

  // parent: a snapshot to compare with. Files that are the same there are not opened. Without it restic looks for one of
  // exactly the same folders, and reads everything again as soon as a folder is added.
  async function backup({paths,exclude=[],tags=[],parent}){
    const a=['backup','--json','--host',host,'--read-concurrency','2','--pack-size','64'];
    for(const t of tags)a.push('--tag',t);
    for(const x of exclude)a.push('--iexclude',x);
    if(parent)a.push('--parent',parent);
    a.push('--',...paths);
    const r=await run(a,{input:undefined,phase:'copy',ok:[0,3]});
    const s=summaryOf(r.items);
    if(!s||!s.snapshot_id)throw new Error('restic backup printed no summary with a snapshot id');
    const unreadable=r.errors.filter(e=>e&&e.message_type==='error').map(e=>({path:e.item,reason:String(e?.error?.message??e?.message??'').slice(0,300)}));
    return {id:s.snapshot_id,files:s.total_files_processed??0,bytes:s.total_bytes_processed??0,newBytes:s.data_added_packed??0,unchanged:s.files_unmodified??0,unreadable};
  }

  async function list({tag}={}){
    const a=['snapshots','--json','--no-lock'];
    if(tag)a.push('--tag',tag);
    const r=await run(a,{phase:'list',binary:true});
    let snaps;try{snaps=JSON.parse(r.data.toString('utf8'));}catch{snaps=[];}
    if(!Array.isArray(snaps))snaps=[];
    return snaps.map(s=>{const sm=s.summary??{};return {id:s.id,time:s.time?new Date(s.time).getTime():0,tags:s.tags??[],repaired:!!s.original,paths:s.paths??[],host:s.hostname??'',files:sm.total_files_processed??0,bytes:sm.total_bytes_processed??0,newBytes:sm.data_added_packed??0};})
      .sort((a,b)=>b.time-a.time);
  }

  // mirror: also removes what the backup does not hold, except the excluded paths.
  async function restore({id,from,target,include=[],exclude=[],mirror=false}){
    const a=['restore',`${id}:${from}`,'--target',target,'--json','--exclude-xattr','*',...free];
    for(const x of exclude)a.push('--iexclude',x);
    if(mirror)a.push('--overwrite','if-changed','--delete');
    for(const i of include)a.push('--include',i);
    const r=await run(a,{phase:'restore'});
    const s=summaryOf(r.items)??{};
    return {files:s.files_restored??0,bytes:s.bytes_restored??0};
  }

  async function saveData({name,data,tags=[]}){
    const a=['backup','--json','--host',host];
    for(const t of tags)a.push('--tag',t);
    a.push('--stdin','--stdin-filename','/'+name);
    const r=await run(a,{input:data,phase:'copy'});
    const s=summaryOf(r.items);
    if(!s||!s.snapshot_id)throw new Error('restic backup printed no summary with a snapshot id');
    return {id:s.snapshot_id};
  }

  async function readData({id,name}){
    const r=await run(['dump',...free,id,'/'+name],{phase:'restore',binary:true});
    return r.data;
  }

  const runsRestic=pid=>new Promise(done=>{
    try{process.kill(pid,0);}catch(e){if(e.code!=='EPERM')return done(false);}
    if(process.platform!=='win32')return done(true);
    execFile('tasklist.exe',['/FI','PID eq '+Number(pid),'/FO','CSV','/NH'],{windowsHide:true},(error,out)=>done(error?true:out.toLowerCase().includes(path.basename(exe).toLowerCase())));
  });

  async function clearDeadLocks(){
    try{await run(['unlock'],{phase:'cleanup'});}catch{}
    const r=await run(['list','locks','--no-lock'],{phase:'cleanup'});
    const ids=r.items.map(x=>typeof x==='string'?x.trim():'').filter(x=>/^[0-9a-f]{64}$/.test(x));
    const dead=[];
    for(const id of ids){
      let info=null;
      try{info=JSON.parse((await run(['cat','lock',id,'--no-lock'],{phase:'cleanup',binary:true})).data.toString('utf8'));}catch{}
      const hostname=info?.hostname??'';
      const pid=info?.pid??0;
      // The number of an ended program is soon given to another one, so only a restic that runs under it counts.
      let isDead=false;
      if(hostname===os.hostname()&&pid)for(let i=0;i<5&&!isDead;i++){if(i)await new Promise(r=>setTimeout(r,1000));isDead=!await runsRestic(pid);}
      if(isDead)dead.push(id);
      else throw new Error(`The backup store is in use by ${hostname||'another computer'}`);
    }
    if(dead.length===0)return 0;
    await run(['unlock','--remove-all'],{phase:'cleanup'});
    return dead.length;
  }

  async function check({part}={}){
    const a=['check'];
    if(part==='all')a.push('--read-data');
    else if(part)a.push('--read-data-subset',part);
    let r;
    try{r=await run(a,{phase:'check'});}
    catch(e){
      if(e.code===1){
        const all=[...e.items,...e.errors];
        const problems=all.filter(x=>{
          const text=typeof x==='string'?x:(x?.message??'');
          return /error|damaged|does not exist|missing|failed/i.test(text);
        }).slice(0,20).map(x=>String(typeof x==='string'?x:(x?.message??JSON.stringify(x))).slice(0,300));
        const packIds=new Set();
        for(const x of all){
          const text=typeof x==='string'?x:(x?.message??'');
          for(const m of text.matchAll(/pack ([0-9a-f]{64})/g))packIds.add(m[1]);
        }
        return {ok:false,problems,brokenPacks:[...packIds]};
      }
      throw e;
    }
    return {ok:true,problems:[],brokenPacks:[]};
  }

  async function repair(packs){
    const existing=packs.filter(id=>{
      const p=path.join(repo,'data',id.slice(0,2),id);
      try{fs.accessSync(p);return true;}catch{return false;}
    });
    if(existing.length>0){
      try{await run(['repair','packs',...existing],{phase:'repair',ok:[0,1]});}catch{}
    }
    await run(['repair','index'],{phase:'repair'});
  }

  // For data that is lost for good: takes it out of the snapshots that name it. restic then names the former snapshot in 'original'.
  async function repairSnapshots(){
    await run(['repair','snapshots','--forget'],{phase:'repair'});
  }

  async function remove(ids){
    if(!ids||ids.length===0)return;
    await run(['forget',...ids],{phase:'cleanup'});
  }

  async function prune(){
    await run(['prune'],{phase:'cleanup'});
  }

  return {open,clearDeadLocks,backup,saveData,readData,list,check,repair,repairSnapshots,restore,remove,prune};
}
