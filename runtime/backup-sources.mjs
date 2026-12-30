// Backups part C: clean database copies and sign-ins. Node built-ins only.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {DatabaseSync,backup} from 'node:sqlite';

const SIGNIN_EXT=['.dpapi','.token','.credential'];
const MAGIC=Buffer.from('SQLite format 3\0','latin1');
const MARK=Buffer.from('01000000d08c9ddf','hex');
const BIG_FILE=16*1024*1024;

// ---------- Step 1: scanFolders ----------
async function scanFolders({paths,exclude=[],changedSince=0,onProgress=()=>{},signal}){
  const databases=[],restingDatabases=[],signIns=[],links=[],unreadable=[];
  let folderCount=0,fileCount=0;
  const ex=new Set(exclude.map(p=>path.resolve(p).toLowerCase()));
  let last=0;
  const tick=async()=>{const n=Date.now();if(n-last>=1000){last=n;onProgress({phase:'look',files:fileCount,folders:folderCount});}};
  const isSignin=name=>SIGNIN_EXT.includes(path.extname(name).toLowerCase())||name.toLowerCase()==='local state';
  const newest=async p=>{try{return (await fsp.stat(p)).mtimeMs;}catch{return 0;}};
  // Several folders at a time; the drive answers faster that way.
  async function walk(start){
    const open=[start];let busy=0,wake=[];
    const worker=async()=>{for(;;){if(open.length){busy++;try{await one(open.pop(),open);}finally{busy--;for(const w of wake.splice(0))w();}}else if(!busy)return;else await new Promise(r=>wake.push(r));}};
    await Promise.all(Array.from({length:16},worker));
  }
  async function one(dir,open){
    signal?.throwIfAborted();
    folderCount++;
    let ents;
    try{ents=await fsp.readdir(dir,{withFileTypes:true});}
    catch(e){unreadable.push({path:dir,reason:e.message});return;}
    // The names of the folder tell whether a file has side files, without asking the drive for each one.
    const names=new Set(ents.map(e=>e.name.toLowerCase())),queue=[...ents];
    while(queue.length){
      const batch=queue.splice(0,8);
      await Promise.all(batch.map(async ent=>{
        const full=path.join(dir,ent.name);
        // Nothing below such a name can be opened the usual way; the backup leaves it out, so it is named here.
        if(/[ .]$/.test(ent.name)){unreadable.push({path:full,reason:'Windows cannot open a name that ends with a space or a dot'});return;}
        try{
          if(ent.isSymbolicLink()){
            let target=await fsp.readlink(full);
            target=target.replace(/^\\\\\?\\/, '').replace(/[\\\/]+$/,'');
            links.push({path:full,target});return;
          }
          if(ent.isDirectory()){
            if(!ex.has(path.resolve(full).toLowerCase()))open.push(full);
            return;
          }
          if(!ent.isFile())return;
          if(ex.has(path.resolve(full).toLowerCase()))return;
          fileCount++;
          if(isSignin(ent.name)){signIns.push(full);return;}
          const stem=ent.name.replace(/-(wal|shm|journal)$/i,'');
          if(!/-(wal|shm|journal)$/i.test(ent.name)){
            const base=path.join(dir,stem);
            const wal=base+'-wal',journal=base+'-journal';
            const low=stem.toLowerCase(),[walSt,journalSt]=await Promise.all([wal,journal].map((p,i)=>names.has(low+['-wal','-journal'][i])?fsp.stat(p).catch(()=>null):null));
            const dirty=!!walSt||(!!journalSt&&journalSt.size>0);
            if(dirty){
              const times=await Promise.all([newest(base),newest(wal),newest(base+'-shm'),newest(journal)]);
              const m=Math.max(...times);
              if(m>=changedSince)databases.push(base);else restingDatabases.push(base);
            }
          }
        }catch(e){unreadable.push({path:full,reason:e.message});}
      }));
    }
    await tick();
  }
  for(const p of paths){
    signal?.throwIfAborted();
    const st=await fsp.stat(p); // throws ENOENT when missing
    if(st.isDirectory())await walk(p);
    else{
      fileCount++;
      if(isSignin(path.basename(p)))signIns.push(p);
      else{
        const stem=p.replace(/-(wal|shm|journal)$/i,'');
        const wal=stem+'-wal';
        try{if(await fsp.stat(wal))databases.push(stem);}catch{}
      }
      await tick();
    }
  }
  const cmp=(a,b)=>a<b?-1:a>b?1:0;
  databases.sort(cmp);restingDatabases.sort(cmp);signIns.sort(cmp);
  onProgress({phase:'look',files:fileCount,folders:folderCount});
  return {files:fileCount,folders:folderCount,databases,restingDatabases,signIns,links,unreadable};
}

