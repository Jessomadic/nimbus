import {serverPool,fastReady} from './server-pool.js';
import {nodeStates} from './nodes.js';
import {commandPurposes} from '../public/step-history.js';
import {reviewAction} from './action-review.js';
import { q, db } from '../db.js';
import { broadcast } from '../events.js';
import { runBot, taskResult, resumeRun, runtimeQueues,toolDevelopment,approvePendingPermissions } from '../runner.js';
import { config } from './config.js';
import { updateRuntimeConfig } from './local-service-config.js';
import { cloudStatus, CodexClient } from './codex.js';
import { claudeStatus, setClaudeToken, claudeBin, claudeEnv } from './claude.js';
import { claudeUsage, forgetUsage } from './claude-usage.js';
import { openaiCatalogTiers } from './plan-models.js';
import { localCatalog, localAvailability } from './local.js';
import { serviceStatuses, localService } from './service-status.js';
import { resources } from './resources.js';
import { browsers } from './tools.js';
import { events, event } from './journal.js';
import { redact, encodeRedacted } from '../redact.js';
import {toolRequestSummary} from './tool-development-view.js';
import {createTaskSubmission,orchestratorStatus} from './orchestrator.js';
import {localKeyStatus,saveLocalKey,removeLocalKey} from './local-key.js';
import {getLumos} from './lumos-registry.js';
import {recentStatusCache} from './recent-status.js';
const lumosState=()=>{try{return getLumos()?.status?.()||null;}catch{return null;}};

