import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execFileSync } from 'node:child_process';
const SELF=fileURLToPath(import.meta.url);
const ROOT=path.dirname(path.dirname(SELF));
const DATA=path.resolve(process.env.NIMBUS_DATA||path.join(ROOT,'data'));
fs.mkdirSync(DATA,{recursive:true});
const lock=path.join(DATA,'supervisor.lock'),stop=path.join(DATA,'stop.request');
// A pid that is alive is not enough: a lock left by a shutdown or crash keeps its
// pid, and after a reboot Windows may give that pid to an unrelated process.
// Same rule as Start-Nimbus.ps1 -Automatic and Supervision.cs: the lock is live
// only while its pid is a node.exe whose command line runs this supervisor.mjs.
function liveSupervisor(pid){
  if(!Number.isInteger(pid)||pid<=0)return false;
  try{process.kill(pid,0);}catch(e){if(e.code!=='EPERM')return false;}
  try{
    if(process.platform==='win32'){
      const ps=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
      const out=execFileSync(ps,['-NoProfile','-NonInteractive','-Command',
        `$p=Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}';if($p){[Console]::Out.Write($p.Name+[char]10+$p.CommandLine)}`],
        {encoding:'utf8',windowsHide:true,timeout:30000});
      if(!out)return false;
      const [name,...rest]=out.split('\n');
      return name.toLowerCase()==='node.exe'&&rest.join('\n').toLowerCase().includes(SELF.toLowerCase());
    }
    if(process.platform==='linux')return fs.readFileSync(`/proc/${pid}/cmdline`,'utf8').split('\0').includes(SELF);
  }catch(e){if(e.code==='ENOENT')return false;}
  // The process could not be inspected: keep the conservative answer.
  return true;
}
if(fs.existsSync(lock)){
  let old={};try{old=JSON.parse(fs.readFileSync(lock,'utf8'));}catch{}
  if(liveSupervisor(old.pid)){console.log('Nimbus is already supervised.');process.exit(0);}
  fs.unlinkSync(lock);
}
fs.writeFileSync(lock,JSON.stringify({pid:process.pid,root:ROOT}),{flag:'wx'});
let child,stopping=false;
const out=fs.openSync(path.join(DATA,'server.stdout.log'),'a'),err=fs.openSync(path.join(DATA,'server.stderr.log'),'a');
const watcher=setInterval(()=>{if(fs.existsSync(stop))stopping=true;},500);
try{
  let failures=0;
  while(!stopping){
    child=spawn(process.execPath,['--no-warnings','--env-file-if-exists=.env',process.env.NIMBUS_SERVER_SCRIPT||path.join(ROOT,'server.js')],{cwd:ROOT,windowsHide:true,stdio:['ignore',out,err]});
    fs.writeFileSync(path.join(DATA,'server.pid'),String(child.pid));
    const start=Date.now();
    const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});
    // Only an explicit stop request (Stop-Nimbus.ps1 writes it) ends supervision.
    // A clean exit 0, for example POST /api/admin/shutdown, is respawned so Nimbus
    // never stays down until the next scheduled recovery tick.
    if(fs.existsSync(stop))break;
    failures=Date.now()-start>60000?0:failures+1;
    if(failures>=5)throw new Error('Nimbus stopped after five rapid startup failures. See server.stderr.log.');
    await new Promise(r=>setTimeout(r,code===75||code===0?250:Math.min(30000,failures*2000)));
  }
}catch(e){fs.appendFileSync(path.join(DATA,'supervisor.errors.log'),new Date().toISOString()+' '+e.message+'\n');process.exitCode=1;}
finally{clearInterval(watcher);fs.closeSync(out);fs.closeSync(err);if(fs.existsSync(lock))fs.unlinkSync(lock);}