// ---------- Step 2: stagePath and copyDatabases ----------
function stagePath(stage,file){
  const abs=path.resolve(file); // C:\dir\file
  // mirror layout: stage\C\dir\file - drive letter as its own upper-case segment
  return path.join(path.resolve(stage),abs[0],abs.slice(3));
}

const sleep=ms=>new Promise(r=>setTimeout(r,ms));

async function copyDatabases({files,stage,onProgress=()=>{},signal}){
  const copies=[],failed=[];
  // total size of files and their -wal
  let total=0;
  for(const f of files){
    total+=(await fsp.stat(f).catch(()=>({size:0}))).size;
    total+=(await fsp.stat(f+'-wal').catch(()=>({size:0}))).size;
  }
  await fsp.mkdir(stage,{recursive:true});
  const st=await fsp.statfs(stage);
  const free=Number(st.bsize)*Number(st.bavail);
  if(free<total+2*1024**3)throw new Error('not enough free space at the staging folder');
  for(const [i,f] of files.entries()){
    signal?.throwIfAborted();
    const to=stagePath(stage,f);
    let copy=null;
    try{
      const head=Buffer.alloc(16);
      const fh=await fsp.open(f,'r');
      try{await fh.read(head,0,16,0);}finally{await fh.close();}
      if(!head.equals(MAGIC)){onProgress({phase:'databases',done:i+1,total:files.length});continue;}
      await fsp.mkdir(path.dirname(to),{recursive:true});
      copy=to;
      const walExists=await fsp.stat(f+'-wal').then(()=>true,()=>false);
      const shmExists=await fsp.stat(f+'-shm').then(()=>true,()=>false);
      if(walExists&&!shmExists){
        // nobody has it open: copy both, open only the copy
        await fsp.copyFile(f,to);
        await fsp.copyFile(f+'-wal',to+'-wal');
      }else{
        const db=new DatabaseSync(f,{readOnly:true,timeout:10000});
        try{await backup(db,to,{rate:1000000});}finally{db.close();}
      }
      const c=new DatabaseSync(to);
      try{
        c.exec('PRAGMA wal_checkpoint(TRUNCATE)');
        c.exec('PRAGMA journal_mode=DELETE');
        const r=c.prepare('PRAGMA quick_check(1)').get();
        const v=Object.values(r)[0];
        if(v!=='ok')throw new Error('copy failed quick_check: '+v);
      }finally{c.close();}
      for(const s of ['-wal','-shm','-journal']){try{await fsp.unlink(to+s);}catch{}}
      copies.push({from:f,to});
    }catch(e){
      if(copy){
        for(const s of ['','-wal','-shm','-journal']){try{await fsp.unlink(copy+s);}catch{}}
      }
      failed.push({path:f,reason:e.message});
    }
    onProgress({phase:'databases',done:i+1,total:files.length});
  }
  return {copies,failed};
}

