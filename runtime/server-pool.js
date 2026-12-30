import {setTimeout as delay} from 'node:timers/promises';
import fs from 'node:fs';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {restartDrainStatus} from './restart-drain.js';
import {DATA_DIR} from './data-dir.js';

// The installer supplies a fixed, user-owned controller. No model text, paths
// from the config, or request parameters are passed through to a shell.
const run=promisify(execFile);
const controller=path.join(DATA_DIR,'host-tools','server-models','Connect-Jesse-Models.ps1');
export const managedPool=c=>c.local.external===true && c.local.serverIdleMinutes>0;
export const canWakePool=c=>managedPool(c)&&process.platform==='win32'&&fs.existsSync(controller);
async function control(action){
  const exe=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  try {
    await run(exe,['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','RemoteSigned','-File',controller,action==='sleep'?'-SleepModels':'-WakeModels'],{windowsHide:true,timeout:240000});
  }catch{
    throw Object.assign(new Error('Server models could not '+action+'. Check the private connection and server tasks.'),{code:'local_unreachable'});
  }
}

async function healthy(url){
  try{
    const res=await fetch(url,{signal:AbortSignal.timeout(2000),redirect:'error',headers:{connection:'close'}});
    await res.body?.cancel();return res.ok;
  }catch{return false;}
}
export const fastReady=async c=>c.local.fast?.enabled===true&&await healthy('http://127.0.0.1:'+c.local.fast.port+'/health');
async function ready(c){
  const urls=[new URL('/api/health',c.local.baseUrl)];
  if(c.local.fast?.enabled)urls.push('http://127.0.0.1:'+c.local.fast.port+'/health');
  return (await Promise.all(urls.map(healthy))).every(Boolean);
}

// A question to the owner can stay open for days, and the task behind it needs no model until it is
// answered: neither keeps the models awake. `parked` lists those tasks.
export function poolBusy({q,queues,terminals,parked}){
  const snapshot=queues();
  if(Object.values(snapshot).some(s=>s.active||s.queued))return true;
  if(q("SELECT 1 FROM approvals WHERE status='pending' LIMIT 1").get() ||
     q("SELECT 1 FROM runs WHERE status='waiting_tool' LIMIT 1").get() ||
     q("SELECT 1 FROM ob_outbox WHERE state='dispatching' LIMIT 1").get())return true;
  return !restartDrainStatus({q,queues:()=>snapshot,terminals,parked}).ready;
}

// Only inference takes a lease. Settings pages, health probes and catalog
// refreshes never wake the machines or extend their idle time.
export function createPool({now=Date.now,check=ready,command=control}={}){
  let last=now(),leases=0,waking=null,sleeping=null,cold=false,failure=null;
  return {
    // For the settings window: what the server models are doing now, and why the last start failed.
    state:()=>({asleep:cold,waking:!!waking,failure}),
    async acquire(c,signal){
      if(!managedPool(c))return ()=>{};
      signal?.throwIfAborted();
      leases++;
      let held=true;
      const release=()=>{if(held){held=false;leases--;last=now();}};
      try{
        if(sleeping)await sleeping.catch(()=>{});
        signal?.throwIfAborted();
        if(!waking){
          cold=false;
          waking=(async()=>{if(!await check(c))await command('wake');failure=null;})().catch(error=>{failure=error.message;throw error;}).finally(()=>{waking=null;});
        }
        await waking;
        signal?.throwIfAborted();
        return release;
      }catch(error){release();throw error;}
    },
    async tick(c,busy){
      if(!managedPool(c)||cold||sleeping)return;
      if(leases||waking||busy()){last=now();return;}
      if(now()-last<c.local.serverIdleMinutes*60000)return;
      sleeping=command('sleep').then(()=>{cold=true;failure=null;}).finally(()=>{sleeping=null;});
      await sleeping;
    }
  };
}
export const serverPool=createPool();
export function watchPool({config,q,queues,terminals,parked}){
  const timer=setInterval(()=>{
    Promise.resolve().then(()=>serverPool.tick(config(),()=>poolBusy({q,queues,terminals,parked}))).catch(error=>console.warn('Local server idle check:',error.message));
  },30000);
  timer.unref();
  return ()=>clearInterval(timer);
}

export async function catalogWhenReady(c,read,signal,wait=delay){
  if(!managedPool(c))return read(c,{signal});
  const deadline=AbortSignal.timeout(180000);
  const until=signal?AbortSignal.any([signal,deadline]):deadline;
  // Studio's health endpoint starts before the model is visible. Never
  // resubmit a completion, only poll the read-only catalog while starting.
  try{
    for(;;){
      until.throwIfAborted();
      const catalog=await read(c,{signal:until});
      if(!catalog.loadInFlight && catalog.models.some(m=>m.loaded))return catalog;
      await wait(1500,undefined,{signal:until});
    }
  }catch(error){
    signal?.throwIfAborted();
    if(deadline.aborted)throw Object.assign(new Error('Timed out waiting for the server model to load.'),{code:'local_unreachable'});
    throw error;
  }
}
