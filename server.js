import http from 'node:http';
import {superviseBackup,startRestore,takeRestoreResult} from './runtime/backup-supervisor.mjs';
import {backupDue} from './runtime/backup-job.mjs';
import {chatMessageView} from './runtime/chat-activity.js';
import {schedulerHost} from './scheduler-host.mjs';
import {createPrivateSchedulerPort} from './runner.js';
import {composeMemoryRoute} from './runtime/memory-private/server-composition.mjs';
import {configureMemoryWorkers} from './runtime/memory-private/worker-binding.mjs';
import { restartDrainStatus, restartDrainTick } from './runtime/restart-drain.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db, q, parseBot, botDir, writeBotBrief, DATA_DIR, getSetting, setSetting } from './db.js';
import {defaultDisplayGroup,validateDisplayGroup} from './public/agent-groups.js';
import {normalizeSidebarLayout,moveSidebarGroup,normalizeSidebarOrder,moveSidebarKeys} from './public/sidebar-layout.js';
import https from 'node:https';
import os from 'node:os';
import { redact, encodeRedacted } from './redact.js';
import { addClient, broadcast, revokeClients, revalidateClients, eventSequence, helloLine, listen } from './events.js';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { runBot, stopRun, resumeRun, taskResult, runtimeQueues, drainRuntime, addMessage, updateMessage, botStatus, roomMembers, findMentions, markTraceWaiting, recoverRuns,parkedQuestionRuns,startToolDevelopment,configureSuccessorHost,reconcileProjectSuccessorHandoffs,projectSuccessorHandoffs,projectContinuation,projectLifecycleOwnership,toolDevelopment,questionRouter } from './runner.js';
import { config, saveConfig, ROOT } from './runtime/config.js';
import { lumosFolder } from './runtime/lumos-folder.js';
import {BranchHostSnapshot,branchHostApi} from './runtime/branch-host-snapshot.js';
import {configureBranchHost,enqueueCommittedRun,selfRecovery} from './runner.js';
import {compactConversation} from './runtime/compact.js';
import {isLocalSlash,runLocalSlash} from './runtime/slash.js';
import {createLumos} from './runtime/lumos.js';
import {createLumosContext} from './runtime/lumos-provision.mjs';
import {DIRECTORY_PATH as WBA_DIRECTORY, directoryResponse as wbaDirectory, verifyRequest as wbaVerify} from './runtime/web-bot-auth.js';
import {setLumos} from './runtime/lumos-registry.js';
import {createLumosSchedules} from './runtime/lumos-schedules.js';
import {loadLumosRoute} from './runtime/lumos-config.js';
import {insertQueuedRun} from './runtime/run-create.js';
import {claudeQuick} from './runtime/claude-quick.js';
import {discoverSkills} from './runtime/skills.js';
import {localChat} from './runtime/local.js';
import {claudeStatus, claudeTurn, resolveClaudeModel} from './runtime/claude.js';
import {validateWaterfall,customWaterfall,effectiveWaterfall} from './runtime/provider-catalog.js';
import {waterfallStatus} from './runtime/waterfall.js';
import {openaiCatalogTiers} from './runtime/plan-models.js';
import { cloudStatus, CodexClient, codexTurn } from './runtime/codex.js';
import {nodeChat,restNode,mainOn,anyNode} from './runtime/nodes.js';
import {createGraphicsCard} from './runtime/graphics-card.js';
import {resolveCloudModel} from './runtime/model-selection.js';
import {createVoice} from './runtime/voice/index.js';
import {createLife} from './runtime/lumos-self/index.js';
import {createWeb} from './runtime/lumos-self/web.js';
import {createMind} from './runtime/lumos-self/mind.js';
import {createMonitor} from './runtime/lumos-monitor/monitor.mjs';
import {createSpeech} from './runtime/voice/speech.js';
import {createWarm} from './runtime/voice/warm.js';
import {createKnown} from './runtime/voice/known.js';
import {createTurns} from './runtime/voice/turns.js';
import { localCatalog } from './runtime/local.js';
import { resources } from './runtime/resources.js';
import { browsers, connectors, migrateConnectorSecrets, coreTools, maintenance, terminals } from './runtime/tools.js';
import { protect, unprotect, unprotectWindows } from './runtime/credentials.js';
import { events as taskEvents, event as taskEvent } from './runtime/journal.js';
import { registerRuntimeRoutes } from './runtime/http.js';
import { watchPool, serverPool } from './runtime/server-pool.js';
import {createWatchdog,ownChecks} from './runtime/watchdog.js';
import { startLocalService, closeLocalService } from './runtime/local-service.js';
import {validateParentLink} from './runtime/hierarchy.js';
import {isChatKey,chatOwner,threadRow,listThreads,openChats,createThread,changeThread,deleteThread,nameThread,redactTitles} from './runtime/threads.js';
import {changesOf,diffFile,undoFile,tidyCopies,versionsOf,versionBytes,restoreVersion} from './runtime/file-undo.js';
import {readUpload,saveUpload,uploadPath} from './runtime/uploads.js';
import {picturesOn} from './runtime/pictures.js';
import {listFiles,knownFile,sendFile,knowSent,fillLibrary} from './runtime/library.js';
import {addAgent,forgetAgent} from './runtime/project-team.js';
import {readNotes,writeNotes,notesKey,projectFiles,NOTES_MAX} from './runtime/project-context.js';
import {getProject,completeProjects,listProjects,createProject,updateProject,deleteProject,addMembers,removeMember,setBotProject,assertNotProjectLead,assertLeadChangeAllowed} from './runtime/projects.js';
import {resolveOrchestrator} from './runtime/orchestrator.js';
import {directLocal,secureRequest,requestIp,sameOriginRequest} from './runtime/network.js';
import {SessionStore,LoginThrottle} from './runtime/auth.js';
import {PasskeyStore} from './runtime/passkeys.js';
import {registerQuestionRoutes} from './runtime/question-http.js';
import { capabilities } from './runtime/capabilities.js';
import {roleToolCoverage} from './runtime/toolsets/index.js';
import { TEMPLATES, PLUGINS, publicPlugin } from './catalog.js';
import { startScheduler, nextRun, isValidCron } from './scheduler.js';
import { getPlanUsage } from './planusage.js';
import {contextTarget,queueRunContext,queueExplicitRunContext} from './runtime/run-context.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(HERE, 'public');
const PORT = Number(process.env.PORT || 8787);
process.env.PORT = String(PORT);
const HOST = process.env.HOST || '127.0.0.1';
const PASSWORD = process.env.NIMBUS_PASSWORD || (process.env.NIMBUS_PASSWORD_DPAPI ? await unprotect(fs.readFileSync(path.resolve(process.env.NIMBUS_PASSWORD_DPAPI),'utf8')) : '');
const ALLOWED_EMAILS = (process.env.NIMBUS_ALLOWED_EMAILS || '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
const OWNER_USERNAME=(process.env.NIMBUS_USERNAME||'').trim();
const OWNER_MODE=Boolean(OWNER_USERNAME);
const PASSKEY_ORIGIN=process.env.NIMBUS_PUBLIC_ORIGIN||'';
if(OWNER_MODE&&(!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{2,63}$/.test(OWNER_USERNAME)||!PASSWORD||ALLOWED_EMAILS.length))throw new Error('Username mode requires a valid 3–64 character username, a password and no email-account mode');
const WINDOW_BUDGET = Number(process.env.NIMBUS_WINDOW_BUDGET_USD || 0);
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const bootSourceHash = maintenance.inventory().hash;
const startedAt = new Date().toISOString();

await migrateConnectorSecrets();
const stopPoolWatch=watchPool({config,q,queues:runtimeQueues,terminals,parked:parkedQuestionRuns});
await startLocalService().catch(error=>console.error('Local inference not ready at boot:',error.message));
// Recovery is deferred until host grant resolver exists (no handoff queue escape).
startScheduler();

// ---------- approvals ----------
// The rule "Always allow" saves: the exact command, or a prefix pattern of its first words.
function rememberRule(tool, input, kind) {
  if (tool !== 'shell') return tool;
  const cmd = String(input.command || '').trim();
  if (kind !== 'pattern') return `shell(${cmd})`;
  return `shell(${commandPrefix(cmd)}*)`;
}
function commandPrefix(cmd) {
  const words = cmd.split(/\s+/);
  const keep = [];
  for (const w of words) { if (keep.length >= 2 || /^[-'"$|;&><]/.test(w)) break; keep.push(w); }
  return (keep.join(' ') || words[0]) + ' ';
}
// ---------- helpers ----------
const json = (res, code, data) => { res.writeHead(code, { 'content-type': 'application/json','cache-control':'no-store','x-content-type-options':'nosniff' }); res.end(JSON.stringify(data)); };
async function body(req, limit = 2e6) {
  let s = '';
  for await (const c of req) { s += c; if (Buffer.byteLength(s) > limit) throw Object.assign(new Error('Request body is too large'),{statusCode:413}); }
  try{return s ? JSON.parse(s) : {};}catch{throw Object.assign(new Error('Invalid JSON request'),{statusCode:400});}
}
function tailMemory(botId, n = 3) {
  try {
    return fs.readFileSync(path.join(botDir(botId), 'MEMORY.md'), 'utf8').split('\n')
      .map((l) => l.replace(/^[-*]\s*/, '').trim()).filter((l) => l && !l.startsWith('#')).slice(-n);
  } catch { return []; }
}
// One grouped read per state request instead of one per agent: each per-agent read
// scanned the whole runs table, whose rows carry large task checkpoints.
function botViews(rows) {
  const c = config();
  const today = new Map(q("SELECT bot_id, COUNT(*) AS runs, COALESCE(SUM(cost_usd),0) AS cost, COALESCE(SUM(ended_at-started_at),0) AS secs FROM runs WHERE started_at >= unixepoch('now','localtime','start of day','utc') GROUP BY bot_id").all().map((r) => [r.bot_id, { runs: r.runs, cost: r.cost, secs: r.secs }]));
  const queued = new Set(q("SELECT DISTINCT bot_id FROM runs WHERE status='queued'").all().map(r=>r.bot_id));
  const pending = new Set(q("SELECT DISTINCT bot_id FROM approvals WHERE status='pending'").all().map((r) => r.bot_id));
  return rows.map((b) => {
    const live=botStatus.get(b.id);
    const st=live && (live.state!=='queued'||queued.has(b.id)) ? live : {state:'idle',label:'Idle'};
    return { ...b, model_waterfall: customWaterfall(b), waterfall_effective: effectiveWaterfall(b, c), allow_paid_usage: Number(b.allow_paid_usage) === 1, status: pending.has(b.id) ? { state: 'waiting', label: 'Waiting on you' } : st, today: today.get(b.id) || { runs: 0, cost: 0, secs: 0 } };
  });
}

function state(req) {
  const bots = botViews(q('SELECT * FROM bots ORDER BY id').all().map(parseBot));
  // A group chat is active only while a task runs in it, not whenever one of its members works elsewhere.
  const activeThreads = new Set(q("SELECT DISTINCT thread FROM runs WHERE thread LIKE 'room:%' AND status IN ('routing','running','waiting_local','waiting_cloud')").all().map((r) => r.thread));
  const rooms = q('SELECT * FROM rooms ORDER BY id').all().map((r) => ({ ...r, members: roomMembers(r.id).map((m) => m.id), working: activeThreads.has('room:' + r.id) }));
  const approvals = q("SELECT * FROM approvals WHERE status='pending' ORDER BY id").all().map((a) => ({ ...a, input: JSON.parse(a.input || '{}') }));
  const routines = q('SELECT * FROM routines ORDER BY id').all();
  const upNext = routines.filter((r) => r.enabled).map((r) => ({ ...r, next: nextRun(r.cron)?.getTime() }))
    .filter((r) => r.next).sort((a, b) => a.next - b.next).slice(0, 6);
  const learned = bots.flatMap((b) => tailMemory(b.id, 2).map((text) => ({ botId: b.id, text }))).slice(-5);
  const windowCost = q("SELECT COALESCE(SUM(cost_usd),0) AS c FROM runs WHERE started_at >= unixepoch() - 5*3600").get().c;
  const running = q("SELECT COUNT(*) AS n FROM runs WHERE status IN ('routing','running','waiting_local','waiting_cloud','waiting_approval')").get().n;
  // Token usage and task counts; subscription use is not represented as API charges.
  const byBot = q("SELECT bot_id, COUNT(*) AS runs, COALESCE(SUM(input_tokens+output_tokens),0) AS cost FROM runs WHERE started_at >= unixepoch() - 7*86400 GROUP BY bot_id ORDER BY cost DESC").all();
  const last = {};
  for (const m of q(`SELECT m.thread, m.author, m.kind, m.body, m.created_at FROM messages m
      JOIN (SELECT thread, MAX(id) AS id FROM messages WHERE kind IN ('text','error','approval') GROUP BY thread) x ON x.id = m.id`).all()) {
    let text = m.body;
    if (m.kind === 'approval') { try { text = 'Needs approval: ' + JSON.parse(m.body).tool; } catch {} }
    last[m.thread] = { author: m.author, text: String(text).replace(/\s+/g, ' ').slice(0, 120), at: m.created_at };
  }
  const botPlugins = {};
  for (const r of q('SELECT * FROM bot_plugins').all()) (botPlugins[r.bot_id] ||= []).push(r.plugin_id);
  for (const b of bots) b.plugins = botPlugins[b.id] || [];
  const installed = q('SELECT id FROM plugins').all().map((r) => r.id);
  const sideOrder = JSON.parse(getSetting('side_order') || 'null'); // custom sidebar order, or null = most recent first
  return { event_seq: eventSequence(), watch:watchdog.down(), sideOrder, sidebarLayout:readSidebarLayout(), projects:listProjects(), threads:listThreads(), openChats:openChats(), bots, rooms, approvals, routines, upNext, learned, last, installed, user: req?.user || null, computers: false, toolCatalog:coreTools.filter(tool=>!['worker_result','make_image'].includes(tool.function.name)).map(tool=>({name:tool.function.name,description:tool.function.description})),queues: runtimeQueues(), usage: { windowCost, budget: WINDOW_BUDGET, running, byBot } };
}

function postToThread(thread, text, files = [], mode='context') {
  if(!isChatKey(thread))throw Object.assign(new Error('Unknown chat'),{statusCode:400});
  const own=chatOwner(thread),row=threadRow(thread);
  if(thread.startsWith('t:')&&!row)throw Object.assign(new Error('This thread does not exist any more'),{statusCode:404});
  if(own&&isLocalSlash(text)){
    if(files.length)throw Object.assign(new Error('Send slash commands without attachments.'),{statusCode:400});
    const bot=parseBot(q('SELECT * FROM bots WHERE id=?').get(own));
    if(!bot)throw Object.assign(new Error('Unknown worker'),{statusCode:404});
    const message=addMessage(thread,'user','text',text);
    // The reply is posted after the request transaction commits; no model turn starts.
    setImmediate(()=>runLocalSlash(text,{query:q,bot,thread,dataDir:DATA_DIR,settings:config().context,stopRun,
      providerStatus:async()=>{const [openai,claude]=await Promise.all([cloudStatus(),claudeStatus()]);return {openai:{...openai,ok:openai.subscription,tiers:openaiCatalogTiers(openai,config())},claude};}})
      .then(note=>{addMessage(thread,'system','note',note);broadcast('state_changed',{});},
        error=>{try{addMessage(thread,'system','error',error.message);}catch{}}));
    return message;
  }
  if(/^\/compact\s*$/i.test(text)){
    if(files.length)throw Object.assign(new Error('Send /compact without attachments.'),{statusCode:400});
    const result=compactConversation({query:q,botId:own,thread,dataDir:DATA_DIR,settings:config().context});
    const message=addMessage(thread,'user','text',text);
    addMessage(thread,'system','note',result.changed?`Context compacted: ${result.beforeCharacters.toLocaleString()} → ${result.afterCharacters.toLocaleString()} characters. All user instructions remain. Full history and retained checkpoints were archived; exact tool evidence remains retrievable. Archive: ${result.archive}`:'Context already fits the configured budget. No history was removed.');
    return message;
  }
  const msg = addMessage(thread, 'user', 'text', text, null, files);
  if(files.length)knowSent(msg,files,uploadPath);
  if(row){nameThread(thread,msg.body||files[0]?.name);if(row.archived_at)changeThread(row.id,{archived:false});}
  // Attachments are shared host paths available through Nimbus tools.
  if (files.length) text = `${text || 'See the attached files.'}\n\nAttached files (use view_image for pixels; read_file or shell for other formats${picturesOn()&&files.some(f=>/^image\//.test(f.type))?'; make_image changes a picture: from takes its path, then the marked copy if there is one':''}):\n` + files.map((f) => `- ${uploadPath(f)} (${f.type || 'file'}, ${f.size} bytes)`).join('\n');
  const dispatch=(botId,source='user')=>{
    const target=mode==='context'&&contextTarget(botId,thread);
    if(target){
      queueRunContext(target.id,msg.id,text);
      addMessage(thread,'system','note',`Context added to task #${target.id}. It will be read at the next model step; current work continues.`,target.id);
    }else runBot({botId,thread,prompt:text,source,originMessageId:msg.id});
  };
  if (own) {
    dispatch(own);
  } else if (thread.startsWith('room:')) {
    const roomId = Number(thread.slice(5));
    const room = q('SELECT * FROM rooms WHERE id=?').get(roomId);
    const members = roomMembers(roomId);
    let targets = findMentions(text, members);
    if (!targets.length) targets = members.filter((m) => m.id === room.lead_bot_id);
    if (!targets.length && members[0]) targets = [members[0]];
    for (const t of targets) dispatch(t.id,'the user');
  }
  return msg;
}

// ---------- routes ----------
const routes = [];
const route = (method, pattern, fn) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), fn });
registerRuntimeRoutes({route,body,json,isAdmin:req=>adminAuth(req),ownerRequest:req=>ownerRequest(req),authConfigured:()=>AUTH_ON,reviewAuthority:(req,res)=>{
  const url=new URL(req.url,'http://localhost');
  if(!checkAuth(req,res,url))return null;
  if(!sameOriginRequest(req)){json(res,403,{error:'Same origin required'});return null;}
  if(!adminAuth(req)&&!loggedIn(req)){json(res,401,{error:'Authentication required'});return null;}
  return {authenticated:true,principal:adminAuth(req)?'local-admin':req.user?.username||req.user?.email||'local-owner',sameOrigin:true,sourceOwner:bootSourceHash+':'+maintenance.inventory().hash};
}});
const {registerDocumentRoutes}=await import('./runtime/documents.js');
const {workspaceDownload}=await import('./runtime/download-path.js');
registerDocumentRoutes({route,body,json,db});
// Always as a download, never shown: what agents write is not run in the page.
function sendDownload(res,file){
  const name=path.basename(file).replace(/[\x00-\x1f\x7f]/g,'')||'download';
  res.writeHead(200,{'content-type':'application/octet-stream','content-length':fs.statSync(file).size,
    'content-disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(name),
    'cache-control':'no-store','x-content-type-options':'nosniff','content-security-policy':"default-src 'none'; sandbox"});
  const stream=fs.createReadStream(file);stream.on('error',()=>res.destroy());stream.pipe(res);
}
route('GET','/api/bots/:id/download',(req,res,p,url)=>{
  if(!/^\d+$/.test(p.id)||!q('SELECT id FROM bots WHERE id=?').get(p.id))return json(res,404,{error:'not found'});
  const file=workspaceDownload(botDir(Number(p.id)),url.searchParams.get('path')||'');
  if(!file)return json(res,404,{error:'not found'});
  sendDownload(res,file);
});
route('GET','/health',(req,res)=>json(res,200,directLocal(req)?{ok:true,version:'0.2.0',pid:process.pid,startedAt,sourceHash:bootSourceHash,lumosConnected:lumos.status().ready}:{ok:true}));
// Web Bot Auth key directory: the public keys Nimbus's agents sign requests with,
// so a site's Cloudflare can tell them apart from anonymous bots. Public by design;
// the keys (data/webbotauth/keys.json) are never sent, only their public halves.
const WBA_KEYS = path.join(DATA_DIR, 'webbotauth', 'keys.json');
// GET and HEAD (Node sends no body for HEAD), so link checkers and reviewers that
// probe with HEAD get the same status and headers.
for (const method of ['GET', 'HEAD']) route(method, WBA_DIRECTORY.replace(/\./g, '\\.'), (req, res) => {
  let keys = [];
  try { keys = JSON.parse(fs.readFileSync(WBA_KEYS, 'utf8')).keys || []; } catch {}
  const host = String(req.headers.host || '').toLowerCase();
  if (!keys.length || !/^[a-z0-9.-]+(:\d+)?$/.test(host)) return json(res, 404, {error: 'not found'});
  const {body, headers} = wbaDirectory({jwks: keys, authority: host});
  res.writeHead(200, headers); res.end(body);
});
// The public page describing that agent (data/webbotauth/agent.html), which bot
// directories link to. Static HTML; no scripts run on it.
for (const method of ['GET', 'HEAD']) route(method, '/agent', (req, res) => {
  let page;
  try { page = fs.readFileSync(path.join(DATA_DIR, 'webbotauth', 'agent.html')); } catch { return json(res, 404, {error: 'not found'}); }
  res.writeHead(200, {'content-type': 'text/html; charset=utf-8', 'cache-control': 'max-age=3600',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"});
  res.end(page);
});
// Signature self-test for that agent: reports whether this request's Web Bot Auth
// signature arrived intact and verifies against the published keys, plus Cloudflare's
// own verdict when a Cloudflare Transform Rule copies it into x-lumos-cf-bot /
// x-lumos-cf-bot-category. Reports only facts about the request itself.
route('GET', '/agent/check', (req, res) => {
  let keys = [];
  try { keys = JSON.parse(fs.readFileSync(WBA_KEYS, 'utf8')).keys || []; } catch {}
  const host = String(req.headers.host || '').toLowerCase();
  const signature = wbaVerify({headers: req.headers, authority: host, jwks: keys});
  const header = name => { const v = req.headers[name]; return typeof v === 'string' && v ? v.slice(0, 80) : null; };
  json(res, 200, {at: new Date().toISOString(), host, signature,
    cloudflare: {knownBot: header('x-lumos-cf-bot'), category: header('x-lumos-cf-bot-category')}});
});
route('GET','/api/updates',(req,res,p,url)=>json(res,200,maintenance.status(url.searchParams.get('snapshotId')||undefined)));
route('GET','/api/capabilities',(req,res)=>json(res,200,{fullCodexParity:false,capabilities,roleTools:roleToolCoverage(TEMPLATES),tools:coreTools.map(t=>({name:t.function.name,description:t.function.description}))}));
registerQuestionRoutes({route,router:questionRouter,body,json,broadcast,
  authenticate:(req,res)=>{if(!sameOriginRequest(req)){json(res,403,{error:'Question replies require the same origin'});return false;}if(adminAuth(req)||loggedIn(req))return true;json(res,401,{error:'Sign in to answer this question'});return false;},
  rebindOwner:continuationOwner,
  principal:req=>adminAuth(req)?'local-admin':req.user?.username||req.user?.email||'local-owner',
  listPending:()=>q("SELECT id FROM task_questions WHERE status='pending' ORDER BY id").all().map(row=>row.id)
});
route('POST','/api/updates',async(req,res)=>{
  const b=await body(req);
  if(b.action==='snapshot')return json(res,200,maintenance.snapshot());
  if(b.action==='validate')return json(res,200,await maintenance.validate(b.snapshotId));
  if(b.action==='apply')return json(res,202,maintenance.apply(b.snapshotId));
  return json(res,400,{error:'Choose snapshot, validate or apply'});
});
route('POST','/api/admin/shutdown',(req,res)=>{if(!adminAuth(req))return json(res,403,{error:'Local administration required'});json(res,200,{ok:true});setTimeout(()=>shutdown(),100);});
const localTickets=new Map();
route('POST','/api/admin/login-ticket',(req,res)=>{if(!adminAuth(req))return json(res,403,{error:'Local administration required'});if(ACCOUNTS||OWNER_MODE)return json(res,403,{error:'Sign in with the account credentials and required factors'});const ticket=crypto.randomBytes(32).toString('hex');localTickets.set(ticket,Date.now()+60000);json(res,200,{url:`http://127.0.0.1:${PORT}/local-login?ticket=${ticket}`});});
route('GET','/local-login',(req,res,p,url)=>{if(!directLocal(req))return json(res,403,{error:'This sign-in method is local to the Nimbus PC'});const ticket=url.searchParams.get('ticket'),until=localTickets.get(ticket);localTickets.delete(ticket);if(!until||until<Date.now())return json(res,403,{error:'Local sign-in link expired'});res.writeHead(302,{'set-cookie':newSessionCookie(req),location:'/', 'cache-control':'no-store','referrer-policy':'no-referrer'});res.end();});

route('GET', '/api/state', (req, res) => json(res, 200, state(req)));
// A cheap signed-in check for a page whose live stream dropped (401 when signed out).
route('GET', '/api/session', (req, res) => json(res, 200, { ok: true }));

route('GET', '/api/events', (req, res) => {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
  res.write('retry: 3000\n\n' + helloLine());
  const sessionToken=cookieToken(req);
  addClient(res,{sessionToken,authorized:()=>adminAuth(req)||(!AUTH_ON&&directLocal(req))||Boolean(sessions.authenticate(sessionToken,{touch:false}))});
});

route('GET', '/api/threads/:thread/messages', (req, res, p, url) => {
  const before = Number(url.searchParams.get('before') || 1e15);
  const rows = q('SELECT * FROM messages WHERE thread=? AND id<? ORDER BY id DESC LIMIT 80').all(decodeURIComponent(p.thread), before).reverse().map(message=>chatMessageView(q,message));
  res.setHeader('x-nimbus-seq', String(eventSequence()));
  json(res, 200, rows);
});

// ---------- threads: further chats with the same agent (runtime/threads.js) ----------
route('POST','/api/threads',async(req,res)=>{
  const input=await body(req);
  if(Number(input.botId)===config().lumos.botId)return json(res,400,{error:'Lumos has one conversation'});
  const thread=createThread(input.botId,input.title);broadcast('state_changed',{});json(res,201,{key:'t:'+thread.id,thread});
});
route('PATCH','/api/threads/:id',async(req,res,p)=>{const thread=changeThread(p.id,await body(req));broadcast('state_changed',{});json(res,200,{thread});});
route('DELETE','/api/threads/:id',(req,res,p)=>{deleteThread(p.id,{stop:stopRun});broadcast('state_changed',{});json(res,200,{ok:true});});

route('POST','/api/admin/runs/:id/context',async(req,res,p)=>{
  if(!sameOriginRequest(req))return json(res,403,{error:'Same origin required'});
  if(!adminAuth(req))return json(res,403,{error:'Local administration required'});
  json(res,200,queueExplicitRunContext(p.id,await body(req)));
});

route('POST', '/api/threads/:thread/messages', async (req, res, p) => {
  const { text = '', files: ids = [],requestId,mode='context' } = await body(req);
  if(!['context','task'].includes(mode))return json(res,400,{error:'Choose context or task message mode'});
  const files = (Array.isArray(ids) ? ids : []).slice(0, 10).map(readUpload).filter(Boolean);
  if (!String(text).trim() && !files.length) return json(res, 400, { error: 'empty' });
  const thread=decodeURIComponent(p.thread),key=requestId==null?null:String(requestId);
  if(key&&key.length>200)return json(res,400,{error:'requestId is too long'});
  const fingerprint=crypto.createHash('sha256').update(JSON.stringify({thread,text:String(text).trim(),files:files.map(f=>f.id),...(mode==='task'?{mode}: {})})).digest('hex');
  const previous=key&&q('SELECT * FROM message_requests WHERE request_key=?').get(key);
  if(previous){if(previous.fingerprint!==fingerprint)return json(res,409,{error:'requestId was used for different instructions'});return json(res,200,{...q('SELECT * FROM messages WHERE id=?').get(previous.message_id),replayed:true});}
  db.exec('BEGIN IMMEDIATE');let message;
  try{message=postToThread(thread,String(text).trim(),files,mode);if(key)q('INSERT INTO message_requests VALUES (?,?,?)').run(key,fingerprint,message.id);db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}
  json(res,200,message);
});

// ---------- uploads ----------
const MAX_UPLOAD = 20 * 1024 * 1024;
route('POST', '/api/uploads', async (req, res) => {
  const { name, type, data } = await body(req, Math.ceil(MAX_UPLOAD * 1.4) + 1000);
  const buf = Buffer.from(String(data || ''), 'base64');
  if (!buf.length) return json(res, 400, { error: 'Empty file' });
  if (buf.length > MAX_UPLOAD) return json(res, 413, { error: 'Files can be up to 20 MB' });
  const f = saveUpload(name, type, buf);
  json(res, 200, f);
});
const INLINE = /^image\/(png|jpe?g|gif|webp|avif)$|^application\/pdf$/;
route('GET', '/api/files/:id/:name', (req, res, p) => {
  const f = readUpload(p.id);
  if (!f) return json(res, 404, { error: 'not found' });
  // Only safe types open in the browser; anything else (HTML, SVG…) downloads, so it can't run script here.
  const inline = INLINE.test(f.type);
  res.writeHead(200, { 'content-type': inline ? f.type : 'application/octet-stream', 'content-length': f.size, 'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox", 'cache-control': 'no-store',
    'content-disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name)}` });
  fs.createReadStream(uploadPath(f)).pipe(res);
});

// Restart the service once no bot is mid-run (a restart kills running bots, including one that asked for it).
// Windows supervisor restarts on exit code 75 after the worker queue drains.
let restartWait, restartHold;
function requestRestart() {
  if(!maintenance.supervised())throw new Error('Start Nimbus with Start-Nimbus.ps1 before requesting a restart');
  if(restartWait)return;
  let nextSourceCheck=0;
  restartWait = setInterval(() => {
    try {
      // A parked question can keep a stale validation pending indefinitely.
      // Reconcile drift even while busy. Always recheck immediately at drain.
      if(Date.now()>=nextSourceCheck){
        nextSourceCheck=Date.now()+15000;
        maintenance.assertPendingSource();
      }
      restartDrainTick({
        read: () => restartDrainStatus({ q, queues: runtimeQueues, terminals, parked: parkedQuestionRuns }),
        assertSource: () => maintenance.assertPendingSource(),
        hold: counts => {
          const signature = JSON.stringify(counts);
          if (signature !== restartHold) { restartHold = signature; console.info('Restart held:', signature); }
        },
        restart: () => { clearInterval(restartWait); restartWait=null; shutdown(75); }
      });
    } catch(error) {
      clearInterval(restartWait); restartWait=null;
      maintenance.failPending(error.message); console.error('Restart cancelled: drain/source check failed');
    }
  }, 500);
}
maintenance.requestRestart=requestRestart;
route('POST', '/api/admin/restart', (req, res) => {
  requestRestart();json(res, 202, { ok: true, note: 'Nimbus will restart after current tasks finish.' });
});

// Bots
// allow_paid_usage lets an agent spend beyond the subscription. Only the signed-in owner may set it;
// callers other than the owner (the local admin token that scripts and agents can read) are refused.
function cleanBot(b, { owner = false } = {}) {
  const out = {};
  if (b.model_waterfall !== undefined) { let list; try { list = validateWaterfall(b.model_waterfall); } catch (error) { throw Object.assign(error, { statusCode: 400 }); } out.model_waterfall = list ? JSON.stringify(list) : null; }
  if (b.allow_paid_usage !== undefined) {
    if (!owner) throw Object.assign(new Error(AUTH_ON ? 'Only the signed-in owner can change paid usage' : 'Configure sign-in before allowing paid usage'), { statusCode: 403 });
    if (![true, false, 0, 1].includes(b.allow_paid_usage)) throw new Error('allow_paid_usage must be true or false');
    out.allow_paid_usage = b.allow_paid_usage ? 1 : 0;
  }
  if(Object.hasOwn(b,'display_group'))out.display_group=validateDisplayGroup(b.display_group);
  for (const k of ['name', 'role', 'instructions', 'color', 'model', 'default_model', 'shape', 'runtime', 'template']) if (b[k] !== undefined) out[k] = String(b[k]);
  if(b.default_model!==undefined&&!['','local','luna','terra','sol','astra','claude-haiku','claude-sonnet','claude-opus','claude-fable'].includes(b.default_model))throw new Error('Invalid role model preference');
  if(b.template!==undefined&&b.template!==''&&!TEMPLATES.some(t=>t.id===b.template))throw new Error('Unknown specialist profile');
  if(b.parent_bot_id!==undefined){const parent=b.parent_bot_id==null||b.parent_bot_id===''?null:Number(b.parent_bot_id);if(parent!==null&&(!Number.isSafeInteger(parent)||parent<=0))throw new Error('Invalid parent worker');out.parent_bot_id=parent;}
  if (b.model !== undefined && !['', 'auto', 'local', 'luna', 'terra', 'sol', 'astra', 'claude-haiku','claude-sonnet','claude-opus','claude-fable'].includes(b.model)) throw new Error('Choose Auto, Local, an OpenAI tier or a Claude tier');
  if (b.runtime !== undefined && !['auto', 'local', 'luna', 'terra', 'sol', 'astra', 'claude-haiku','claude-sonnet','claude-opus','claude-fable'].includes(b.runtime)) throw new Error('Invalid worker runtime');
  if (b.tools !== undefined) { if (!Array.isArray(b.tools) || b.tools.some(n => !coreTools.some(t => t.function.name === n))) throw new Error('Invalid tool selection'); out.tools = JSON.stringify(b.tools); }
  if (b.effort !== undefined) { if (!EFFORTS.includes(b.effort)) throw new Error('bad effort'); out.effort = b.effort; }
  for (const k of ['approval_rules', 'allow_rules']) if (b[k] !== undefined) out[k] = JSON.stringify((b[k] || []).map(String).filter(Boolean));
  return out;
}
function coordinatorParent(){
  return resolveOrchestrator(q('SELECT id,name,template,parent_bot_id FROM bots').all(),{required:false})?.id||null;
}
function validateCoordinatorFields(id,fields){
  const current=id==null?null:q('SELECT id,template,parent_bot_id FROM bots WHERE id=?').get(Number(id));
  const profile=fields.template??current?.template;
  if(current?.template==='orchestrator'&&profile!=='orchestrator')throw Object.assign(new Error('The designated Orchestrator must retain its coordinator profile'),{statusCode:400});
  if(profile!=='orchestrator')return;
  const parent=Object.hasOwn(fields,'parent_bot_id')?fields.parent_bot_id:current?.parent_bot_id;
  if(current?.template==='orchestrator'&&current.parent_bot_id==null&&parent!=null)throw Object.assign(new Error('The canonical Orchestrator must remain the top-level agent'),{statusCode:400});
  const bots=q('SELECT id,name,template,parent_bot_id FROM bots').all();
  validateParentLink(id==null?null:Number(id),parent??null,bots);
  const candidate={...current,...fields,id:id==null?-1:Number(id),template:profile,parent_bot_id:parent??null};
  resolveOrchestrator([...bots.filter(bot=>Number(bot.id)!==candidate.id),candidate]);
}
function saveBot(id, fields) {
  validateCoordinatorFields(id,fields);
  if(Object.hasOwn(fields,'parent_bot_id'))validateParentLink(Number(id),fields.parent_bot_id,q('SELECT id,parent_bot_id FROM bots').all());
  const keys = Object.keys(fields);
  if (keys.length) q(`UPDATE bots SET ${keys.map((k) => `${k}=?`).join(',')} WHERE id=?`).run(...keys.map((k) => fields[k]), id);
  const bot = parseBot(q('SELECT * FROM bots WHERE id=?').get(id));
  writeBotBrief(bot);
  broadcast('state_changed', {});
  return bot;
}
route('POST', '/api/bots', async (req, res) => {
  const b = await body(req);
  if (!b.name?.trim()) return json(res, 400, { error: 'name required' });
  const fields=cleanBot(b,{owner:ownerRequest(req)});if(!Object.hasOwn(fields,'display_group'))fields.display_group=defaultDisplayGroup(fields.template);if(!Object.hasOwn(fields,'parent_bot_id')&&fields.template!=='orchestrator')fields.parent_bot_id=coordinatorParent();validateCoordinatorFields(null,fields);if(Object.hasOwn(fields,'parent_bot_id'))validateParentLink(null,fields.parent_bot_id,q('SELECT id,parent_bot_id FROM bots').all());
  const defaults = JSON.stringify(['shell(git push*)', 'shell(*Remove-Item*)', 'shell(*gh pr merge*)', 'mcp__*send*', 'mcp__*delete*', 'mcp__*pay*', 'mcp__*create_event*','automation_schedule(enable)']);
  const r = q('INSERT INTO bots (name, approval_rules, tools,display_group) VALUES (?,?,?,?)').run(b.name.trim(), defaults,JSON.stringify(coreTools.map(t=>t.function.name).filter(n=>n!=='worker_result')),fields.display_group);
  if(Object.hasOwn(b,'project_id')&&b.project_id!=null&&b.project_id!==''){const saved=saveBot(r.lastInsertRowid,fields);setBotProject(saved.id,b.project_id);return json(res,200,parseBot(q('SELECT * FROM bots WHERE id=?').get(saved.id)));}
  json(res, 200, saveBot(r.lastInsertRowid, fields));
});
route('PATCH', '/api/bots/:id', async (req, res, p) => {
  const input=await body(req);
  if(Object.hasOwn(input,'expected_parent_bot_id')){
    const expected=input.expected_parent_bot_id,current=q('SELECT parent_bot_id FROM bots WHERE id=?').get(Number(p.id));
    if(expected!==null&&(!Number.isSafeInteger(expected)||expected<1))return json(res,400,{error:'expected_parent_bot_id must be null or a positive integer'});
    if(!current)return json(res,404,{error:'Worker not found'});
    if(current.parent_bot_id!==expected)return json(res,409,{error:'Worker parent changed; refresh the roster before applying this assignment'});
  }
  const fields=cleanBot(input,{owner:ownerRequest(req)});assertLeadChangeAllowed(p.id,fields);
  if(Object.hasOwn(input,'project_id')){setBotProject(p.id,input.project_id);broadcast('state_changed',{});}
  const saved=saveBot(Number(p.id),fields);
  return json(res,200,Object.hasOwn(input,'project_id')?parseBot(q('SELECT * FROM bots WHERE id=?').get(saved.id)):saved);
});
route('GET', '/api/bots/:id/waterfall', async (req, res, p) => {
  const row = q('SELECT * FROM bots WHERE id=?').get(Number(p.id));
  if (!row) return json(res, 404, { error: 'Worker not found' });
  const { custom, effective, status } = await waterfallStatus(parseBot(row));
  json(res, 200, { custom, effective, status: status.map(({ tier, available, reason }) => ({ tier, available, reason })) });
});
route('DELETE', '/api/bots/:id', (req, res, p) => {
  assertNotProjectLead(p.id);
  const coordinator=q("SELECT id FROM bots WHERE id=? AND template='orchestrator'").get(Number(p.id));
  if(coordinator&&q('SELECT id FROM bots WHERE parent_bot_id=? LIMIT 1').get(coordinator.id))return json(res,409,{error:'Reassign this coordinator’s team before deleting it'});
  forgetAgent(Number(p.id));
  broadcast('state_changed', {});
  json(res, 200, { ok: true });
});
// ---------- agent projects (owner-facing folders; see runtime/projects.js) ----------
route('POST','/api/projects',async(req,res)=>{
  const input=await body(req);
  const project=createProject(input,{checkLead:parentId=>validateCoordinatorFields(null,{template:'orchestrator',parent_bot_id:parentId})});
  broadcast('state_changed',{});json(res,200,project);
});
route('POST','/api/projects/complete',async(req,res)=>{const {apply=false,main=false}=await body(req),result=completeProjects({apply:apply===true,main:main===true});if(result.applied)broadcast('state_changed',{});json(res,200,result);});
route('PATCH','/api/projects/:id',async(req,res,p)=>{const project=updateProject(p.id,await body(req));broadcast('state_changed',{});json(res,200,project);});
// What all threads of a project share: its notes and its folder.
route('GET','/api/projects/:id/notes',(req,res,p)=>{const project=getProject(p.id);json(res,200,{text:readNotes(project.id),key:notesKey(project.id),max:NOTES_MAX});});
route('PUT','/api/projects/:id/notes',async(req,res,p)=>{
  const project=getProject(p.id),{text,was}=await body(req);
  if(typeof text!=='string'||text.length>60000)return json(res,400,{error:'Notes are text of up to 60,000 characters'});
  // Its Orchestrator writes here too: what was changed in the meantime is never overwritten unseen.
  if(typeof was==='string'&&was!==readNotes(project.id))return json(res,409,{error:'The notes were changed in the meantime',text:readNotes(project.id)});
  json(res,200,{text:writeNotes(project.id,text)});broadcast('state_changed',{});
});
route('GET','/api/projects/:id/files',async(req,res,p)=>{const project=getProject(p.id);json(res,200,{folder:project.working_dir,...await projectFiles(project.working_dir)});});
route('GET','/api/projects/:id/file',(req,res,p,url)=>{
  const project=getProject(p.id),file=project.working_dir&&workspaceDownload(project.working_dir,url.searchParams.get('path')||'');
  if(!file)return json(res,404,{error:'not found'});
  sendFile(req,res,file,{view:url.searchParams.get('view')==='1'});
});
route('POST','/api/projects/:id/members',async(req,res,p)=>{const project=addMembers(p.id,(await body(req)).bot_ids);broadcast('state_changed',{});json(res,200,project);});
route('DELETE','/api/projects/:id/members/:botId',(req,res,p)=>{const project=removeMember(p.id,p.botId);broadcast('state_changed',{});json(res,200,project);});
route('DELETE','/api/projects/:id',async(req,res,p)=>{const input=await body(req),result=deleteProject(p.id,{deleteOrchestrator:input.delete_orchestrator===undefined?false:input.delete_orchestrator,deleteTeam:input.delete_team===undefined?false:input.delete_team,stop:stopRun});broadcast('state_changed',{});json(res,200,result);});
// ---------- bot computers ----------
const viewerUrl = (port) => { const u = new URL(agentConfig().url); return `http://${u.hostname}:${port}/`; };
route('GET', '/api/bots/:id/files', (req,res,p) => {
  const root = botDir(p.id), files=[];
  function walk(dir) { for(const entry of fs.readdirSync(dir,{withFileTypes:true})) {
    const file=path.join(dir,entry.name); if(entry.isDirectory()) walk(file); else if(entry.isFile()) {
      const stat=fs.statSync(file); files.push({name:entry.name,path:path.relative(root,file),size:stat.size,mtime:stat.mtimeMs/1000});
    }
  }} walk(root); json(res,200,{files});
});
route('GET','/api/bots/:id/file',(req,res,p,url)=>{
  if(!/^\d+$/.test(p.id)||!q('SELECT id FROM bots WHERE id=?').get(p.id))return json(res,404,{error:'not found'});
  const file=workspaceDownload(botDir(Number(p.id)),url.searchParams.get('path')||'');
  if(!file)return json(res,404,{error:'not found'});
  sendDownload(res,file);
});

route('GET', '/api/bots/:id/memory', (req, res, p) => json(res, 200, { text: fs.readFileSync(path.join(botDir(p.id), 'MEMORY.md'), 'utf8') }));
route('PUT', '/api/bots/:id/memory', async (req, res, p) => {
  fs.writeFileSync(path.join(botDir(p.id), 'MEMORY.md'), String((await body(req)).text || ''));
  broadcast('state_changed', {});
  json(res, 200, { ok: true });
});
// With a thread only that chat starts afresh. Without one, all conversations of the agent do.
route('POST', '/api/bots/:id/reset', async (req, res, p) => {
  const {thread}=await body(req);
  if(thread!==undefined&&chatOwner(thread)!==Number(p.id))return json(res,400,{error:'This chat belongs to another agent'});
  for(const table of ['sessions','worker_history'])thread===undefined?q(`DELETE FROM ${table} WHERE bot_id=?`).run(p.id):q(`DELETE FROM ${table} WHERE bot_id=? AND thread=?`).run(p.id,thread);
  addMessage(thread ?? 'bot:' + p.id, 'system', 'note', 'Started a fresh conversation. Memory is kept.');
  json(res, 200, { ok: true });
});

// Routines
// ---------- marketplace ----------
// Nimbus connectors are explicitly configured and available to either model route.
route('GET', '/api/marketplace', (req,res) => {
  const installed=new Set(q('SELECT id FROM plugins').all().map(p=>p.id));
  const added=new Set(q("SELECT template FROM bots WHERE template != ''").all().map(p=>p.template));
  json(res,200,{templates:TEMPLATES.map(t=>({...t,display_group:defaultDisplayGroup(t.id),added:added.has(t.id)})),
    plugins:PLUGINS.map(p=>({...publicPlugin(p),installed:p.kind==='builtin'||installed.has(p.id)})),connectors:[]});
});
// Shared by the marketplace add route and project creation (a new Project Orchestrator).
route('POST', '/api/templates/:id/add', async (req, res, p) => {
  const t = TEMPLATES.find((x) => x.id === p.id);
  if (!t) return json(res, 404, { error: 'not found' });
  const input=await body(req),specified=Object.hasOwn(input,'parent_bot_id')?cleanBot({parent_bot_id:input.parent_bot_id}).parent_bot_id:undefined;
  const parent=specified!==undefined?{id:specified}:t.parent_profile==='orchestrator'?{id:coordinatorParent()}:t.parent_profile?q('SELECT id FROM bots WHERE template=? ORDER BY id LIMIT 1').get(t.parent_profile):null;
  validateParentLink(null,parent?.id??null,q('SELECT id,parent_bot_id FROM bots').all());
  validateCoordinatorFields(null,{template:t.id,parent_bot_id:parent?.id||null});
  const id=addAgent(t,{parentId:parent?.id||null});
  json(res, 200, saveBot(id, {}));
});
route('POST', '/api/plugins/:id', async (req, res, p) => {
  const pl = PLUGINS.find((x) => x.id === p.id);
  if (!pl || pl.kind !== 'mcp') return json(res, 404, { error: 'not found' });
  const { secrets = {} } = await body(req);
  const clean = {};
  for (const f of pl.fields || []) {
    const v = String(secrets[f.key] || '').trim();
    if (!v) return json(res, 400, { error: `${f.label} is required` });
    clean[f.key] = v;
  }
  q('INSERT INTO plugins (id, secrets) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET secrets=excluded.secrets').run(pl.id, await protect(JSON.stringify(clean)));
  broadcast('state_changed', {}); json(res, 200, { ok: true });
});
route('DELETE', '/api/plugins/:id', (req, res, p) => {
  q('DELETE FROM plugins WHERE id=?').run(p.id);
  q('DELETE FROM bot_plugins WHERE plugin_id=?').run(p.id);
  broadcast('state_changed', {}); json(res, 200, { ok: true });
});
route('PUT', '/api/bots/:id/plugins', async (req, res, p) => {
  const ids = ((await body(req)).plugins || []).map(String).filter((id) => PLUGINS.some((x) => x.id === id));
  q('DELETE FROM bot_plugins WHERE bot_id=?').run(p.id);
  for (const id of ids) q('INSERT OR IGNORE INTO bot_plugins VALUES (?,?)').run(p.id, id);
  broadcast('state_changed', {}); json(res, 200, { ok: true });
});

route('POST', '/api/routines', async (req, res) => {
  const r = await body(req);
  if (!isValidCron(r.cron)) return json(res, 400, { error: 'Schedule must be a 5-part cron like "0 9 * * 1-5"' });
  q('INSERT INTO routines (bot_id, cron, prompt, quiet) VALUES (?,?,?,?)').run(r.bot_id, r.cron.trim(), r.prompt || '', r.quiet ? 1 : 0);
  broadcast('state_changed', {}); json(res, 200, { ok: true });
});
route('PATCH', '/api/routines/:id', async (req, res, p) => {
  const r = await body(req);
  if (r.cron !== undefined && !isValidCron(r.cron)) return json(res, 400, { error: 'Invalid schedule' });
  const cur = q('SELECT * FROM routines WHERE id=?').get(p.id);
  if (r.cron !== undefined && !isValidCron(r.cron)) return json(res,400,{error:'Invalid cron schedule'});
  q('UPDATE routines SET cron=?, prompt=?, enabled=?, quiet=? WHERE id=?').run(r.cron ?? cur.cron, r.prompt ?? cur.prompt, r.enabled ?? cur.enabled, r.quiet === undefined ? cur.quiet : r.quiet ? 1 : 0, p.id);
  broadcast('state_changed', {}); json(res, 200, { ok: true });
});
route('DELETE', '/api/routines/:id', (req, res, p) => { q('DELETE FROM routines WHERE id=?').run(p.id); broadcast('state_changed', {}); json(res, 200, { ok: true }); });
route('POST', '/api/routines/:id/run', (req, res, p) => {
  const r = q('SELECT * FROM routines WHERE id=?').get(p.id);
  runBot({ botId: r.bot_id, thread: 'bot:' + r.bot_id, prompt: r.prompt, source: 'schedule', quiet: !!r.quiet });
  json(res, 200, { ok: true });
});

// Rooms (group chats)
function saveRoom(id, r) {
  const cur = q('SELECT * FROM rooms WHERE id=?').get(id);
  q('UPDATE rooms SET name=?, goal=?, lead_bot_id=?, bots_can_talk=? WHERE id=?').run(
    (r.name ?? cur.name).replace(/^#\s*/, ''), r.goal ?? cur.goal, r.lead_bot_id ?? cur.lead_bot_id, r.bots_can_talk === undefined ? cur.bots_can_talk : r.bots_can_talk ? 1 : 0, id);
  if (Array.isArray(r.members)) {
    q('DELETE FROM room_members WHERE room_id=?').run(id);
    for (const b of r.members) q('INSERT OR IGNORE INTO room_members (room_id, bot_id) VALUES (?,?)').run(id, b);
  }
  broadcast('state_changed', {});
  return q('SELECT * FROM rooms WHERE id=?').get(id);
}
route('POST', '/api/rooms', async (req, res) => {
  const r = await body(req);
  if (!r.name?.trim()) return json(res, 400, { error: 'name required' });
  const ins = q('INSERT INTO rooms (name) VALUES (?)').run(r.name.trim());
  json(res, 200, saveRoom(ins.lastInsertRowid, r));
});
route('PATCH', '/api/rooms/:id', async (req, res, p) => json(res, 200, saveRoom(Number(p.id), await body(req))));
route('DELETE', '/api/rooms/:id', (req, res, p) => {
  q('DELETE FROM rooms WHERE id=?').run(p.id); q('DELETE FROM room_members WHERE room_id=?').run(p.id);
  broadcast('state_changed', {}); json(res, 200, { ok: true });
});

// Runs
function continuationOwner(req,res){
  if(!sameOriginRequest(req)){json(res,403,{error:'Cross-origin request rejected'});return false;}
  if(adminAuth(req)||(OWNER_MODE&&loggedIn(req)&&req.user?.username===OWNER_USERNAME))return true;
  json(res,403,{error:'Named owner or local administration required'});return false;
}
function handoffPrincipal(req){return adminAuth(req)?{kind:'local-admin',id:'local-admin',binding:crypto.createHash('sha256').update(ADMIN_TOKEN).digest('hex')}:{kind:'named-owner',id:req.user.username,binding:credentialBinding(''),sessionHash:crypto.createHash('sha256').update(cookieToken(req)).digest('hex')};}
route('POST','/api/project-successor-handoffs',async(req,res)=>{
 if(!continuationOwner(req,res))return;
 try{const input=await body(req,65536);if(!continuationOwner(req,res))return;json(res,200,projectSuccessorHandoffs.authorize(input,handoffPrincipal(req)));}
 catch(error){json(res,error.statusCode||400,{error:redact(error.message)});}
});
route('GET','/api/project-successor-handoffs/:id',(req,res,p)=>{
 if(!continuationOwner(req,res))return;
 try{json(res,200,projectSuccessorHandoffs.status(p.id,null,{principal:handoffPrincipal(req)}));}catch(error){json(res,error.statusCode||400,{error:redact(error.message)});}
});
route('POST','/api/project-successor-handoffs/:id/cancel',async(req,res,p)=>{
 if(!continuationOwner(req,res))return;
 try{const input=await body(req,4096);if(!continuationOwner(req,res))return;
 if(!input||Array.isArray(input)||Object.keys(input).some(k=>k!=='reason')||(input.reason!==undefined&&(typeof input.reason!=='string'||input.reason.length>2000)))throw new Error('Invalid cancellation fields');
 json(res,200,projectSuccessorHandoffs.command({action:'cancel',reservationId:p.id,reason:input.reason},null,{principal:handoffPrincipal(req)}));}
 catch(error){json(res,error.statusCode||400,{error:redact(error.message)});}
});
route('POST','/api/runs/:id/continuation',async(req,res,p)=>{
  if(!continuationOwner(req,res))return;
  try{const input=await body(req);if(!continuationOwner(req,res))return;json(res,200,projectContinuation.arm(p.id,input));}
  catch(error){json(res,400,{error:redact(error.message)});}
});
route('GET','/api/runs/:id/continuation',(req,res,p)=>{if(continuationOwner(req,res))json(res,200,projectContinuation.get(p.id));});
route('POST','/api/runs/:id/continuation/stop',(req,res,p)=>{if(!continuationOwner(req,res))return;projectContinuation.stop(Number(p.id));json(res,200,{ok:true});});
route('POST','/api/tool-requests/:id/adopt',async(req,res,p)=>{
  if(!continuationOwner(req,res))return;
  try {
    const input=await body(req);if(!continuationOwner(req,res))return;
    const principal=adminAuth(req)?'local-admin':req.user.username;
    json(res,200,projectLifecycleOwnership.adopt(p.id,input,{authenticated:true,principal}));
  } catch(error){json(res,400,{error:redact(error.message)});}
});
route('GET','/api/tool-requests/:id/ownership',(req,res,p)=>{
  if(continuationOwner(req,res))json(res,200,projectLifecycleOwnership.get(p.id));
});
route('POST','/api/tool-requests/:id/continue-incomplete',async(req,res,p)=>{
  if(!continuationOwner(req,res))return;
  try {
    const input=await body(req);if(!continuationOwner(req,res))return;
    json(res,200,await toolDevelopment.continueIncompleteStage(p.id,input));
  } catch(error){json(res,400,{error:redact(error.message)});}
});
route('POST','/api/tool-requests/:id/resume-reviewed',async(req,res,p)=>{
  if(!continuationOwner(req,res))return;
  try {
    const input=await body(req);if(!continuationOwner(req,res))return;
    json(res,200,await toolDevelopment.resumeReviewedStage(p.id,input));
  } catch(error){json(res,400,{error:redact(error.message)});}
});
route('POST','/api/tool-requests/:id/review-source',async(req,res,p)=>{
  if(!continuationOwner(req,res))return;
  try {
    const input=await body(req);if(!continuationOwner(req,res))return;
    json(res,200,await (input.action==='initiate_source_review'?toolDevelopment.initiateSourceReview(p.id,input):toolDevelopment.reviewSource(p.id,input)));
  } catch(error){json(res,400,{error:redact(error.message)});}
});
// ---------- what a task changed in files, and undo (runtime/file-undo.js) ----------
const ranTask=id=>q('SELECT id,bot_id,thread FROM runs WHERE id=?').get(Number(id));
route('GET','/api/runs/:id/changes',(req,res,p)=>ranTask(p.id)?json(res,200,changesOf(p.id)):json(res,404,{error:'Task not found'}));
route('GET','/api/runs/:id/changes/diff',(req,res,p,url)=>json(res,200,diffFile(p.id,url.searchParams.get('path')||'')));
route('POST','/api/runs/:id/changes/:what',async(req,res,p)=>{
  const run=ranTask(p.id),redo=p.what==='redo',{paths,sure=false}=await body(req);
  if(!run||!['undo','redo'].includes(p.what))return json(res,404,{error:'not found'});
  if(!Array.isArray(paths)||!paths.length||paths.length>500||paths.some(x=>typeof x!=='string'))return json(res,400,{error:'Choose the files'});
  const files=paths.map(file=>{const name=path.basename(file);try{return undoFile(run.id,file,{redo,sure:sure===true});}catch(error){if(!error.statusCode)console.error('Undo failed:',redact(error.message));return {path:file,name,error:error.statusCode?error.message:'Nimbus could not write '+name,code:error.code};}}),done=files.filter(f=>!f.error);
  if(done.length){
    const names=done.map(f=>f.name),list=names.length>1?names.slice(0,-1).join(', ')+' and '+names.at(-1):names[0];
    const note=addMessage(run.thread,'system','note',redo?`You brought the changes to ${list} back.`:`You undid the changes to ${list}.`,run.id);
    // The agent must not go on as if its change were still there: a task that runs in this chat hears it now, otherwise the next one does.
    const text=`Nimbus note: The owner ${redo?'brought back':'undid'} your changes to ${done.map(f=>f.path).join(', ')} from task #${run.id}. Read a file again before you rely on what is in it.`,next=contextTarget(run.bot_id,run.thread);
    const told=next?queueRunContext(next.id,note.id,text):q('SELECT messages FROM worker_history WHERE bot_id=? AND thread=?').get(run.bot_id,run.thread);
    if(told){const messages=JSON.parse(told.messages);messages.push({role:'user',content:text});q('UPDATE worker_history SET messages=? WHERE bot_id=? AND thread=?').run(JSON.stringify(messages),run.bot_id,run.thread);}
  }
  json(res,200,{files});
});
// ---------- the Files page (runtime/library.js) ----------
route('GET','/api/library',(req,res,p,url)=>{const at=name=>url.searchParams.get(name);json(res,200,listFiles({kind:at('kind')||'document',text:at('q')||'',project:Number(at('project'))||null,bot:Number(at('bot'))||null,offset:at('offset')}));});
const libraryFile=(res,p)=>{const file=knownFile(p.id);if(!file)json(res,404,{error:'This file is not there any more'});return file;};
route('GET','/api/library/:id/file',(req,res,p,url)=>{const f=libraryFile(res,p);if(f)sendFile(req,res,f.path,{name:f.name,view:url.searchParams.get('view')==='1'});});
route('GET','/api/library/:id/versions',(req,res,p)=>{const f=libraryFile(res,p);if(f)json(res,200,{versions:versionsOf(f.path)});});
route('GET','/api/library/:id/versions/:change',(req,res,p)=>{
  const f=libraryFile(res,p);if(!f)return;const bytes=versionBytes(f.path,p.change);
  res.writeHead(200,{'content-type':'application/octet-stream','content-length':bytes.length,'content-disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(f.name),'cache-control':'no-store','x-content-type-options':'nosniff','content-security-policy':"default-src 'none'; sandbox"});res.end(bytes);
});
route('POST','/api/library/:id/versions/:change/restore',(req,res,p)=>{const f=libraryFile(res,p);if(!f)return;restoreVersion(f.path,p.change);json(res,200,{versions:versionsOf(f.path)});});
setTimeout(()=>fillLibrary({pathOf:uploadPath}).then(n=>{if(n)console.info('Files page: looked through',n,'earlier results');},error=>console.error('Files page could not be filled:',error.message)),20000).unref();
setTimeout(tidyCopies,120000).unref();setInterval(tidyCopies,86400000).unref();
route('POST','/api/runs/:id/resume',async(req,res,p)=>{
  try{json(res,200,{runId:resumeRun(p.id,await body(req))});}
  catch(error){json(res,400,{error:redact(error.message)});}
});
route('POST', '/api/runs/:id/stop', (req, res, p) => { const outcome=stopRun(p.id); json(res,outcome.reasonCode==='not_found'?404:outcome.reasonCode==='reconciliation_required'||outcome.reasonCode==='state_changed'?409:200,{ok:!!(outcome.changed||outcome.requested||outcome.reasonCode==='already_terminal'),...outcome}); });

// Approvals (user side)
route('POST', '/api/approvals/:id', async (req, res, p) => {
  const { decision, note, remember } = await body(req);
  const a = q('SELECT * FROM approvals WHERE id=?').get(p.id);
  if (!a || a.status !== 'pending') return json(res, 409, { error: 'Already decided' });
  const status = decision === 'approve' ? 'approved' : 'rejected';
  q('UPDATE approvals SET status=?, note=?, decided_at=unixepoch() WHERE id=?').run(status, note || null, a.id);
  if (remember && status === 'approved') {
    const bot = parseBot(q('SELECT * FROM bots WHERE id=?').get(a.bot_id));
    const input = JSON.parse(a.input || '{}');
    const rule = rememberRule(a.tool, input, remember);
    if (!bot.allow_rules.includes(rule)) saveBot(bot.id, { allow_rules: JSON.stringify([...bot.allow_rules, rule]) });
  }
  const msg = q("SELECT * FROM messages WHERE kind='approval' AND run_id=? AND body LIKE ?").get(a.run_id, `%"approvalId":${a.id},%`);
  if (msg) updateMessage(msg.id, { ...JSON.parse(msg.body), status, note: note || null });
  markTraceWaiting(a.run_id, a.tool, false);

  broadcast('approvals_changed', {});
  json(res, 200, { ok: true });
});

// Redact a message, or just a selected part of it. The text is replaced with [REDACTED] in the chat,
// and the same text is scrubbed from saved prompts, approval requests, other messages and the bots'
// Nimbus checkpoints and action journals. Current native inference sessions are ephemeral;
// historical sessions from before that isolation fix remain recoverable in Codex's archive.
route('POST', '/api/messages/:id/redact', async (req, res, p) => {
  const m = q('SELECT * FROM messages WHERE id=?').get(Number(p.id));
  if (!m) return json(res, 404, { error: 'not found' });
  const { text } = await body(req);
  const secret = String(text || '').trim() || (['text', 'note', 'quiet', 'error'].includes(m.kind) ? m.body.trim() : '');
  if (secret.length < 3) return json(res, 400, { error: ['text', 'note', 'quiet', 'error'].includes(m.kind) ? 'Select at least 3 characters' : 'Select the text to redact in this card first' });
  if (!m.body.includes(secret)) return json(res, 400, { error: 'That text isn’t in this message (formatting can differ: select plain text)' });
  const MASK = '[REDACTED]';
  const like = '%' + secret.replace(/[\\%_]/g, (c) => '\\' + c) + '%';
  let changed = 0;
  for (const row of q(`SELECT id, body FROM messages WHERE body LIKE ? ESCAPE '\\'`).all(like)) {
    const esc = JSON.stringify(secret).slice(1, -1); // as it appears inside JSON bodies (traces, approvals)
    const nb = row.body.split(secret).join(MASK).split(esc).join(MASK);
    if (nb !== row.body) { q('UPDATE messages SET body=? WHERE id=?').run(nb, row.id); broadcast('message_update', q('SELECT * FROM messages WHERE id=?').get(row.id)); changed++; }
  }
  for (const [table, col] of [['runs', 'prompt'], ['approvals', 'input']]) {
    for (const row of q(`SELECT id, ${col} AS v FROM ${table} WHERE ${col} LIKE ? ESCAPE '\\'`).all(like)) {
      const esc = JSON.stringify(secret).slice(1, -1);
      q(`UPDATE ${table} SET ${col}=? WHERE id=?`).run(row.v.split(secret).join(MASK).split(esc).join(MASK), row.id);
    }
  }
  redactTitles(secret,MASK,{thread:m.thread,before:m.body,after:m.body.split(secret).join(MASK)});
  let files = 0;
  for(const [table,column,idColumn] of [['runs','checkpoint','id'],['run_context','prompt','id'],['task_events','body','id'],['tool_calls','args','id'],['tool_calls','result','id']]) {
    for(const row of q(`SELECT ${idColumn} AS id,${column} AS value FROM ${table} WHERE ${column} LIKE ? ESCAPE '\\'`).all(like))
      q(`UPDATE ${table} SET ${column}=? WHERE ${idColumn}=?`).run(row.value.split(secret).join(MASK).split(JSON.stringify(secret).slice(1,-1)).join(MASK),row.id);
  }
  for(const row of q('SELECT bot_id,thread,messages FROM worker_history').all()) q('UPDATE worker_history SET messages=? WHERE bot_id=? AND thread=?').run(row.messages.split(secret).join(MASK).split(JSON.stringify(secret).slice(1,-1)).join(MASK),row.bot_id,row.thread);
  json(res, 200, { ok: true, messages: changed, transcripts: files });
});

// Sidebar order the user arranged by dragging (shared by all their devices). null = sort by recent activity.
function readSidebarLayout(){try{return normalizeSidebarLayout(JSON.parse(getSetting('sidebar_layout')||'null'));}catch{return normalizeSidebarLayout(null);}}
route('POST','/api/sidebar/move',async(req,res)=>{
  const input=await body(req);
  try{
    if(input.kind==='group'){
      const current=readSidebarLayout(),group=current.groups.find(group=>group.id===input.id);
      if(!group)throw new Error('Sidebar group not found');
      if(Object.hasOwn(input,'expectedParent')&&input.expectedParent!==group.parent)return json(res,409,{error:'The group moved on another device; refresh and try again'});
      const layout=moveSidebarGroup(current,{id:input.id,parent:input.parent,before:input.before});
      setSetting('sidebar_layout',JSON.stringify(layout));broadcast('state_changed',{});return json(res,200,{sidebarLayout:layout});
    }
    if(input.kind!=='agents')throw new Error('Choose a group or agents to move');
    const ids=input.ids;
    if(!Array.isArray(ids)||!ids.length||ids.length>100||ids.some(id=>!Number.isSafeInteger(id)||id<1)||new Set(ids).size!==ids.length)throw new Error('Choose valid, unique agent IDs');
    const destination=validateDisplayGroup(input.group),rows=q(`SELECT id,template,parent_bot_id,display_group FROM bots WHERE id IN (${ids.map(()=>'?').join(',')})`).all(...ids);
    if(rows.length!==ids.length)throw new Error('An agent was removed; refresh and try again');
    if(rows.some(row=>row.template==='orchestrator'&&row.parent_bot_id==null))throw new Error('The root Orchestrator stays above the display groups');
    if(Object.hasOwn(input,'expectedGroup')){
      validateDisplayGroup(input.expectedGroup);
      if(rows.some(row=>row.display_group!==input.expectedGroup))return json(res,409,{error:'An agent moved on another device; refresh and try again'});
    }
    const before=input.before??null,moving=ids.map(id=>'bot:'+id);
    if(before!==null){
      if(typeof before!=='string'||!/^bot:[1-9]\d*$/.test(before)||moving.includes(before))throw new Error('Choose another agent as the insertion point');
      const anchor=q('SELECT display_group,template,parent_bot_id FROM bots WHERE id=?').get(Number(before.slice(4)));
      if(!anchor||anchor.display_group!==destination||anchor.template==='orchestrator'&&anchor.parent_bot_id==null)throw new Error('The insertion point is no longer in that group');
    }
    const known=[...q('SELECT id FROM bots ORDER BY id').all().map(row=>'bot:'+row.id),...q('SELECT id FROM rooms ORDER BY id').all().map(row=>'room:'+row.id)];
    const allowed=new Set(known),stored=normalizeSidebarOrder(JSON.parse(getSetting('side_order')||'null'));
    const order=moveSidebarKeys([...new Set([...normalizeSidebarOrder(input.order),...stored,...known])].filter(key=>allowed.has(key)),moving,before);
    db.exec('SAVEPOINT sidebar_move');
    try{const update=q('UPDATE bots SET display_group=? WHERE id=?');for(const id of ids)update.run(destination,id);setSetting('side_order',JSON.stringify(order));db.exec('RELEASE sidebar_move');}
    catch(error){db.exec('ROLLBACK TO sidebar_move');db.exec('RELEASE sidebar_move');throw error;}
    broadcast('state_changed',{});return json(res,200,{bots:rows.map(row=>({id:row.id,display_group:destination})),sideOrder:order});
  }catch(error){return json(res,400,{error:error.message});}
});
route('PUT', '/api/side-order', async (req, res) => {
  const { order } = await body(req);
  setSetting('side_order', Array.isArray(order) ? JSON.stringify(order.filter((k) => /^(bot|room):\d+$/.test(k)).slice(0, 500)) : '');
  broadcast('state_changed', {});
  json(res, 200, { ok: true });
});

// ---------- portable server settings ----------
const SETTINGS=[{key:'backup_target'}];
route('GET','/api/settings',(req,res)=>json(res,200,Object.fromEntries(SETTINGS.map(s=>[s.key,getSetting(s.key,s.env)]))));
route('PUT','/api/settings',async(req,res)=>{
  const b=await body(req);for(const s of SETTINGS)if(b[s.key]!==undefined)setSetting(s.key,String(b[s.key]));
  broadcast('state_changed',{});json(res,200,{ok:true});
});
route('GET','/api/plan-usage',async(req,res)=>json(res,200,await getPlanUsage()));

// ---------- read aloud (Piper, local text-to-speech) ----------
// Turns a bot reply into speech on this server; nothing leaves the network.
const PIPER_BIN = process.env.NIMBUS_PIPER_BIN || path.join(os.homedir(), 'opt/piper/piper');
const PIPER_VOICE = process.env.NIMBUS_PIPER_VOICE || path.join(os.homedir(), 'opt/piper-voices/en_US-lessac-medium.onnx');
// Markdown and links read badly, so speak plain text.
const speakable = (t) => String(t || '').replace(/```[\s\S]*?```/g, ' (code omitted) ').replace(/`([^`]+)`/g, '$1')
  .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/https?:\/\/\S+/g, 'a link').replace(/[*_#>|]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 6000);
route('GET', '/api/speak', (req, res) => json(res, 200, { available: fs.existsSync(PIPER_BIN) && fs.existsSync(PIPER_VOICE) }));
route('POST', '/api/speak', async (req, res) => {
  if (!fs.existsSync(PIPER_BIN) || !fs.existsSync(PIPER_VOICE)) return json(res, 503, { error: 'Read-aloud isn’t installed on the server' });
  const { messageId, text } = await body(req);
  const src = messageId ? q('SELECT body FROM messages WHERE id=?').get(Number(messageId))?.body : text;
  const say = speakable(src);
  if (!say) return json(res, 400, { error: 'Nothing to read' });
  const p = spawn(PIPER_BIN, ['--model', PIPER_VOICE, '--output_file', '-'], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  const chunks = [];
  p.stdout.on('data', (c) => chunks.push(c));
  p.on('error', (e) => { if (!res.headersSent) json(res, 500, { error: e.message }); });
  p.on('close', (code) => {
    if (res.headersSent) return;
    if (code !== 0 || !chunks.length) return json(res, 500, { error: 'Speech failed' });
    const wav = Buffer.concat(chunks);
    res.writeHead(200, { 'content-type': 'audio/wav', 'content-length': wav.length, 'cache-control': 'no-store' });
    res.end(wav);
  });
  p.stdin.end(say);
});

// ---------- backups (bin/backup.mjs) ----------
// Every night at 03:15 local time, or as soon as possible after a missed night, and on request. A backup is
// ended only when it stands still, never for taking long. One job at a time: backup, delete or restore.
let backupJob = null;
const saved = (key) => JSON.parse(getSetting(key) || 'null');
const backupStatus = () => ({ last: saved('backup_last'), lastSuccessAt: Number(getSetting('backup_last_ok') || 0) || null, list: saved('backup_list') || [],
  running: !!backupJob, job: backupJob?.kind || null, progress: backupJob?.progress() || null });
const backupLead = () => 'bot:' + (q("SELECT orchestrator_bot_id AS id FROM agent_projects WHERE name='Backups' AND archived_at IS NULL").get()?.id || 3);
const backupProblem = (r) => redact(String(r.error || (r.problems || []).join('. ') || 'unknown'));
function backupCommand(kind, args) {
  let progress = { phase: 'start' };
  const job = backupJob = { kind, progress: () => progress };
  job.done = superviseBackup({ command: process.execPath, args: ['--no-warnings', path.join(HERE, 'bin/backup.mjs'), ...args], onProgress: (p) => { progress = p; } }).then((r) => {
    backupJob = null;
    if (Array.isArray(r.backups)) { setSetting('backup_list', JSON.stringify(r.backups)); delete r.backups; }
    return r;
  });
  return job.done;
}
function runBackup(type = 'manual') {
  setSetting('backup_last_attempt', String(Date.now()));
  return backupCommand('backup', ['--type', type]).then((r) => {
    const before = saved('backup_last'), again = before?.ok === false && backupProblem(before) === backupProblem(r);
    setSetting('backup_last', JSON.stringify(r));
    if (r.run) setSetting('backup_last_saved', String(r.at));
    if (r.ok) setSetting('backup_last_ok', String(r.at));
    // Something new that a restore from scratch would not bring back: told once for each thing.
    const known = new Set(saved('backup_gaps') || []), fresh = (r.gaps || []).filter((g) => !known.has(g.path));
    if (r.gaps) setSetting('backup_gaps', JSON.stringify(r.gaps.map((g) => g.path)));
    if (fresh.length) addMessage(backupLead(), 'system', 'note', `⚠ New, and a restore from scratch would not bring it back yet: ${redact(fresh.map((g) => g.path + (g.from ? ` (used by ${g.from})` : '')).join(', '))}. It has to be added to the backup.`);
    // One notice when it starts failing or fails for another reason, and one when it works again.
    if (!r.ok && !again) addMessage(backupLead(), 'system', 'note', r.run ? `⚠ The backup was saved but is not complete: ${backupProblem(r)}` : `⚠ Backup failed: ${backupProblem(r)}. Nimbus tries again every hour.`);
    if (r.ok && before?.ok === false) addMessage(backupLead(), 'system', 'note', `Backups work again: ${Number(r.files).toLocaleString('en-US')} files are saved in ${r.target}.`);
    broadcast('state_changed', {});
    return r;
  });
}
function reportRestore() {
  const r = takeRestoreResult(path.join(DATA_DIR, 'restore-result.json'));
  if (!r) return;
  addMessage(backupLead(), 'system', 'note', r.ok ? `Nimbus was put back to the backup ${r.run}. The state from before is in the backup ${r.safety}.`
    : `⚠ Restoring the backup ${r.run} did not work: ${redact(String(r.error))}${r.putBack ? ' The state from before was put back.' : ''}`);
  broadcast('state_changed', {});
}
reportRestore();
setInterval(() => {
  reportRestore(); // the restore program writes its result shortly after this server has started
  if (!backupJob && backupDue({ now: Date.now(), startedAt: Date.parse(startedAt), lastSuccessAt: Number(getSetting('backup_last_saved') || 0), lastAttemptAt: Number(getSetting('backup_last_attempt') || 0) })) runBackup('nightly');
}, 60_000).unref();
// A restore replaces everything and a deleted backup is gone. With several accounts only the named owner may do that;
// with a single password whoever knows it is the owner.
const backupOwner = (req, res) => adminAuth(req) || (OWNER_MODE ? req.user?.username === OWNER_USERNAME : !ACCOUNTS) || (json(res, 403, { error: 'Only the owner may delete or restore backups' }), false);
const backupBusy = (res) => backupJob ? (json(res, 409, { error: backupJob.kind === 'backup' ? 'A backup is running. Try again when it is finished.' : 'Another backup job is running. Try again when it is finished.' }), true) : false;
const knownBackup = (input, res) => { const found = (saved('backup_list') || []).find((b) => b.run === input?.run); if (!found) json(res, 404, { error: 'This backup is not in the list' }); return found; };
route('GET', '/api/backup', (req, res) => json(res, 200, backupStatus()));
// These answer at once; GET /api/backup shows how far the job is.
route('POST', '/api/backup', (req, res) => { if (backupBusy(res)) return; runBackup(); json(res, 202, { ok: true, started: true, ...backupStatus() }); });
route('POST', '/api/backup/list', async (req, res) => { if (backupJob) return json(res, 200, backupStatus()); const r = await backupCommand('list', ['--list']); json(res, r.ok ? 200 : 502, r.ok ? backupStatus() : { error: backupProblem(r) }); });
route('POST', '/api/backup/delete', async (req, res) => { if (!backupOwner(req, res)) return; const b = knownBackup(await body(req), res); if (!b || backupBusy(res)) return; const r = await backupCommand('delete', ['--delete', b.run]); json(res, r.ok ? 200 : 502, r.ok ? backupStatus() : { error: backupProblem(r) }); });
route('POST', '/api/backup/restore', async (req, res) => {
  if (!backupOwner(req, res)) return;
  const input = await body(req), b = knownBackup(input, res); if (!b || backupBusy(res)) return;
  if (b.state === 'unfinished') return json(res, 400, { error: 'This backup never finished' });
  if (b.state !== 'good' && input.incomplete !== true) return json(res, 400, { error: 'This backup is not complete. Confirm that it may be used.' });
  const job = startRestore({ command: process.execPath, args: ['--no-warnings', path.join(HERE, 'bin/backup.mjs'), '--restore', b.run, ...(b.state === 'good' ? [] : ['--incomplete'])], onExit: () => { backupJob = null; reportRestore(); } });
  backupJob = { kind: 'restore', progress: job.progress }; json(res, 202, { ok: true, started: true, ...backupStatus() });
});

// ---------- search, activity log, usage by bot ----------
route('GET', '/api/search', (req, res, _p, url) => {
  const term = String(url.searchParams.get('q') || '').trim();
  if (term.length < 2) return json(res, 200, { results: [] });
  const like = '%' + term.replace(/[\\%_]/g, (c) => '\\' + c) + '%';
  const rows = q(`SELECT id, thread, author, body, created_at FROM messages WHERE kind IN ('text','quiet','note') AND body LIKE ? ESCAPE '\\'
    ORDER BY id DESC LIMIT 40`).all(like);
  const low = term.toLowerCase();
  json(res, 200, { results: rows.map((m) => {
    const i = m.body.toLowerCase().indexOf(low), start = Math.max(0, i - 50);
    return { id: m.id, thread: m.thread, author: m.author, at: m.created_at,
      snippet: (start ? '…' : '') + m.body.slice(start, start + 160).replace(/\s+/g, ' ') + (start + 160 < m.body.length ? '…' : '') };
  }) });
});
route('GET', '/api/activity', (req, res, _p, url) => {
  const days = Math.min(90, Number(url.searchParams.get('days') || 7));
  const since = Math.floor(Date.now() / 1000) - days * 86400;
  // Home asks for this often: only the numbers, from the index, without walking the large task rows.
  if (url.searchParams.get('summary') === '1') return json(res, 200, { counts: q('SELECT bot_id, status, COUNT(*) AS n FROM runs WHERE started_at >= ? GROUP BY bot_id, status').all(since) });
  const runs = q(`SELECT id, bot_id, thread, status, started_at, ended_at, cost_usd, effort, parent_run, actual_model, requested_model, route_reason, fallback_reason, backend, input_tokens, output_tokens, last_error, substr(prompt, 1, 160) AS prompt
    FROM runs WHERE started_at >= ? ORDER BY id DESC LIMIT 400`).all(since);
  const approvals = q(`SELECT id, run_id, bot_id, tool, status, note, created_at, decided_at, substr(input, 1, 300) AS input
    FROM approvals WHERE created_at >= ? ORDER BY id DESC LIMIT 400`).all(since);
  json(res, 200, { runs, approvals });
});

// ---------- voice dictation (whisper.cpp) ----------
// Nimbus runs whisper.cpp's server as a child process on localhost only. The browser records 16 kHz
// WAV, so no audio conversion is needed here. Recordings are never written to disk.
const WHISPER_BIN = process.env.NIMBUS_WHISPER_BIN || path.join(os.homedir(), 'opt/whisper.cpp/build/bin/whisper-server');
const WHISPER_MODEL = process.env.NIMBUS_WHISPER_MODEL || path.join(os.homedir(), 'opt/whisper-models/ggml-small.en.bin');
const WHISPER_PORT = Number(process.env.NIMBUS_WHISPER_PORT || 8178);
let whisperProc = null, whisperFails = 0;
function startWhisper() {
  if (!fs.existsSync(WHISPER_BIN) || !fs.existsSync(WHISPER_MODEL)) return;
  whisperProc = spawn(WHISPER_BIN, ['-m', WHISPER_MODEL, '--host', '127.0.0.1', '--port', String(WHISPER_PORT), '-t', String(Math.max(2, os.cpus().length - 2))], { stdio: 'ignore', windowsHide: true });
  whisperProc.on('exit', () => {
    whisperProc = null;
    if (++whisperFails <= 5) setTimeout(startWhisper, 5000 * whisperFails); // crashed: retry with backoff
  });
  setTimeout(() => { whisperFails = 0; }, 60_000).unref();
}
startWhisper();
process.on('exit', () => whisperProc?.kill());
route('GET', '/api/transcribe', (req, res) => json(res, 200, { available: !!whisperProc }));
route('POST', '/api/transcribe', async (req, res) => {
  if (!whisperProc) return json(res, 503, { error: 'Dictation isn’t running on the server' });
  const { audio } = await body(req, 16e6); // ~5 minutes of 16 kHz mono WAV, base64
  const wav = Buffer.from(String(audio || ''), 'base64');
  if (wav.length < 1000 || wav.toString('ascii', 0, 4) !== 'RIFF') return json(res, 400, { error: 'Expected a WAV recording' });
  const form = new FormData();
  form.append('file', new Blob([wav], { type: 'audio/wav' }), 'speech.wav');
  form.append('response_format', 'json');
  form.append('temperature', '0');
  try {
    const r = await fetch(`http://127.0.0.1:${WHISPER_PORT}/inference`, { method: 'POST', body: form, signal: AbortSignal.timeout(120_000) });
    const d = await r.json();
    if (!r.ok || d.error) throw new Error(d.error || `HTTP ${r.status}`);
    // Whisper marks silence and noise like "[BLANK_AUDIO]" or "(wind blowing)"; drop those.
    const text = String(d.text || '').replace(/\[[^\]]*\]|\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
    json(res, 200, { text });
  } catch (e) { json(res, 502, { error: 'Transcription failed: ' + e.message }); }
});

// ---------- server ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2' };

// ---------- login ----------
// The app is meant to be reachable from the internet, so some login method is required:
// email + password accounts (limited to NIMBUS_ALLOWED_EMAILS), or a single shared NIMBUS_PASSWORD.
const ACCOUNTS = ALLOWED_EMAILS.length > 0;
const AUTH_ON = !!(PASSWORD || ACCOUNTS);
if (!AUTH_ON && process.env.NIMBUS_ALLOW_NO_PASSWORD !== '1') {
  console.error('Set up a login before starting Nimbus: NIMBUS_PASSWORD, or NIMBUS_ALLOWED_EMAILS with locally provisioned accounts. See README.');
  process.exit(1);
}
db.exec('CREATE TABLE IF NOT EXISTS auth_sessions (token TEXT PRIMARY KEY, created_at INTEGER DEFAULT (unixepoch()))');
if (!q('PRAGMA table_info(auth_sessions)').all().some((c) => c.name === 'email')) db.exec("ALTER TABLE auth_sessions ADD COLUMN email TEXT DEFAULT ''");
db.exec('CREATE TABLE IF NOT EXISTS users (email TEXT PRIMARY KEY, salt TEXT NOT NULL, pw_hash TEXT NOT NULL, created_at INTEGER DEFAULT (unixepoch()))');
const hashPassword = (pw, salt) => crypto.scryptSync(String(pw), salt, 64).toString('hex');
const hash = (s) => crypto.createHash('sha256').update(String(s)).digest();
const authKeyFile=path.join(DATA_DIR,'auth-key.dpapi');
if(!fs.existsSync(authKeyFile))fs.writeFileSync(authKeyFile,await protect(crypto.randomBytes(32).toString('hex')),{mode:0o600});
const authKey=Buffer.from(await unprotect(fs.readFileSync(authKeyFile,'utf8')),'hex');
if(authKey.length!==32)throw new Error('Invalid local authentication key');
function credentialBinding(email=''){
  let material;
  if(email){const user=q('SELECT * FROM users WHERE email=?').get(email);if(!ACCOUNTS||!ALLOWED_EMAILS.includes(email)||!user)return null;material=['account',email,user.salt,user.pw_hash,user.totp_enabled||0,user.totp_enabled?user.totp_secret||'':''];}
  else{if(!PASSWORD||ACCOUNTS)return null;material=OWNER_MODE?['username-password-passkey',OWNER_USERNAME.toLowerCase(),PASSWORD,passkeys.version()]:['shared-password',PASSWORD];}
  return crypto.createHmac('sha256',authKey).update(JSON.stringify(material)).digest('hex');
}
const passkeys=OWNER_MODE?new PasskeyStore({db,rpOrigin:PASSKEY_ORIGIN,username:OWNER_USERNAME,binding:()=>credentialBinding('')}):null;
const sessions=new SessionStore({db,binding:credentialBinding});
const ownedScheduler=schedulerHost({db,
 port:config().scheduler?.ownedEnabled===true?createPrivateSchedulerPort('nimbus-owned'):null,
 enabled:config().scheduler?.ownedEnabled===true,
 authorize:req=>sameOriginRequest(req)===true && (adminAuth(req)===true || (OWNER_MODE && loggedIn(req)===true && req.user?.username===OWNER_USERNAME))===true,
 onError:()=>console.error('Owned scheduler pump held')});
for(const endpoint of ['create','tick'])route('POST','/private/scheduler/'+endpoint,ownedScheduler.handler);
// Lumos (iMessage) on Nimbus. The listener always runs on loopback so the relay can
// probe it; it accepts requests only while lumos.enabled is true.
const lumosContext=createLumosContext({db,getConfig:config,loadRoute:l=>loadLumosRoute(l),dataDir:DATA_DIR,redact});
// Voice (step 18): the screens talk to Nimbus over TLS; quick answers use a warm
// codex client kept in DATA_DIR/voice/quick. What the owner says is never logged.
const voiceQuickDir=path.join(DATA_DIR,'voice','quick');
fs.mkdirSync(voiceQuickDir,{recursive:true});
const speech=createSpeech({
  url:config().voice.speechUrl,
  key:async()=>String(await unprotectWindows(path.join(DATA_DIR,config().voice.speechKeyFile))).trim(),
  connect:()=>new Promise((resolve,reject)=>{
    execFile('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','RemoteSigned','-File',path.join(DATA_DIR,config().voice.connectScript)],{windowsHide:true,timeout:180000},error=>error?reject(error):resolve());
  }),
});
// Blender and other programs of the agents may borrow the graphics card of this PC from the model.
createGraphicsCard({dir:path.join(DATA_DIR,'graphics-card'),config}).start();
const knownCloud=createKnown(()=>cloudStatus());
// One and the same for the preparing (voice) and the using (turns): until 2026-12-29 the prepared client was never handed on.
const voiceWarm=createWarm({create:()=>new CodexClient({cwd:voiceQuickDir})});
// A movement that is missing in a sky is rendered by the tool of the animations; it asks for the graphics card itself. Only when nobody needs this PC.
const animationTool=(args,env={})=>new Promise((ok,no)=>execFile(process.execPath,['--no-warnings','make.mjs',...args],{cwd:path.join(DATA_DIR,'projects','lumos-display','animation'),windowsHide:true,maxBuffer:64*1024*1024,env:{...process.env,...env}},(e,out,err)=>e?no(new Error(String(err||e.message).trim().slice(-300))):ok(String(out))));
const repair={
  may:()=>!db.prepare("SELECT 1 FROM runs WHERE status IN ('running','routing','waiting_local','waiting_cloud','queued') LIMIT 1").get(),
  make:async(name,scene)=>{
    if(JSON.parse(await animationTool(['missing','--json'])).some(x=>x.name===name&&x.scene===scene))await animationTool(['scenes',name],{LUMOS_SCENES:scene});
    await animationTool(['give',name]);return fs.existsSync(path.join(DATA_DIR,'voice','moves',`${name}_${scene}.pack`))?'made':'not here';
  }};
const voice=createVoice({repair,prepareModels:()=>knownCloud.prepare(),db,getConfig:config,dataDir:DATA_DIR,lumos:()=>lumos,ownLife:text=>life.own(text,6000),overheard:text=>life.overheard(text),
  warm:voiceWarm,hike:({words,about,say})=>{const said=life.hike({words,about});return said?(say&&say.length>=8&&say.length<=220&&!/still on my way|about to set off/.test(said)?say:said):null;},
  speech,
  turns:createTurns({warm:voiceWarm,getConfig:config,cwd:voiceQuickDir,codexTurn,claudeTurn,nodeChat,
    cloudModel:async name=>resolveCloudModel(name,await knownCloud.get(),config()),
    claudeModel:name=>resolveClaudeModel(name,config())}),
});
const lumos=createLumos({oneChatContextHost:lumosContext.host,db,getConfig:config,loadRoute:l=>loadLumosRoute(l),dataDir:DATA_DIR,parseBot,stopRun,
  insertRun:args=>insertQueuedRun(db,args,redact),enqueue:runId=>enqueueCommittedRun(runId),
  memory:lumosMemoryHooks(),ownLife:text=>life.own(text),ownAnswer:(text,recent)=>life.reply(text,recent),goesOn:id=>selfRecovery.goesOn(id),
  planTiers:async()=>{const [openai,claude]=await Promise.all([cloudStatus(),claudeStatus()]);return [...(openai.subscription?openaiCatalogTiers(openai,config()):[]),...(claude.ok?claude.allowedTiers||[]:[])];},
  classify:async(system,prompt)=>{
    const c=config();
    if(anyNode(c))return (await (mainOn(c)?localChat:nodeChat)([{role:'system',content:system},{role:'user',content:prompt}],{c})).message.content;
    if((await claudeStatus()).ok)return claudeQuick({system,prompt,c});
    throw new Error('No topic classifier is available');
  },voiceReply:x=>voice.voiceReply(x)});
const lumosSchedules=createLumosSchedules({db,getConfig:config,send:async(text,tempGuid)=>{
  const l=config().lumos,r=loadLumosRoute(l);
  const response=await fetch(l.bridgeUrl+'/api/v1/message/text',{method:'POST',headers:{authorization:'Bearer '+r.token,'content-type':'application/json'},body:JSON.stringify({chatGuid:r.chat,message:text.slice(0,3900),tempGuid})});
  const ack=await response.json().catch(()=>({}));if(!response.ok||ack.status!==200)throw new Error('Bridge did not confirm the scheduled message');
  try{lumos.recordSent('sched:'+tempGuid,text);}catch(error){console.error('Lumos schedule record:',error.message);}
}});
setLumos(lumos);
listen((type,data)=>voice.event(type,data));
// History first, so a reply that was in progress can still be checked against it.
// ---------- watchdog (runtime/watchdog.js) ----------
const watchdog=createWatchdog({
  checks:ownChecks({config,lumos,pool:serverPool,backup:()=>({target:getSetting('backup_target'),lastSuccessAt:Number(getSetting('backup_last_ok')||0)}),startedAt:Date.parse(startedAt),cloudStatus,claudeStatus}),
  changed:()=>broadcast('state_changed',{}),
  // Backups already report in the chat of their own project. An open page may also show a notification of the system.
  told:({key,state,text,quiet})=>{const root=q("SELECT id FROM bots WHERE template='orchestrator' AND parent_bot_id IS NULL AND project_id IS NULL ORDER BY id LIMIT 1").get();const line=redact(text);console.info('Watchdog:',line);if(root&&!quiet)addMessage('bot:'+root.id,'system','note',line);broadcast('watch',{key,state,text:line});}
});
watchdog.start();
const watched=(res,work)=>Promise.resolve().then(work).then(value=>json(res,200,value),error=>json(res,error.statusCode||500,{error:error.message}));
route('GET','/api/watch',(req,res)=>json(res,200,watchdog.status()));
route('POST','/api/watch/check',(req,res)=>watched(res,()=>watchdog.sweep({force:true}).then(watchdog.status)));
route('POST','/api/watch',async(req,res)=>{const b=await body(req);return watched(res,()=>watchdog.add(b));});
route('PATCH','/api/watch/:key',async(req,res,p)=>{const {on}=await body(req);if(typeof on!=='boolean')return json(res,400,{error:'Choose on or off'});return watched(res,()=>{watchdog.turn(p.key,on);return watchdog.status();});});
route('DELETE','/api/watch/:key',(req,res,p)=>watched(res,()=>{watchdog.remove(p.key);return watchdog.status();}));
// The voice starts after lumos.start() has ended, also when that failed.
lumosContext.start().catch(error=>console.error('Lumos history:',error.message)).then(()=>lumos.start()).catch(error=>console.error('Lumos listener did not start:',error.message)).then(()=>voice.start()).then(()=>life.start()).then(startMonitor);
// Lumos on the monitor of this PC (runtime/lumos-monitor): a window like a screen, only for this PC. Without it everything else goes on.
async function startMonitor(){const v=config().voice;if(v.enabled!==true||!voice.status().listening)return;try{const m=await createMonitor({dataDir:DATA_DIR,door:v.port});voice.onStop(()=>m.stop());}catch(error){console.error('Lumos on the monitor:',error.message);}}
// Voice routes (step 18): only the owner, with a text of their own; codes and
// names of screens are never written to the log.
const voiceOwner=(req,res)=>adminAuth(req)||(OWNER_MODE?req.user?.username===OWNER_USERNAME:!ACCOUNTS)||(json(res,403,{error:'Only the owner may use the voice controls'}),false);
const voiceScreenError=(error,res)=>json(res,error.code==='unknown_code'||error.code==='not_found'?404:400,{error:error.message});
route('GET','/api/voice',async(req,res)=>{if(!voiceOwner(req,res))return;json(res,200,{...voice.status(),speech:await speech.ready(),screens:voice.screens.list(),waiting:voice.screens.waiting(),rights:config().voice.rights});});
route('POST','/api/voice/say',async(req,res)=>{if(!voiceOwner(req,res))return;const b=await body(req),s=(Array.isArray(b.sentences)?b.sentences:[]).filter(x=>typeof x==='string'&&x.trim()).slice(0,40).map(x=>x.slice(0,300));json(res,200,{ok:voice.say(s)});});
route('POST','/api/voice/approve',async(req,res)=>{if(!voiceOwner(req,res))return;const b=await body(req);try{json(res,200,voice.approveScreen(b.code,b.name));}catch(error){voiceScreenError(error,res);}});
route('POST','/api/voice/refuse',async(req,res)=>{if(!voiceOwner(req,res))return;const b=await body(req);json(res,200,{ok:voice.screens.refuse(b.code)===true});});
route('PATCH','/api/voice/screens/:id',async(req,res,p)=>{if(!voiceOwner(req,res))return;const b=await body(req);try{json(res,200,voice.updateScreen(Number(p.id),b));}catch(error){voiceScreenError(error,res);}});
route('DELETE','/api/voice/screens/:id',(req,res,p)=>{if(!voiceOwner(req,res))return;json(res,200,{ok:voice.removeScreen(Number(p.id))===true});});
lumosSchedules.start();
const LUMOS_BUILDER=53; // Display Designer: builds the animations, for the owner and for Lumos's own wishes
// Lumos's own life: he thinks when he is alone, on the local models; a cloud model reads it like a friend (runtime/lumos-self).
const life=createLife({db,dataDir:DATA_DIR,getConfig:config,owner:config().lumos?.ownerName||'Jesse',botId:config().lumos?.botId??45,life:()=>voice.life(),body:{can:()=>voice.can(),show:n=>voice.show(n),showing:()=>voice.showing(),feel:voice.feel},rest:restNode,tell:(id,text)=>lumos.tellOwner(id,text),web:createWeb({getConfig:config,dataDir:DATA_DIR,botId:config().lumos?.botId??45}),
  hands:{start:prompt=>runBot({botId:LUMOS_BUILDER,thread:'bot:'+LUMOS_BUILDER,prompt,source:'api',quiet:true}),result:id=>taskResult(id),stop:id=>stopRun(id)},chat:nodeChat,usage:getPlanUsage,
  friend:async(messages,signal,tools)=>(await codexTurn({model:resolveCloudModel('sol',await cloudStatus(),config()),effort:'low',instructions:'Answer only with the JSON that is asked for. Never call a tool.',messages,tools,callTool:async()=>({}),cwd:voiceQuickDir,signal,allowPaid:false})).text});
voice.onStop(()=>life.stop());voice.lately(()=>life.lately());
// The map of his mind (public/mind.html): the whole only when there is something new.
const mind=createMind({db,owner:config().lumos?.ownerName||'Jesse'});
route('GET','/api/lumos/mind',(req,res,p,url)=>{if(!voiceOwner(req,res))return;const mark=mind.mark();json(res,200,url.searchParams.get('mark')===mark?{mark}:{mark,...mind.read()});});
route('GET','/api/lumos/life',(req,res)=>{if(!voiceOwner(req,res))return;json(res,200,life.status());});
route('POST','/api/lumos/life',async(req,res)=>{if(!voiceOwner(req,res))return;const b=await body(req);if(b.work!==undefined){try{return json(res,200,{state:life.answer(b.work,b.answer)});}catch(error){return json(res,400,{error:error.message});}}if(b.lesson!==undefined){try{return json(res,200,{ok:life.forget(b.lesson)});}catch(error){return json(res,400,{error:error.message});}}if(typeof b.enabled!=='boolean')return json(res,400,{error:'enabled must be true or false'});json(res,200,{enabled:life.set(b.enabled)});});
route('GET','/api/lumos/status',(req,res)=>json(res,200,{...lumos.status(),context:lumosContext.status(),schedules:lumosSchedules.list(),schedulerLastTickAt:lumosSchedules.lastTickAt(),schedulesEnabled:config().lumos.schedulesEnabled}));
// The lumos-memory server's CLI modes (integration/lumos-memory/server.py).
function lumosMemoryHooks(){
  const py=lumosFolder('HermesPilot','integrations','.venv','Scripts','python.exe'),script=path.join(ROOT,'integration','lumos-memory','server.py'),home=path.join(DATA_DIR,'lumos','home');
  const run=(args,input,timeout)=>new Promise((resolve,reject)=>{
    if(!fs.existsSync(path.join(home,'current.json'))||!fs.existsSync(script))return resolve(null);
    const child=spawn(py,['-B',script,'--home',home,...args],{windowsHide:true,stdio:['pipe','pipe','ignore']});
    let out='';child.stdout.on('data',d=>{out+=d;});const timer=setTimeout(()=>{try{child.kill();}catch{}},timeout);
    child.on('error',e=>{clearTimeout(timer);reject(e);});child.on('close',()=>{clearTimeout(timer);try{resolve(JSON.parse(out.trim().split(/\r?\n/).at(-1)));}catch{resolve(null);}});
    child.stdin.on('error',()=>{});child.stdin.end(input||'');
  });
  return {
    // Recall only. Nothing saves the owner's messages as facts: durable facts come from the
    // reviewed memory pass, and the memory server refuses message-like facts itself.
    prefetch:async text=>((await run(['--prefetch',String(text).slice(0,2000)],'',6000))?.facts||[]).map(f=>f.content),
  };
}
// Create or refresh the Lumos worker from the current imported generation
// (bin/lumos-import.mjs). Returns the config fields to save.
function setupLumosWorker(){
  const pointer=path.join(DATA_DIR,'lumos','home','current.json');
  if(!fs.existsSync(pointer))throw new Error('Import Lumos state first (bin/lumos-import.mjs)');
  const home=JSON.parse(fs.readFileSync(pointer,'utf8')).path;
  const persona=fs.readFileSync(path.join(home,'persona','LUMOS.md'),'utf8');
  const tools=JSON.stringify([...new Set(['shell','exec_command','write_stdin','apply_patch','read_file','write_file','list_files','view_image','design_render','skills','update_plan','capabilities','request_tool','tool_request_status','browser','shared_note','ask_worker','memory_recall','openbubbles_operation','lumos_reminder','lumos_handoff','lumos_speak','code_search','research_search','research_fetch','scholar_search','knowledge_search','project_map','file_manifest'])].filter(n=>coreTools.some(t=>t.function.name===n)));
  const role=`Personal assistant for ${config().lumos.ownerName||'the owner'} over iMessage: research, writing, scheduling, media and PC operations`;
  let id=config().lumos.botId;
  if(id&&q('SELECT id FROM bots WHERE id=?').get(id))q('UPDATE bots SET name=?,role=?,instructions=?,tools=?,approval_rules=?,default_model=? WHERE id=?').run('Lumos',role,persona,tools,'[]','claude-sonnet',id);
  else id=Number(q("INSERT INTO bots (name, role, instructions, color, effort, shape, approval_rules, model, default_model, tools) VALUES (?,?,?,?,?,?,?,?,?,?)").run('Lumos',role,persona,'#c9b2e8','medium','blob','[]','auto','claude-sonnet',tools).lastInsertRowid);
  // Seed private working memory from the imported Hermes memory; the lumos-memory
  // connector keeps it current after each write.
  const read=f=>{try{return fs.readFileSync(path.join(home,'memories',f),'utf8').split('§').map(s=>s.trim()).filter(Boolean);}catch{return [];}};
  const mem=path.join(botDir(id),'MEMORY.md');
  if(!fs.existsSync(mem)||/^# What Lumos has learned\s*$/.test(fs.readFileSync(mem,'utf8')))fs.writeFileSync(mem,'## MEMORY\n'+read('MEMORY.md').map(s=>'- '+s).join('\n')+'\n\n## USER PROFILE\n'+read('USER.md').map(s=>'- '+s).join('\n')+'\n');
  writeBotBrief(parseBot(q('SELECT * FROM bots WHERE id=?').get(id)));
  let jobs=[];try{jobs=JSON.parse(fs.readFileSync(path.join(home,'schedules.json'),'utf8'));}catch{}
  for(const job of jobs)lumosSchedules.upsert({...job,enabled:false});
  writeLumosSkillsReview(home);
  // Quiet memory review: a reviewer with no tools and a validator that may only
  // use lumos-memory (scoped by bin/lumos-mcp.mjs). Different models by design.
  const helper=(key,name,role,model,instructions)=>{
    let hid=config().lumos[key];
    if(hid&&q('SELECT id FROM bots WHERE id=?').get(hid))q('UPDATE bots SET name=?,role=?,instructions=?,tools=?,approval_rules=?,model=?,default_model=? WHERE id=?').run(name,role,instructions,'[]','[]',model,model,hid);
    else hid=Number(q("INSERT INTO bots (name, role, instructions, color, effort, shape, approval_rules, model, default_model, tools) VALUES (?,?,?,?,?,?,?,?,?,?)").run(name,role,instructions,'#b8c4d8','medium','blob','[]',model,model,'[]').lastInsertRowid);
    writeBotBrief(parseBot(q('SELECT * FROM bots WHERE id=?').get(hid)));return hid;
  };
  const reviewerBotId=helper('reviewerBotId','Lumos memory reviewer','Quietly proposes durable memory updates from recent Lumos conversations','claude-sonnet','Propose memory updates only as JSON. Never message anyone. Never call tools.');
  const validatorBotId=helper('validatorBotId','Lumos memory validator','Independently checks proposed Lumos memory updates and applies only supported ones','terra','Validate proposals strictly against the supplied exchanges. Apply accepted ones only with the Lumos memory tools. Never message anyone.');
  broadcast('state_changed',{});
  return {botId:id,homeDir:home,reviewerBotId,validatorBotId};
}
// Classify every imported Hermes skill so Lumos (and the Skills team) know which
// can be followed as-is, which need Hermes tool names translated, and which need review.
function writeLumosSkillsReview(home){
  const {skills}=discoverSkills([path.join(home,'skills')],{limit:1000});
  const review=skills.map(s=>{
    // Only the apple/ category needs a Mac; elsewhere a passing macOS mention is not a blocker.
    const rel=path.relative(home,s.path).split(path.sep).join('/'),blockers=[...new Set(s.blockers||[])];
    const relevant=blockers.filter(b=>!/Apple|macOS/.test(b)),hermesOnly=relevant.length&&relevant.every(b=>/Hermes/.test(b));
    return {name:s.name,path:rel,class:/^skills\/apple\//.test(rel)?'unavailable':!relevant.length?'ready':hermesOnly?'adapt':'review',blockers};
  });
  fs.writeFileSync(path.join(home,'skills-review.json'),JSON.stringify({generatedAt:new Date().toISOString(),counts:review.reduce((a,r)=>(a[r.class]=(a[r.class]||0)+1,a),{}),skills:review},null,2));
}
// After a rollback to Hermes, list memory written on Nimbus since the import.
// Nothing is merged back automatically.
function writeLumosDivergence(home){
  const lines=['# Lumos memory written on Nimbus since the cutover','',`Generated ${new Date().toISOString()}. Review and copy anything worth keeping into the Hermes memory by hand.`,''];
  for(const f of ['MEMORY.md','USER.md']){
    const split=p=>{try{return fs.readFileSync(p,'utf8').split('§').map(s=>s.trim()).filter(Boolean);}catch{return [];}};
    const base=new Set(split(path.join(home,'baseline',f))),now=split(path.join(home,'memories',f));
    lines.push('## '+f,'',...now.filter(s=>!base.has(s)).map(s=>'- '+s),'');
  }
  fs.writeFileSync(path.join(home,'divergence-'+Date.now()+'.md'),lines.join('\n'));
}
// Local administration only: the cutover switch script turns Lumos on or off.
route('POST','/api/lumos/admin',async(req,res)=>{
  if(!adminAuth(req))return json(res,403,{error:'Local administration required'});
  const b=await body(req),patch={};
  if(typeof b.enable==='boolean')patch.enabled=b.enable;
  if(typeof b.schedules==='boolean')patch.schedulesEnabled=b.schedules;
  if(typeof b.botId==='number')patch.botId=b.botId;
  if(typeof b.homeDir==='string')patch.homeDir=b.homeDir;
  if(typeof b.python==='string')patch.python=b.python;
  if(b.setup===true){try{Object.assign(patch,setupLumosWorker());}catch(error){return json(res,400,{error:error.message});}}
  if(b.enable===false&&config().lumos.homeDir){try{writeLumosDivergence(config().lumos.homeDir);}catch(error){console.error('Lumos divergence report:',error.message);}}
  try{saveConfig({lumos:patch});}catch(error){return json(res,400,{error:error.message});}
  if(typeof b.schedules==='boolean')for(const job of lumosSchedules.list())lumosSchedules.setEnabled(job.id,b.schedules);
  json(res,200,{...(await lumos.reconfigure()),schedulesEnabled:config().lumos.schedulesEnabled});
});
const memoryPins={
    "home/state/brain-links/links.sqlite3":  "8a27698145538700a73a79f9970a22842f6214b39e5d68da3883942579af6e13",
    "integrations/openhuman_memory/chunks.db":  "10272d4e4d4aadc8c7360d5328a0d26052a6b1a182e5a2f1c44b0344075fe248",
    "home/memory_store.db":  "88c0940e091f1191359017fb810fb412bbd4382f6098c4f314630c038183ba96",
    "home/state.db":  "ec229fcde7f5ae372d18136a602fcf49a5bb08bf10e518520f7f1564d36b65d2",
    "integrations/openhuman_memory/memory.db":  "94fabec8a39eaae12e7b7a9000acedc369a22706bdb8ca53dd0c426b4be5aea0"
};
const memoryScopes=['memory:read','copied-attachment:read',...['brain','archive','sessions','relationships','chunks','topics','attachments'].map(s=>'memory:'+s+':read')];
const memoryEnabled=()=>OWNER_MODE&&!!credentialBinding('');
const memoryIntegration=OWNER_MODE?composeMemoryRoute({sessions,ownerId:OWNER_USERNAME,scopes:memoryScopes,pins:memoryPins,secureRequest,sameOriginRequest}):null;
configureMemoryWorkers({ownerId:OWNER_USERNAME,pins:memoryPins,scopes:memoryScopes,enabled:memoryEnabled,
 workerAllowed:(botId,runId)=>{
 const bot=q('SELECT * FROM bots WHERE id=?').get(botId),run=q('SELECT * FROM runs WHERE id=?').get(runId);
 return !!bot&&!!run&&run.bot_id===botId&&run.delegation_scope!=='conversation'&&JSON.parse(bot.tools||'[]').includes('memory_recall');
 }});
for(const operation of ['get','search','recall'])route('POST','/api/memory/'+operation,async(req,res)=>{
 if(!memoryIntegration||!memoryEnabled())return json(res,403,{error:'FORBIDDEN'});
 const original=req.url;req.url='/memory/'+operation;
 try{return await memoryIntegration(req,res);}finally{req.url=original;}
});
const branchHostSnapshots=new BranchHostSnapshot({db,sessions,sourceRoot:ROOT,checkpointRoot:path.join(DATA_DIR,'project-checkpoints'),ownerEmail:''});
configureBranchHost(branchHostSnapshots);
const branchHostHttp=branchHostApi(branchHostSnapshots,{sessionToken:cookieToken,sameOrigin:sameOriginRequest});
route('POST','/api/project-branch-scopes',async(req,res)=>{
 if(!OWNER_MODE)return json(res,403,{error:'Named authenticated owner session required'});
 if(!continuationOwner(req,res))return;
 try{
  const input=await body(req,32768);
  if(!continuationOwner(req,res))return;
  const result=branchHostHttp(req,input);
  // Commit precedes enqueue; dispatch revalidates all bindings. On an enqueue
  // error retain the single durable successor instead of creating another one.
  if(input.action==='activate')try{enqueueCommittedRun(result.runId);}catch(error){return json(res,409,{...result,held:true,error:redact(error.message)});}
  json(res,200,result??{ok:true});
 }catch(error){json(res,409,{error:redact(error.message)});}
});
const throttle=new LoginThrottle({db});
const clientIp=requestIp;
function cookie(req, name) {
  const m = (req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${name}=([^;]*)`));
  return m ? m[1] : null;
}
function cookieToken(req) {
  const t = cookie(req, isHttps(req)?'__Host-nimbus_session':'nimbus_session');
  return t && /^[a-f0-9]{64}$/.test(t) ? t : null;
}
// The signed-in owner, as opposed to a script or agent using the local admin token. With no
// sign-in configured, loggedIn() trusts any local process, so nobody counts as the owner.
function ownerRequest(req) { return AUTH_ON && !adminAuth(req) && loggedIn(req); }
function loggedIn(req) {
  if (!AUTH_ON) return directLocal(req);
  const t = cookieToken(req);
  const row = t && sessions.authenticate(t);
  if (row) {req.user = { email: row.email,...(OWNER_MODE?{username:OWNER_USERNAME}:{}) };req.sessionCreatedAt=row.createdAt;}
  return !!row;
}
function isHttps(req) {
  return secureRequest(req)||process.env.NIMBUS_SECURE_COOKIE==='1';
}
function newSessionCookie(req, email = '') {
  if(!AUTH_ON)return'nimbus_session=; Path=/; Max-Age=0';
  const token = sessions.issue(email),secure=isHttps(req);
  return `${secure?'__Host-nimbus_session':'nimbus_session'}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${sessions.absoluteSeconds}${secure?'; Secure':''}`;
}
function authLimitsAllowed(res,reservations,message){
  // A globally rejected request never reaches password/factor validation, so
  // it must not consume those smaller budgets and cause a second lockout.
  for(const reserve of reservations){
    const decision=reserve();if(decision.allowed)continue;
    res.setHeader('Retry-After',String(decision.retryAfter));json(res,429,{error:message});return false;
  }
  return true;
}
function reserveSignIn(req,res){
  return authLimitsAllowed(res,[()=>throttle.reserve('global-login',{limit:60,windowSeconds:60}),()=>throttle.reserve('ip:'+clientIp(req))],'Too many sign-in attempts. Try again later.');
}
function reserveFactorRequest(req,res,factor,verify=false){
  const checks=[()=>throttle.reserve('global-login',{limit:60,windowSeconds:60}),()=>throttle.reserve('ip:'+factor+'-requests:'+clientIp(req),{limit:60,windowSeconds:60})];
  // Options retrieval and cancelled native prompts are not password guesses.
  // Actual verification retains its own durable, pre-body eight-attempt limit.
  if(verify)checks.push(()=>throttle.reserve('ip:'+factor+'-factor:'+clientIp(req)));
  return authLimitsAllowed(res,checks,verify?'Too many verification attempts. Try again later.':'Too many authentication requests. Try again later.');
}
function completePassword(req,email){throttle.clear('ip:'+clientIp(req));throttle.clear('identity:'+(OWNER_MODE?OWNER_USERNAME.toLowerCase():email||'shared'));}
function completeSignIn(req,email){
  completePassword(req,email);
  for(const factor of ['passkey','mfa'])throttle.clear('ip:'+factor+'-factor:'+clientIp(req));
  if(email)throttle.clear('mfa:'+email);
}
const LOGIN_PAGE = fs.readFileSync(path.join(PUBLIC, 'login.html'));

route('POST', '/api/login', async (req, res) => {
  if(!reserveSignIn(req,res))return;
  const input=await body(req,16384);
  if(!input||typeof input!=='object'||Array.isArray(input)||typeof input.password!=='string'||input.password.length>1024||input.email!=null&&typeof input.email!=='string'||input.username!=null&&typeof input.username!=='string'||input.enrollmentToken!=null&&typeof input.enrollmentToken!=='string')return json(res,400,{error:'Invalid sign-in request'});
  const { email: rawEmail, password } = input;
  const email = String(rawEmail || '').trim().toLowerCase();
  if(email.length>320)return json(res,400,{error:'Invalid sign-in request'});
  const username=String(input.username||'').trim().toLowerCase();if(username.length>64||String(input.enrollmentToken||'').length>128)return json(res,400,{error:'Invalid sign-in request'});
  const identity=throttle.reserve('identity:'+(OWNER_MODE?OWNER_USERNAME.toLowerCase():email||'shared'));if(!identity.allowed){res.setHeader('Retry-After',String(identity.retryAfter));return json(res,429,{error:'Too many sign-in attempts. Try again later.'});}
  let ok = false;
  if (ACCOUNTS&&email) {
    const u = q('SELECT * FROM users WHERE email=?').get(email);
    // Hash even for unknown emails so response time doesn't reveal which accounts exist.
    const got = Buffer.from(hashPassword(password || '', u?.salt || 'x'), 'hex');
    ok = !!u && ALLOWED_EMAILS.includes(email) && crypto.timingSafeEqual(got, Buffer.from(u.pw_hash, 'hex'));
  } else if (!ACCOUNTS&&PASSWORD && password) {
    const passwordMatches=crypto.timingSafeEqual(hash(password),hash(PASSWORD));
    ok=passwordMatches&&(!OWNER_MODE||crypto.timingSafeEqual(hash(username),hash(OWNER_USERNAME.toLowerCase())));
  }
  if (!ok) {
    await new Promise((r) => setTimeout(r, 600));
    return json(res, 401, { error: 'Incorrect sign-in details' });
  }
  if(OWNER_MODE&&!passkeyOriginAllowed(req))return json(res,403,{error:'Use '+PASSKEY_ORIGIN+' to sign in with a passkey'});
  // A correct password resets only password counters. It never clears the
  // independent passkey/MFA verification budget or grants an app session.
  completePassword(req,email);
  if(OWNER_MODE){
    let kind='authenticate';
    // Only a never-enrolled owner may create its first key after the password.
    // The durable version closes this path permanently after first enrollment;
    // losing/removing credentials later never reopens password-only enrollment.
    if(passkeys.version()===0&&!passkeys.count())kind='register';
    else if(input.enrollmentToken){if(!passkeys.consumeBootstrap(input.enrollmentToken))return json(res,401,{error:'The owner recovery link expired or was already used. Create a new link on the Nimbus PC.'});kind='register';}
    else if(!passkeys.count())return json(res,403,{error:'Passkey recovery is required. Use an owner recovery link.'});
    const browserToken=crypto.randomBytes(32).toString('hex'),ticket=passkeys.begin({kind,browserToken});
    res.setHeader('set-cookie',preauthCookie(req,browserToken));
    return json(res,200,{passkeyRequired:true,ticket,enrollmentRequired:kind==='register'});
  }
  const acct = email && q('SELECT * FROM users WHERE email=?').get(email);
  if (acct?.totp_enabled) {
    if(!acct.totp_secret)return json(res,401,{error:'Account authentication requires local administrator repair'});
    // Password was right; the session is only issued after the authenticator code.
    const ticket = crypto.randomBytes(24).toString('hex');
    for(const [id,t] of mfaTickets)if(t.until<Date.now())mfaTickets.delete(id);
    mfaTickets.set(ticket, { email, binding:credentialBinding(email),until: Date.now() + 5 * 60_000, tries: 0 });
    return json(res, 200, { mfa: true, ticket });
  }
  completeSignIn(req,email);
  res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': newSessionCookie(req, email) });
  res.end('{"ok":true}');
});
// Server setting auth.passkeyOnlySignIn (default on): allow usernameless sign-in with only a user-verified passkey.
function passkeyOnlySignInEnabled(){return!/^(false|0|off|no)$/i.test(getSetting('auth.passkeyOnlySignIn').trim());}
route('GET', '/api/auth-methods', (req, res) => json(res, 200, { password: !!PASSWORD&&!ACCOUNTS, accounts: ACCOUNTS,signup:false,username:OWNER_MODE,passkeyRequired:OWNER_MODE,passkeyOrigin:OWNER_MODE?PASSKEY_ORIGIN:null,passkeySignIn:OWNER_MODE&&passkeyOnlySignInEnabled()&&passkeys.count()>0 }));
route('GET', '/api/https-port', (req, res) => json(res, 200, { port: HTTPS_PORT }));

// Passkeys are the required second factor for the named owner. A password
// success grants only a short-lived ceremony ticket, never an app session.
function passkeyOriginAllowed(req){return OWNER_MODE&&secureRequest(req)&&req.headers.origin===PASSKEY_ORIGIN;}
function preauthName(req){return isHttps(req)?'__Host-nimbus_preauth':'nimbus_preauth';}
function preauthCookie(req,token=''){
  return `${preauthName(req)}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${token?'300':'0'}${isHttps(req)?'; Secure':''}`;
}
function passkeyBodyValid(input){return input&&typeof input==='object'&&!Array.isArray(input)&&typeof input.ticket==='string'&&/^[a-f0-9]{64}$/.test(input.ticket);}
function passkeyCeremony(req,res,phase='options'){
  if(!passkeys){json(res,404,{error:'Passkeys are not configured'});return false;}
  if(!passkeyOriginAllowed(req)){json(res,403,{error:'Use '+PASSKEY_ORIGIN+' for passkeys'});return false;}
  return phase==='password'?reserveSignIn(req,res):reserveFactorRequest(req,res,'passkey',phase==='verify');
}
function passkeySignedIn(req,res){
  if(!passkeys){json(res,404,{error:'Passkeys are not configured'});return false;}
  if(!loggedIn(req)||Math.floor(Date.now()/1000)-(req.sessionCreatedAt||0)>300){json(res,401,{error:'Sign in again with your password and passkey before managing passkeys'});return false;}
  return true;
}
function passkeyPasswordValid(input){return input&&typeof input.password==='string'&&input.password.length<=1024&&crypto.timingSafeEqual(hash(input.password),hash(PASSWORD));}
route('POST','/api/admin/passkeys/enrollment-ticket',(req,res)=>{
  if(!adminAuth(req))return json(res,403,{error:'Local administration required'});
  if(!passkeys)return json(res,404,{error:'Username and passkey mode is not configured'});
  const token=passkeys.createBootstrap();
  json(res,200,{url:PASSKEY_ORIGIN+'/login?enroll='+token,expiresIn:900,requiresUsernameAndPassword:true});
});
route('GET','/api/passkeys',(req,res)=>json(res,200,passkeys?{available:true,required:true,username:OWNER_USERNAME,origin:PASSKEY_ORIGIN,passkeys:passkeys.list()}:{available:false,required:false,passkeys:[]}));
route('POST','/api/passkeys/enrollment/start',async(req,res)=>{
  if(!passkeyCeremony(req,res,'password'))return;
  const input=await body(req,16384);
  if(!passkeySignedIn(req,res))return;
  if(!passkeyPasswordValid(input))return json(res,401,{error:'Incorrect sign-in details'});
  completePassword(req,'');
  if(input.label!=null&&(typeof input.label!=='string'||input.label.length>80))return json(res,400,{error:'Passkey name must be at most 80 characters'});
  const browserToken=crypto.randomBytes(32).toString('hex'),sessionToken=cookieToken(req);
  const ticket=passkeys.begin({kind:'register',browserToken,label:input.label||'',authorized:()=>Boolean(sessions.authenticate(sessionToken,{touch:false}))});
  res.setHeader('set-cookie',preauthCookie(req,browserToken));json(res,200,{ticket});
});
for(const [kind,name] of [['authenticate','authentication'],['register','registration']]){
  route('POST',`/api/passkeys/${name}/options`,async(req,res)=>{
    if(!passkeyCeremony(req,res))return;
    const input=await body(req,16384);
    if(!passkeyBodyValid(input))return json(res,400,{error:'Invalid passkey request'});
    const browserToken=cookie(req,preauthName(req));
    const options=await (kind==='authenticate'?passkeys.authenticationOptions(input.ticket,browserToken):passkeys.registrationOptions(input.ticket,browserToken));
    json(res,200,options);
  });
  route('POST',`/api/passkeys/${name}/verify`,async(req,res)=>{
    if(!passkeyCeremony(req,res,'verify'))return;
    const input=await body(req,65536);
    if(!passkeyBodyValid(input)||!input.response||typeof input.response!=='object')return json(res,400,{error:'Invalid passkey response'});
    const browserToken=cookie(req,preauthName(req));
    const beforeVersion=passkeys.version();
    const result=await (kind==='authenticate'?passkeys.verifyAuthentication(input.ticket,browserToken,input.response):passkeys.verifyRegistration(input.ticket,browserToken,input.response,{label:input.label}));
    if(!result?.verified)return json(res,401,{error:'Passkey verification failed'});
    if(passkeys.version()!==beforeVersion+(kind==='register'?1:0))return json(res,401,{error:'Passkeys changed during sign-in. Start again.'});
    revalidateClients();completeSignIn(req,'');
    res.setHeader('set-cookie',[newSessionCookie(req,''),preauthCookie(req)]);json(res,200,{ok:true});
  });
}
// Usernameless sign-in: a discoverable passkey with required user verification (possession plus
// biometric/PIN) replaces username, password and the separate passkey step. It applies the same origin
// gate, request budgets and eight-attempt passkey lockout, and issues the same session as the full path.
route('POST','/api/passkeys/login/options',async(req,res)=>{
  if(passkeys&&!passkeyOnlySignInEnabled())return json(res,403,{error:'Sign in with passkey only is turned off. Use your username and password.'});
  if(!passkeyCeremony(req,res))return;
  await body(req,1024);
  const browserToken=crypto.randomBytes(32).toString('hex'),ticket=passkeys.begin({kind:'discover',browserToken});
  const options=await passkeys.discoverableOptions(ticket,browserToken);
  res.setHeader('set-cookie',preauthCookie(req,browserToken));json(res,200,{ticket,options});
});
route('POST','/api/passkeys/login/verify',async(req,res)=>{
  if(passkeys&&!passkeyOnlySignInEnabled())return json(res,403,{error:'Sign in with passkey only is turned off. Use your username and password.'});
  if(!passkeyCeremony(req,res,'verify'))return;
  const input=await body(req,65536);
  if(!passkeyBodyValid(input)||!input.response||typeof input.response!=='object')return json(res,400,{error:'Invalid passkey response'});
  const browserToken=cookie(req,preauthName(req)),beforeVersion=passkeys.version();
  const result=await passkeys.verifyDiscoverable(input.ticket,browserToken,input.response);
  if(!result?.verified)return json(res,401,{error:'Passkey verification failed'});
  if(passkeys.version()!==beforeVersion)return json(res,401,{error:'Passkeys changed during sign-in. Start again.'});
  revalidateClients();completeSignIn(req,'');
  res.setHeader('set-cookie',[newSessionCookie(req,''),preauthCookie(req)]);json(res,200,{ok:true,method:'passkey'});
});
// The passkey-only switch weakens sign-in, so it is gated like passkey management rather than exposed through the
// generic settings API: fresh session, current password, the same attempt budget, and never the local admin token.
route('GET','/api/auth/passkey-only',(req,res)=>{
  if(!passkeys)return json(res,404,{error:'Passkeys are not configured'});
  if(adminAuth(req)||!loggedIn(req))return json(res,adminAuth(req)?403:401,{error:'Sign in as the owner to view this setting'});
  json(res,200,{enabled:passkeyOnlySignInEnabled(),default:true,passkeys:passkeys.count()});
});
route('PUT','/api/auth/passkey-only',async(req,res)=>{
  if(adminAuth(req))return json(res,403,{error:'Changing passkey-only sign-in requires the signed-in owner, not local administration'});
  if(!passkeyCeremony(req,res,'password'))return;
  const input=await body(req,16384);
  if(!passkeySignedIn(req,res))return;
  if(!passkeyPasswordValid(input))return json(res,401,{error:'Incorrect sign-in details'});
  if(typeof input.enabled!=='boolean')return json(res,400,{error:'enabled must be true or false'});
  completePassword(req,'');
  setSetting('auth.passkeyOnlySignIn',String(input.enabled));
  broadcast('state_changed',{});
  json(res,200,{enabled:passkeyOnlySignInEnabled(),default:true,passkeys:passkeys.count()});
});
route('DELETE','/api/passkeys/:id',async(req,res,p)=>{
  if(!passkeyCeremony(req,res,'password'))return;
  const input=await body(req,16384);
  if(!passkeySignedIn(req,res))return;
  if(!passkeyPasswordValid(input))return json(res,401,{error:'Incorrect sign-in details'});
  completePassword(req,'');
  passkeys.remove(p.id);revalidateClients();
  res.setHeader('set-cookie',newSessionCookie(req,''));json(res,200,{ok:true});
});

// Provisioning is restricted to the protected local administrator interface;
// knowing an allowlisted email is never sufficient to claim that identity.
route('POST', '/api/signup', async (req, res) => {
  if(!adminAuth(req))return json(res,403,{error:'Account provisioning is local administration only'});
  if (!ACCOUNTS) return json(res, 404, { error: 'Sign-up is not enabled' });
  const { email: rawEmail, password } = await body(req,16384);
  const email = String(rawEmail || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json(res, 400, { error: 'Enter a valid email' });
  if (typeof password!=='string'||password.length<12||password.length>1024)return json(res,400,{error:'Account password must be 12–1024 characters'});
  if (!ALLOWED_EMAILS.includes(email)) {
    return json(res, 403, { error: "This email isn't allowed to use this Nimbus. Ask the owner to add it to NIMBUS_ALLOWED_EMAILS." });
  }
  if (q('SELECT 1 FROM users WHERE email=?').get(email)) return json(res, 409, { error: 'That email already has an account. Sign in instead.' });
  const salt = crypto.randomBytes(16).toString('hex');
  q('INSERT INTO users (email, salt, pw_hash) VALUES (?,?,?)').run(email, salt, hashPassword(password, salt));
  res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': newSessionCookie(req, email) });
  res.end('{"ok":true}');
});

// ---------- two-factor (authenticator app codes, RFC 6238 TOTP) ----------
for (const [col, def] of [['totp_secret', "''"], ['totp_enabled', '0'], ['recovery', "'[]'"]]) {
  if (!q('PRAGMA table_info(users)').all().some((c) => c.name === col)) db.exec(`ALTER TABLE users ADD COLUMN ${col} ${def === '0' ? 'INTEGER' : 'TEXT'} DEFAULT ${def}`);
}
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32(buf) {
  let bits = '', out = '';
  for (const b of buf) bits += b.toString(2).padStart(8, '0');
  for (let i = 0; i < bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)];
  return out;
}
function unbase32(str) {
  let bits = '';
  for (const ch of str.replace(/=+$/, '').toUpperCase()) bits += B32.indexOf(ch).toString(2).padStart(5, '0');
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}
function totp(secret, step) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', unbase32(secret)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0');
}
// Accepts the current 30-second code or its neighbours, to allow for clock drift.
function checkTotp(secret, code) {
  if(typeof secret!=='string'||!/^[A-Z2-7]{16,}$/.test(secret))return false;
  code = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(code)) return false;
  const now = Math.floor(Date.now() / 30000);
  return [-1, 0, 1].some((d) => crypto.timingSafeEqual(Buffer.from(totp(secret, now + d)), Buffer.from(code)));
}
// A one-time recovery code is consumed when used.
function useRecoveryCode(user, code) {
  const h = hash(String(code || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '')).toString('hex');
  const list = JSON.parse(user.recovery || '[]');
  if (!list.includes(h)) return false;
  q('UPDATE users SET recovery=? WHERE email=?').run(JSON.stringify(list.filter((x) => x !== h)), user.email);
  return true;
}
const mfaTickets = new Map(); // ticket -> { email, until, tries }
function currentUser(req) { return req.user?.email ? q('SELECT * FROM users WHERE email=?').get(req.user.email) : null; }

route('POST', '/api/login/mfa', async (req, res) => {
  if(!reserveFactorRequest(req,res,'mfa',true))return;
  const input=await body(req,16384);if(!input||typeof input.ticket!=='string'||typeof input.code!=='string')return json(res,400,{error:'Invalid verification request'});
  const { ticket, code } = input;
  const t = mfaTickets.get(String(ticket || ''));
  if (!t || t.until < Date.now()) { mfaTickets.delete(ticket); return json(res, 401, { error: 'Sign-in expired. Start again.', restart: true }); }
  const user = q('SELECT * FROM users WHERE email=?').get(t.email);
  if(!user?.totp_enabled||!user.totp_secret||!ALLOWED_EMAILS.includes(t.email)||t.binding!==credentialBinding(t.email)){mfaTickets.delete(ticket);return json(res,401,{error:'Sign-in details changed. Start again.',restart:true});}
  const factorLimit=throttle.reserve('mfa:'+t.email);if(!factorLimit.allowed){res.setHeader('Retry-After',String(factorLimit.retryAfter));return json(res,429,{error:'Too many verification attempts. Try again later.'});}
  const ok = user && (checkTotp(user.totp_secret, code) || useRecoveryCode(user, code));
  if (!ok) {
    if (++t.tries >= 5) { mfaTickets.delete(ticket); return json(res, 401, { error: 'Too many wrong codes. Start again.', restart: true }); }
    await new Promise((r) => setTimeout(r, 600));
    return json(res, 401, { error: 'Wrong code' });
  }
  mfaTickets.delete(ticket);
  completeSignIn(req,t.email);
  res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': newSessionCookie(req, t.email) });
  res.end('{"ok":true}');
});
route('GET', '/api/mfa', (req, res) => {
  const u = currentUser(req);
  json(res, 200, { available: !!u, enabled: !!u?.totp_enabled, recoveryLeft: u ? JSON.parse(u.recovery || '[]').length : 0 });
});
route('POST', '/api/mfa/setup', (req, res) => {
  const u = currentUser(req);
  if (!u) return json(res, 400, { error: 'Two-factor is for email + password accounts.' });
  if(Math.floor(Date.now()/1000)-(req.sessionCreatedAt||0)>300)return json(res,401,{error:'Sign in again before changing authentication'});
  if (u.totp_enabled) return json(res, 400, { error: 'Two-factor is already on' });
  const secret = base32(crypto.randomBytes(20));
  q('UPDATE users SET totp_secret=? WHERE email=?').run(secret, u.email);
  const uri = `otpauth://totp/Nimbus:${encodeURIComponent(u.email)}?secret=${secret}&issuer=Nimbus&algorithm=SHA1&digits=6&period=30`;
  json(res, 200, { secret, uri });
});
route('POST', '/api/mfa/enable', async (req, res) => {
  const input=await body(req,16384);
  // Recheck after the asynchronous body read: logout or a credential change
  // must not let an in-flight request resurrect an invalidated session.
  if(!loggedIn(req))return json(res,401,{error:'Sign in again before changing authentication'});
  const u = currentUser(req);
  if (!u?.totp_secret) return json(res, 400, { error: 'Start setup first' });
  if(u.totp_enabled)return json(res,400,{error:'Two-factor is already on'});
  if(Math.floor(Date.now()/1000)-(req.sessionCreatedAt||0)>300)return json(res,401,{error:'Sign in again before changing authentication'});
  if (!checkTotp(u.totp_secret, input?.code)) return json(res, 400, { error: 'That code didn’t match. Check your phone’s time is correct and try the newest code.' });
  const codes = Array.from({ length: 8 }, () => crypto.randomBytes(5).toString('hex'));
  q('UPDATE users SET totp_enabled=1, recovery=? WHERE email=?').run(JSON.stringify(codes.map((c) => hash(c).toString('hex'))), u.email);
  revalidateClients();res.setHeader('set-cookie',newSessionCookie(req,u.email));
  json(res, 200, { recovery: codes.map((c) => c.slice(0, 5) + '-' + c.slice(5)) });
});
route('POST', '/api/mfa/disable', async (req, res) => {
  const input=await body(req,16384);
  if(!loggedIn(req))return json(res,401,{error:'Sign in again before changing authentication'});
  const u = currentUser(req);
  if (!u?.totp_enabled) return json(res, 400, { error: 'Two-factor is not on' });
  if(!input||typeof input.password!=='string'||input.password.length>1024||typeof input.code!=='string')return json(res,400,{error:'Wrong password or code'});
  const { password, code } = input;
  const pwOk = crypto.timingSafeEqual(Buffer.from(hashPassword(password || '', u.salt), 'hex'), Buffer.from(u.pw_hash, 'hex'));
  if (!pwOk || !(checkTotp(u.totp_secret, code) || useRecoveryCode(u, code))) return json(res, 400, { error: 'Wrong password or code' });
  q("UPDATE users SET totp_enabled=0, totp_secret='', recovery='[]' WHERE email=?").run(u.email);
  revalidateClients();res.setHeader('set-cookie',newSessionCookie(req,u.email));
  json(res, 200, { ok: true });
});
route('POST', '/api/logout', (req, res) => {
  const t = cookieToken(req);
  if (t) {sessions.revoke(t);revokeClients(t);}
  res.writeHead(200, { 'content-type': 'application/json', 'clear-site-data':'"cache"', 'set-cookie': ['nimbus_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0',...(isHttps(req)?['__Host-nimbus_session=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0']:[]),...(OWNER_MODE?[preauthCookie(req)]:[])] });
  res.end('{"ok":true}');
});

// Local admin access for scripts and bots on this server (bin/nimbus.mjs). The token file is
// readable only by the Nimbus user, and the header is honoured only from localhost.
const ADMIN_TOKEN_FILE = path.join(DATA_DIR, 'admin.token');
if (!fs.existsSync(ADMIN_TOKEN_FILE)) fs.writeFileSync(ADMIN_TOKEN_FILE, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
const ADMIN_TOKEN = fs.readFileSync(ADMIN_TOKEN_FILE, 'utf8').trim();
function adminAuth(req) {
  const t = String(req.headers['x-nimbus-admin'] || '');
  return t.length === ADMIN_TOKEN.length && crypto.timingSafeEqual(Buffer.from(t), Buffer.from(ADMIN_TOKEN))
    && directLocal(req);
}

const OPEN_PATHS = new Set(['/health', '/local-login', '/nimbus.webp', '/login', '/api/login', '/api/login/mfa', '/api/auth-methods', '/api/passkeys/authentication/options','/api/passkeys/login/options','/api/passkeys/login/verify','/api/passkeys/authentication/verify','/api/passkeys/registration/options','/api/passkeys/registration/verify','/vendor/simplewebauthn-browser.js','/passkeys.js','/icon.svg', '/icon-192.png','/icon-512.png','/apple-touch-icon.png','/offline.html','/sw.js','/pwa.js','/manifest.webmanifest', '/styles.css', '/design.css', '/parts.css', '/mobile.css', '/fonts/InterVariable.woff2', '/fonts/JetBrainsMono-Regular.woff2', '/fonts/JetBrainsMono-Medium.woff2', WBA_DIRECTORY, '/agent', '/agent/check']);
function checkAuth(req, res, url) {
  if(!AUTH_ON&&!directLocal(req)){json(res,503,{error:'Authentication must be configured before remote access'});return false;}
  if(!directLocal(req)&&!secureRequest(req)){json(res,403,{error:'HTTPS is required'});return false;}
  if(!['GET','HEAD','OPTIONS'].includes(req.method)&&!sameOriginRequest(req)){json(res,403,{error:'Cross-origin request rejected'});return false;}
  if (OPEN_PATHS.has(url.pathname) || adminAuth(req) || loggedIn(req)) {
    // Mutating API calls must be JSON: blocks form-based cross-site requests.
    if (req.method !== 'GET' && url.pathname.startsWith('/api/') && !String(req.headers['content-type']).includes('application/json')) {
      json(res, 415, { error: 'JSON required' }); return false;
    }
    return true;
  }
  if (url.pathname.startsWith('/api/')) { json(res, 401, { error: 'login required' }); return false; }
  res.writeHead(302, { location: '/login' }); res.end();
  return false;
}

// ---------- bot desktop proxy ----------
// The desktop on the computer VM uses HTTP basic auth, which browsers won't prompt for inside a
// cross-origin iframe. Nimbus serves it at /computer/<botId>/ instead and adds the credentials itself,
// so only someone logged in to Nimbus can see a bot's screen. WebSockets (the live screen) go through too.
async function handle(req, res) {
  try {
    const nonce=crypto.randomBytes(18).toString('base64');
    res.setHeader('x-frame-options','DENY');res.setHeader('x-content-type-options','nosniff');res.setHeader('referrer-policy','same-origin');
    res.setHeader('permissions-policy','camera=(), geolocation=(), microphone=(self)');
    res.setHeader('cache-control','no-store');
    res.setHeader('content-security-policy',`default-src 'self'; script-src 'self' 'nonce-${nonce}'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: blob:; connect-src 'self'; media-src 'self' blob:; worker-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`);
    if(secureRequest(req))res.setHeader('strict-transport-security','max-age=31536000');
    const url = new URL(req.url, 'http://x');
    if (!checkAuth(req, res, url)) return;
    if (url.pathname === '/login') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(LOGIN_PAGE.toString('utf8').replaceAll('<script>',`<script nonce="${nonce}">`)); }
    for (const r of routes) {
      const m = r.method === req.method && url.pathname.match(r.re);
      if (m) return await r.fn(req, res, m.groups || {}, url);
    }
    if (req.method !== 'GET' || url.pathname.startsWith('/api/')) return json(res, 404, { error: 'not found' });
    let file = path.join(PUBLIC, path.normalize(url.pathname).replace(/^(\.\.[/\\])+/, ''));
    if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(PUBLIC, 'index.html');
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'x-frame-options': 'DENY', 'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin', 'cache-control': 'no-store' });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    if (!res.headersSent) json(res, e.statusCode||500, { error: e.statusCode?e.message:'Request could not be completed' });
  }
}
const server = http.createServer(handle);
server.requestTimeout=30000;server.headersTimeout=15000;server.keepAliveTimeout=5000;server.maxRequestsPerSocket=100;

// HTTPS on a second port with a self-signed certificate made on first start (data/tls). Browsers only
// allow some features on secure pages: bot desktops (video decoding) and phone notifications need it.
// The certificate covers this server's IPs and hostname, and is remade when they change.
const HTTPS_PORT = Number(process.env.NIMBUS_HTTPS_PORT ?? 0);
function tlsFiles() {
  const dir = path.join(DATA_DIR, 'tls'); fs.mkdirSync(dir, { recursive: true });
  const key = path.join(dir, 'key.pem'), cert = path.join(dir, 'cert.pem'), names = path.join(dir, 'names.txt');
  const ips = Object.values(os.networkInterfaces()).flat().filter((i) => i && !i.internal && i.family === 'IPv4').map((i) => i.address);
  const san = ['DNS:localhost', `DNS:${os.hostname()}`, 'IP:127.0.0.1', ...ips.map((ip) => `IP:${ip}`)].join(',');
  if (!fs.existsSync(cert) || !fs.existsSync(names) || fs.readFileSync(names, 'utf8') !== san) {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-days', '3650', '-keyout', key, '-out', cert,
      '-subj', '/CN=Nimbus', '-addext', `subjectAltName=${san}`], { stdio: 'ignore', windowsHide: true });
    fs.chmodSync(key, 0o600); fs.writeFileSync(names, san);
  }
  return { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
}
if (HTTPS_PORT) {
  try {
    const secure = https.createServer(tlsFiles(), handle);
    secure.requestTimeout=30000;secure.headersTimeout=15000;secure.keepAliveTimeout=5000;secure.maxRequestsPerSocket=100;
    secure.on('error', (e) => console.error(`HTTPS not started: ${e.message}`));
    secure.listen(HTTPS_PORT, HOST, () => console.log(`Nimbus HTTPS at https://<this server>:${HTTPS_PORT} (self-signed certificate)`));
  } catch (e) { console.error(`HTTPS not started: ${e.message}`); }
}
server.listen(PORT, HOST, () => {
  configureSuccessorHost(principal=>{
    if(principal?.kind==='local-admin')return principal.id==='local-admin'&&principal.binding===crypto.createHash('sha256').update(ADMIN_TOKEN).digest('hex');
    if(!OWNER_MODE||principal?.kind!=='named-owner'||principal.id!==OWNER_USERNAME||principal.binding!==credentialBinding(''))return false;
    const session=q('SELECT * FROM auth_sessions WHERE token=?').get(principal.sessionHash),now=Math.floor(Date.now()/1000);
    return !!session&&session.binding===principal.binding&&now-session.created_at<sessions.absoluteSeconds&&now-session.last_seen<sessions.idleSeconds;
  });
  recoverRuns();
  ownedScheduler.start();
  maintenance.confirmBoot(bootSourceHash);
  reconcileProjectSuccessorHandoffs(bootSourceHash);
  startToolDevelopment(bootSourceHash);
  const shown = ['0.0.0.0', '::'].includes(HOST) ? 'localhost' : HOST;
  console.log(`Nimbus running at http://${shown}:${PORT}${shown !== HOST ? ` (listening on all interfaces, ${HOST})` : ''}`);
});

let closing=false;
async function shutdown(code=0) { if(closing)return;closing=true;watchdog.stop();stopPoolWatch();server.close();await voice.stop().catch(()=>{});await lumos.stop().catch(()=>{});await lumosContext.stop().catch(()=>{});await lumosSchedules.stop().catch(()=>{});await ownedScheduler.stop();await drainRuntime();await terminals.close();await closeLocalService();await connectors.close();await browsers.close();db.close();process.exit(code); }
process.on('SIGTERM',()=>shutdown());
process.on('SIGINT',()=>shutdown());