// ---------- Step 3: Windows helpers ----------
function ps(args,stdinText){
  return new Promise((resolve,reject)=>{
    const child=spawn('powershell.exe',['-NoProfile','-NonInteractive','-Command',...args],{windowsHide:true});
    let out='',err='';
    const timer=setTimeout(()=>{child.kill();},600000);
    child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
    child.stdout.on('data',d=>out+=d);
    child.stderr.on('data',d=>err+=d);
    child.on('error',e=>{clearTimeout(timer);reject(new Error('Windows protection failed: '+e.message));});
    child.on('close',code=>{
      clearTimeout(timer);
      if(code!==0)reject(new Error('Windows protection failed: '+(err.trim()||('exit '+code))));
      else resolve(out);
    });
    child.stdin.end(stdinText);
  });
}

const DPAPI_PRELUDE="Add-Type -AssemblyName System.Security;[Console]::InputEncoding=[Text.Encoding]::UTF8;[Console]::OutputEncoding=[Text.Encoding]::UTF8;";

function dpapiBatch(method){
  return async buffers=>{
    if(buffers.length===0)return [];
    const payload=JSON.stringify({items:buffers.map(b=>Buffer.from(b).toString('base64'))});
    const script=DPAPI_PRELUDE+"$o=([Console]::In.ReadToEnd()|ConvertFrom-Json).items;$r=@();foreach($x in $o){try{$b=[Convert]::FromBase64String($x);$y=[System.Security.Cryptography.ProtectedData]::"+method+"($b,$null,'CurrentUser');$r+=[Convert]::ToBase64String($y)}catch{$r+=''}};ConvertTo-Json -Compress @{items=$r}";
    const out=await ps([script],payload);
    const items=JSON.parse(out).items||[];
    return items.map(x=>x===''?null:Buffer.from(x,'base64'));
  };
}
const unprotectMany=dpapiBatch('Unprotect');
const protectMany=dpapiBatch('Protect');

const CRED_NATIVE=`$ErrorActionPreference='Stop';Add-Type -TypeDefinition @'
using System;using System.Collections.Generic;using System.Runtime.InteropServices;
public static class NimbusCred{
[StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]public struct C{public int Flags;public int Type;public string Target;public string Comment;public long Written;public int Size;public IntPtr Blob;public int Persist;public int AttrCount;public IntPtr Attrs;public string Alias;public string User;}
[DllImport("advapi32",CharSet=CharSet.Unicode,SetLastError=true)]static extern bool CredEnumerateW(string f,int fl,out int n,out IntPtr p);
[DllImport("advapi32",CharSet=CharSet.Unicode,SetLastError=true)]static extern bool CredWriteW(ref C c,int fl);
[DllImport("advapi32")]static extern void CredFree(IntPtr p);
public static List<string[]> Read(string rx){var l=new List<string[]>();int n;IntPtr p;if(!CredEnumerateW(null,0,out n,out p))return l;try{for(int i=0;i<n;i++){var c=(C)Marshal.PtrToStructure(Marshal.ReadIntPtr(p,i*IntPtr.Size),typeof(C));if(c.Type!=1||!System.Text.RegularExpressions.Regex.IsMatch(c.Target,rx))continue;var b=new byte[c.Size];if(c.Size>0)Marshal.Copy(c.Blob,b,0,c.Size);l.Add(new[]{c.Target,c.User??"",Convert.ToBase64String(b)});}}finally{CredFree(p);}return l;}
public static void Write(string t,string u,string v){var b=Convert.FromBase64String(v);var h=Marshal.AllocHGlobal(b.Length+1);try{Marshal.Copy(b,0,h,b.Length);var c=new C{Type=1,Target=t,User=u,Size=b.Length,Blob=h,Persist=2};if(!CredWriteW(ref c,0))throw new System.ComponentModel.Win32Exception();}finally{Marshal.FreeHGlobal(h);}}}
'@
`;
const DEFAULT_MATCH='^(git:https://([^/@]+@)?github\\.com|gh:github\\.com:.*)$';