export function registerRuntimeRoutes({ route, body, json, reviewAuthority, isAdmin, ownerRequest = () => false, authConfigured = () => false }) {
  const submitTask=createTaskSubmission({db,query:q,runTask:runBot,getTask:taskResult});
  const submission=orchestratorOnly=>async(req,res)=>{try{const result=submitTask(await body(req),{orchestratorOnly});return json(res,result.status,result.body);}catch(error){if(error.statusCode)return json(res,error.statusCode,{error:error.message,code:error.code});throw error;}};
  route('GET','/api/orchestrator',(req,res)=>{try{return json(res,200,orchestratorStatus(q('SELECT id,name,template,parent_bot_id,model,default_model,effort FROM bots ORDER BY id').all(),{lumos:lumosState()}));}catch(error){if(error.statusCode)return json(res,error.statusCode,{error:error.message,code:error.code});throw error;}});
  route('POST','/api/orchestrator/tasks',submission(true));
  route('GET','/api/tool-requests',(req,res,p,url)=>{const runId=url.searchParams.has('runId')?Number(url.searchParams.get('runId')):undefined;if(runId!==undefined&&(!Number.isSafeInteger(runId)||runId<1))return json(res,400,{error:'runId must be a positive task ID'});const result=toolDevelopment.list({runId,limit:50});return json(res,200,{...result,requests:result.requests.map(toolRequestSummary)});});
  route('GET','/api/tool-requests/:id',(req,res,p)=>{const request=toolDevelopment.get(p.id);return json(res,request?200:404,request||{error:'Tool-development request not found'});});
  route('POST','/api/tool-requests/:id/cancel',(req,res,p)=>json(res,200,toolDevelopment.cancel(p.id)));
  route('POST','/api/tool-requests/:id/retry',async(req,res,p)=>json(res,200,await toolDevelopment.retry(p.id,await body(req))));
  route('POST','/api/tool-requests/:id/continue',async(req,res,p)=>json(res,200,await toolDevelopment.continueStage(p.id,await body(req))));
  // Provider status for the settings and team windows. With cold caches Codex takes about a
  // second to start and Unsloth about as long to list its models, and every window waited for
  // both. The windows now get the last answer at once and it is refreshed in the background
  // (one refresh in flight per source). Changing a provider's settings drops the saved answers.
  const lastStatus=recentStatusCache();
  const recentStatus=(key,read)=>lastStatus.get(key,read);
  const forgetStatus=()=>lastStatus.clear();
  route('GET','/api/runtime',async(req,res)=>{
    // The saved answers belong to one pool state, so waking or parking the models reads them again.
    const pool=serverPool.state(),place=config().local?.baseUrl+(config().local?.external?'|'+pool.asleep+pool.waking:'');
    const [cloud,local,hardware,claude,serverProbe]=await Promise.all([recentStatus('cloud',()=>cloudStatus()),recentStatus('local|'+place,()=>localCatalog()),resources(),recentStatus('claude',()=>claudeStatus()),
      config().local.external&&config().local.enabled?recentStatus('server|'+place,async()=>{const c=config(),[availability,fast,nodes]=await Promise.all([localAvailability(c),fastReady(c),nodeStates(c)]);return {availability,fast,nodes};}):null]);
    const c=config();
    // Models on another computer: where they run and whether they are ready or asleep.
    const server=c.local.external?{...localService({c,catalog:local,...serverProbe,pool:serverPool.state()}),name:c.local.serverName||'the model server'}:undefined;
    const live=lumosState();let contact;try{contact=orchestratorStatus(q('SELECT id,name,template,parent_bot_id,model,default_model,effort FROM bots ORDER BY id').all(),{lumos:live});}catch(error){contact={configured:false,error:error.message};}
    json(res,200,{cloud:{ok:cloud.ok,subscription:cloud.subscription,plan:cloud.plan,tiers:openaiCatalogTiers(cloud,config()),models:cloud.models,runtime:cloud.runtime,error:cloud.error},
      claude:{ok:claude.ok,allowedTiers:claude.allowedTiers,excludedTiers:claude.excludedTiers,enabled:claude.enabled,subscription:claude.subscription,mode:claude.mode,plan:claude.plan,tokenAt:claude.tokenAt,limited:claude.limited,models:claude.models,error:claude.error},local,hardware,
      queues:runtimeQueues(),browserGroups:browsers.snapshot(),configuration:{localModel:c.local.model,routerModel:c.routing.routerModel||'shared loaded model',resourceCeiling:c.local.resourceCeiling},server,
      lumos:{connected:!!live?.ready,phase:live?.ready?'Lumos is served by Nimbus over iMessage':(contact.configured?'Orchestrator contact ready; Lumos on Nimbus is '+(live?(live.enabled?'not ready':'disabled'):'not configured'):'Orchestrator setup required; Lumos on Nimbus is '+(live?(live.enabled?'not ready':'disabled'):'not configured')),...(live?{uncertain:live.uncertain,schedulesEnabled:live.schedulesEnabled}:{}),contactConfigured:contact.configured,taskEndpoint:'/api/orchestrator/tasks',orchestrator:contact.orchestrator||null,...(contact.error?{error:contact.error}:{})}});
  });
  // Connection state of every model service, for the settings window.
  route('GET','/api/services/status',async(req,res)=>{
    const c=config();
    const [nodes,catalog,availability,key,fast,openai,claude]=await Promise.all([
      c.local?.enabled?nodeStates(c):[],
      c.local?.enabled?localCatalog(c):null,c.local?.enabled?localAvailability(c,{fresh:true}):null,c.local?.enabled?localKeyStatus().catch(error=>({configured:true,valid:false,message:error.message})):null,c.local?.enabled?fastReady(c):false,
      cloudStatus().catch(error=>({ok:false,error:error.message})),claudeStatus().catch(error=>({ok:false,enabled:true,error:error.message}))]);
    json(res,200,{services:serviceStatuses({c,catalog,availability,key,fast,nodes,pool:serverPool.state(),openai,claude})});
  });
  route('GET','/api/runtime/config',(req,res)=>{const c=config();delete c.mcpServers;json(res,200,c);});
  route('PUT','/api/runtime/config',async(req,res)=>{
    const patch=await body(req);forgetStatus();
    // Paid usage is the owner's decision: the local admin token (readable by agents) and an unauthenticated local caller cannot change billing.
    if(patch&&Object.hasOwn(patch,'billing')&&!ownerRequest(req))return json(res,403,{error:authConfigured()?'Only the signed-in owner can change paid usage':'Configure sign-in before allowing paid usage'});
    if(patch.lumos)throw new Error('Lumos settings are changed by Switch-LumosBackend.ps1 or nimbus.config.json, not this endpoint.');if(patch.mcpServers)throw new Error('Configure MCP definitions in the local configuration file; credentials are not returned through this endpoint.');
    try{const c=await updateRuntimeConfig(patch);approvePendingPermissions();delete c.mcpServers;broadcast('state_changed',{});json(res,200,c);}
    catch(error){const c=config();delete c.mcpServers;json(res,error.statusCode||500,{error:error.message,config:c});}
  });
  // Columns stored after the (often megabyte-sized) checkpoint, such as last_error and source, make
  // SQLite walk each checkpoint's overflow pages: about 50 MB of reads for this list on a cold
  // cache. The list leaves them out; GET /api/runs/:id has them.
  route('GET','/api/tasks',(req,res)=>json(res,200,q('SELECT id,bot_id,thread,status,requested_model,actual_model,route_reason,fallback_reason,backend,input_tokens,output_tokens,started_at,ended_at,parent_run FROM runs ORDER BY id DESC LIMIT 200').all()));
  route('POST','/api/tasks',submission(false));
  route('GET','/api/runs/:id',(req,res,p)=>json(res,200,taskResult(p.id)));
  // Which agent ran each task, for many tasks at once: a long conversation names dozens of them.
  route('GET','/api/run-owners',(req,res,p,url)=>{
    const ids=[...new Set(String(url.searchParams.get('ids')||'').split(',').map(Number).filter(n=>Number.isSafeInteger(n)&&n>0))].slice(0,200);
    const owners={};
    if(ids.length)for(const r of q(`SELECT id,bot_id FROM runs WHERE id IN (${ids.map(()=>'?').join(',')})`).all(...ids))owners[r.id]=r.bot_id;
    json(res,200,owners);
  });
  route('GET','/api/runs/:id/events',(req,res,p,url)=>{
    if (url?.searchParams.get('view') === 'purposes') {
      const calls = q("SELECT id,name,args FROM tool_calls WHERE run_id=? AND name IN ('shell','exec_command')").all(Number(p.id));
      return json(res,200,{purposes:commandPurposes(calls)});
    }
    json(res,200,{events:events(Number(p.id)),tools:q('SELECT * FROM tool_calls WHERE run_id=? ORDER BY started_at,id').all(Number(p.id))});
  });
  route('POST','/api/runs/:id/resume',async(req,res,p)=>json(res,200,{runId:resumeRun(p.id,await body(req))}));
  route('POST','/api/tool-calls/:id/resolve',async(req,res,p)=>{
    if(!await reviewAuthority?.(req,res))return;
    const request=await body(req);
    const authority=await reviewAuthority?.(req,res);
    if(!authority)return;
    try {
      return json(res,200,reviewAction({db,q,authority,id:decodeURIComponent(p.id),request}));
    }catch(e){if(e.statusCode)return json(res,e.statusCode,{error:e.message});throw e;}
  });
  route('GET','/api/browser-groups',(req,res)=>json(res,200,{groups:browsers.snapshot()}));
  route('GET','/api/browser/:owner/:tab/screenshot',async(req,res,p)=>{
    const page=browsers.groups.get(p.owner)?.tabs.get(decodeURIComponent(p.tab));
    if(!page)return json(res,404,{error:'This browser tab is not open in that worker group'});
    const bytes=await page.screenshot();res.writeHead(200,{'content-type':'image/png','cache-control':'no-store'});res.end(bytes);
  });
  // Claude account: a token from `claude setup-token` (DPAPI-protected) or the
  // server's own Claude Code login. The token wins when both exist. The token is
  // never returned by any endpoint.
  // The UI polls this; it shares the 30-second status cache instead of starting a process each time.
  route('GET','/api/claude/status',async(req,res)=>{const s=await claudeStatus(),usage=s.ok&&s.enabled!==false?claudeUsage({bin:claudeBin(config().claude?.bin),env:await claudeEnv()}):null;json(res,200,{ok:s.ok,usage,enabled:s.enabled,mode:s.mode,plan:s.plan,tokenAt:s.tokenAt,limited:s.limited,limitedUntil:s.limitedUntil,models:s.models,allowedTiers:s.allowedTiers,excludedTiers:s.excludedTiers,error:s.error});});
  route('POST','/api/claude/token',async(req,res)=>{forgetStatus();forgetUsage();
    const {token}=await body(req);
    try{await setClaudeToken(token);}catch(error){return json(res,400,{error:error.message});}
    broadcast('state_changed',{});const s=await claudeStatus({fresh:true});json(res,200,{ok:s.ok,mode:s.mode,error:s.error});
  });
  route('DELETE','/api/claude/token',async(req,res)=>{forgetStatus();forgetUsage();await setClaudeToken('');broadcast('state_changed',{});const s=await claudeStatus({fresh:true});json(res,200,{ok:s.ok,mode:s.mode});});
  // Unsloth Studio API key: DPAPI-encrypted file, never returned. Changing it is for the signed-in owner only,
  // so the local admin token (held by agents) cannot swap the key.
  const keyFailure=(res,error)=>json(res,error.statusCode||500,{error:error.statusCode?error.message:'Could not update the Unsloth API key'});
  route('GET','/api/local/key',async(req,res)=>json(res,200,await localKeyStatus()));
  route('POST','/api/local/key',async(req,res)=>{forgetStatus();
    if(isAdmin?.(req))return json(res,403,{error:'Changing the Unsloth API key requires the signed-in owner, not local administration'});
    const input=await body(req,4096);
    try{const s=await saveLocalKey(input.key);broadcast('state_changed',{});json(res,200,s);}catch(error){keyFailure(res,error);}
  });
  route('DELETE','/api/local/key',async(req,res)=>{forgetStatus();
    if(isAdmin?.(req))return json(res,403,{error:'Changing the Unsloth API key requires the signed-in owner, not local administration'});
    try{const s=await removeLocalKey();broadcast('state_changed',{});json(res,200,s);}catch(error){keyFailure(res,error);}
  });
  let login=null;
  route('POST','/api/openai/login',async(req,res)=>{forgetStatus();
    if(login)return json(res,409,{error:'A sign-in is already in progress'});
    const client=login=new CodexClient();
    try{
      await client.initialize();
      const started=await client.request('account/login/start',{type:'chatgpt'});
      client.on('message',msg=>{if(msg.method==='account/login/completed'){broadcast('openai_login',{success:msg.params.success,error:msg.params.error});client.close();login=null;}});
      setTimeout(()=>{if(login===client){client.close();login=null;}},600000).unref();
      json(res,200,{authUrl:started.authUrl,loginId:started.loginId});
    }catch(e){client.close();login=null;throw e;}
  });
}