const readCredentials=async match=>{
  const script=CRED_NATIVE+"[Console]::InputEncoding=[Text.Encoding]::UTF8;[Console]::OutputEncoding=[Text.Encoding]::UTF8;$rx=[Console]::In.ReadToEnd();$r=@([NimbusCred]::Read($rx)|ForEach-Object{@{target=$_[0];user=$_[1];value=$_[2]}});ConvertTo-Json -Compress @{items=$r}";
  const out=await ps([script],match??DEFAULT_MATCH);
  return (JSON.parse(out).items||[]).map(x=>({target:x.target,user:x.user,value:x.value}));
};
const writeCredentials=async items=>{
  const script=CRED_NATIVE+"[Console]::InputEncoding=[Text.Encoding]::UTF8;foreach($x in ([Console]::In.ReadToEnd()|ConvertFrom-Json).items){[NimbusCred]::Write($x.target,$x.user,$x.value)}";
  await ps([script],JSON.stringify({items}));
};

// ---------- Step 4: exportSignIns ----------
const isHexText=t=>/^[0-9a-fA-F]+$/.test(t)&&t.length>=MARK.length*2&&t.slice(0,16).toLowerCase()===MARK.toString('hex');
const isB64Text=t=>/^[A-Za-z0-9+/]+={0,2}$/.test(t)&&t.length>=16;

function findForm(text){
  // returns {form, value} for the whole text, or null
  const t=text.trim();
  if(t.startsWith('dpapi:')){const v=t.slice(6);return isB64Text(v)?{form:'dpapi',value:v}:null;}
  if(isHexText(t))return {form:'hex',value:t};
  if(t.startsWith('AQAAANCMnd8'))return {form:'base64',value:t};
  if(t.startsWith('RFBBUEkB'))return {form:'browser',value:t};
  return null;
}
function walkJson(node,keys,out){
  if(node===null||typeof node!=='object')return;
  for(const [k,v] of Object.entries(node)){
    if(typeof v==='string'){
      const f=findForm(v);
      if(f)out.push({keys:[...keys,k],...f});
    }else walkJson(v,[...keys,k],out);
  }
}

async function exportSignIns({files,dbFile,credentials=[],unprotect=unprotectMany}){
  const found=[]; // {path, at, form, value, bytes?}
  const unreadable=[];
  for(const f of files){
    try{
      const st=await fsp.stat(f);
      if(st.size>=BIG_FILE)continue;
      const buf=await fsp.readFile(f);
      if(buf.subarray(0,MARK.length).equals(MARK)){found.push({path:f,at:null,form:'raw',bytes:buf});continue;}
      const text=buf.toString('utf8');
      const whole=findForm(text);
      if(whole){found.push({path:f,at:null,...whole});continue;}
      try{
        const json=JSON.parse(text),hits=[];
        walkJson(json,[],hits);
        for(const h of hits)found.push({path:f,at:h.keys,form:h.form,value:h.value});
      }catch{}
    }catch(e){unreadable.push({path:f,reason:e.message});}
  }
  // connectors from the plugins table
  let connectors=[];
  try{
    const db=new DatabaseSync(dbFile,{readOnly:true,timeout:10000});
    try{
      const has=db.prepare("SELECT count(*) n FROM sqlite_master WHERE type='table' AND name='plugins'").get().n;
      if(has){
        for(const row of db.prepare('SELECT id, secrets FROM plugins WHERE secrets IS NOT NULL').all()){
          const w=findForm(String(row.secrets));
          if(w)connectors.push({id:row.id,...w});
        }
      }
    }finally{db.close();}
  }catch(error){throw new Error('The connectors in the database could not be read: '+error.message);}
  // unlock everything in ONE call
  // Chrome puts the letters DPAPI in front of what Windows locked.
  const sealedBytes=x=>{const b=x.bytes??Buffer.from(x.value,x.form==='hex'?'hex':'base64');return x.form==='browser'?b.subarray(5):b;};
  const buffers=[...found,...connectors].map(sealedBytes);
  const plain=await unprotect(buffers);
  const locked=[];
  found.forEach((x,i)=>{x.plain=plain[i];if(x.plain===null)locked.push(x.path);});
  connectors.forEach((x,i)=>{x.plain=plain[found.length+i];if(x.plain===null)locked.push('connector '+x.id);});
  const data=Buffer.from(JSON.stringify({
    version:1,
    files:found.filter(x=>x.plain!==null).map(x=>({path:x.path,at:x.at,form:x.form,value:x.plain.toString('base64')})),
    connectors:connectors.filter(x=>x.plain!==null).map(x=>({id:x.id,form:x.form,value:x.plain.toString('base64')})),
    credentials,
  }));
  const count=found.filter(x=>x.plain!==null).length+connectors.filter(x=>x.plain!==null).length+credentials.length;
  return {data,count,locked,unreadable};
}

// ---------- Step 5: importSignIns ----------
function encodeValue(form,buf){
  if(form==='hex')return buf.toString('hex');
  if(form==='browser')return Buffer.concat([Buffer.from('DPAPI'),buf]).toString('base64');
  // text forms keep their wrapper, only the payload is replaced
  if(form==='dpapi')return 'dpapi:'+buf.toString('base64');
  return buf.toString('base64'); // raw, base64
}

function setAtPath(json,keys,form,sealed){
  let node=json;
  for(const k of keys.slice(0,-1))node=node[k];
  node[keys.at(-1)]=encodeValue(form,sealed);
}

async function writeTextFileAtomic(to,text){
  const tmp=to+'.part';
  await fsp.writeFile(tmp,text);
  await fsp.rename(tmp,to);
}

async function importSignIns({data,dbFile,place=p=>p,protect=protectMany,writeCredentials:write=writeCredentials}){
  const bundle=JSON.parse(data.toString('utf8'));
  if(bundle.version!==1)throw new Error('unsupported sign-in backup version '+bundle.version);
  const files=bundle.files||[],connectors=bundle.connectors||[],creds=bundle.credentials||[];
  // lock everything in ONE call BEFORE changing anything
  const buffers=[...files,...connectors].map(x=>Buffer.from(x.value,'base64'));
  const sealed=await protect(buffers);
  if(sealed.some(b=>b===null||b===undefined))throw new Error('Windows could not protect a restored sign-in');
  const fileTargets=files.map((x,i)=>({x,sealed:sealed[i],to:place(x.path)}));
  const missing=[];
  for(const t of fileTargets){
    try{await fsp.stat(t.to);}catch{missing.push(t.to);continue;}
    // One sign-in that cannot be written is named; it does not stop the others.
    try{
    if(t.x.at===null){
      // The whole file is the sign-in, either as plain bytes or as text in one of the known forms.
      await fsp.writeFile(t.to+'.part',t.x.form==='raw'?t.sealed:encodeValue(t.x.form,t.sealed));
      await fsp.rename(t.to+'.part',t.to);
    }else{
      const json=JSON.parse((await fsp.readFile(t.to)).toString('utf8'));
      setAtPath(json,t.x.at,t.x.form,t.sealed);
      await writeTextFileAtomic(t.to,JSON.stringify(json));
    }
    }catch{await fsp.rm(t.to+'.part',{force:true}).catch(()=>{});missing.push(t.to);}
  }
  let connectorCount=0;
  if(connectors.length){
    const db=new DatabaseSync(dbFile);
    try{
      connectors.forEach((c,i)=>{
        db.prepare('UPDATE plugins SET secrets=? WHERE id=?').run(encodeValue(c.form,sealed[files.length+i]),c.id);
        connectorCount++;
      });
    }finally{db.close();}
  }
  if(creds.length)await write(creds);
  return {files:fileTargets.length-missing.length,connectors:connectorCount,credentials:creds.length,missing};
}

export {scanFolders,stagePath,copyDatabases,unprotectMany,protectMany,readCredentials,writeCredentials,exportSignIns,importSignIns};