import fs from 'node:fs';
import { createHash } from 'node:crypto';
import {validateMcpScopes,policyHash,policyView} from './mcp-scope.js';
import path from 'node:path';
import {validateNodes} from './node-config.js';
import {VOICE_DEFAULTS, validateVoice} from './voice-config.js';
import { fileURLToPath } from 'node:url';
// Stands alone on purpose: this file is also used without the rest of the program.
const LUMOS_FOLDER = path.resolve(process.env.NIMBUS_DATA || './data', 'hermes');
// Lumos (iMessage) connection settings; file-only (see runtime/lumos-config.js).
export const LUMOS_DEFAULTS={
  enabled:false,
  ingressPort:8646,
  bridgeUrl:'http://127.0.0.1:12345',
  bridgeConfigPath:path.join(LUMOS_FOLDER,'OpenBubblesResearch','bridge','config.json'),
  ownerConfigPath:path.join(LUMOS_FOLDER,'HermesPilot','route.json'),
  completeUrl:'http://127.0.0.1:12436/complete',
  botId:null,
  homeDir:'',
  // How prompts refer to the person Lumos serves ("the owner's message"); set a first name in nimbus.config.json.
  ownerName:'the owner',
  schedulesEnabled:false,
  python:'',
  topicTimeoutSeconds:12,
  // Lumos 2.0. oneChat: one lasting conversation. oneChatDatabaseContext: look up earlier messages.
  // batchMessages: messages sent together become one request with one reply.
  oneChat:false,
  oneChatDatabaseContext:false,
  batchMessages:false,
  reviewerBotId:null,
  validatorBotId:null,
  reviewEvery:3,
  // Local voice server (OpenAI-compatible POST /v1/audio/speech). Empty = no voice replies.
  voice:{url:'',model:'',voice:'',ffmpeg:'C:/FFMPEG/bin/ffmpeg.exe'},
};
const loopback=(value,label)=>{
  let url;try{url=new URL(value);}catch{throw new Error(`Invalid Lumos ${label}`);}
  if(url.protocol!=='http:'||url.hostname!=='127.0.0.1'||url.username||url.password)throw new Error(`Lumos ${label} must be a loopback http URL`);
};
export function validateLumosConfig(l){
  if(typeof l?.enabled!=='boolean'||typeof l.schedulesEnabled!=='boolean')throw new Error('Lumos enabled and schedulesEnabled must be booleans');
  for(const key of ['oneChat','oneChatDatabaseContext','batchMessages'])if(typeof l[key]!=='boolean')throw new Error(`Lumos ${key} must be true or false`);
  if(!Number.isInteger(l.ingressPort)||l.ingressPort<1024||l.ingressPort>65535)throw new Error('Invalid Lumos ingress port');
  loopback(l.bridgeUrl,'bridge URL');loopback(l.completeUrl,'completion URL');
  if(l.botId!==null&&(!Number.isSafeInteger(l.botId)||l.botId<1))throw new Error('Invalid Lumos worker id');
  for(const key of ['bridgeConfigPath','ownerConfigPath','homeDir','python'])if(typeof l[key]!=='string')throw new Error(`Invalid Lumos ${key}`);
  if(typeof l.ownerName!=='string'||!/^[^\x00-\x1f\x7f<>]{1,40}$/.test(l.ownerName.trim()))throw new Error('Invalid Lumos ownerName');
  if(!Number.isFinite(l.topicTimeoutSeconds)||l.topicTimeoutSeconds<2||l.topicTimeoutSeconds>20)throw new Error('Invalid Lumos topic timeout');
  if(!l.voice||typeof l.voice!=='object'||['url','model','voice','ffmpeg'].some(k=>typeof l.voice[k]!=='string'))throw new Error('Invalid Lumos voice settings');
  if(l.voice.url){let u;try{u=new URL(l.voice.url);}catch{throw new Error('Invalid Lumos voice server URL');}if(!['http:','https:'].includes(u.protocol)||u.username||u.password)throw new Error('Lumos voice server URL must be http(s) without credentials');}
  if(l.enabled&&(!l.botId||!l.homeDir))throw new Error('Lumos needs botId and homeDir before it can be enabled');
  return l;
}

export const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const configOverridePresent = Object.hasOwn(process.env, 'NIMBUS_CONFIG');
export const CONFIG_FILE = path.resolve(process.env.NIMBUS_CONFIG || path.join(ROOT, 'nimbus.config.json'));
// Observed raw-file identity, not parsed settings or a CAS guarantee.
export function configIdentity() {
  let rawFileSha256 = null, readState = 'ok';
  try { rawFileSha256 = createHash('sha256').update(fs.readFileSync(CONFIG_FILE)).digest('hex'); }
  catch (error) { readState = error.code === 'ENOENT' ? 'missing' : 'unreadable'; }
  return { resolvedPath: CONFIG_FILE, overridePresent: configOverridePresent,
    rawFileSha256, readState, pid: process.pid };
}
export const defaults = {
  version: 1,
  cloud: { enabled: true, codexBin: 'auto', maxConcurrent: 3,
    models: { luna: 'auto', terra: 'auto', sol: 'auto', astra: 'auto' } },
  // Claude subscription through Claude Code, used beside Codex (never instead of it).
  // Lumos (iMessage) on Nimbus. Off until the cutover switch enables it.
  lumos: LUMOS_DEFAULTS,
  voice: VOICE_DEFAULTS,
  claude: { enabled: true, bin: 'auto', maxConcurrent: 2, disabledTiers: [],
    models: { 'claude-haiku': 'auto', 'claude-sonnet': 'auto', 'claude-opus': 'auto', 'claude-fable': 'auto' } },
  // Local inference is Unsloth Studio's OpenAI-compatible API. `managed` lets Nimbus start the
  // Unsloth API server and load `model` itself; unknown legacy keys under it are ignored.
  local: { enabled: true, baseUrl: 'http://127.0.0.1:8888/v1', model: 'lmstudio-community/gemma-4-E4B-it-GGUF',
    approvedModels: ['lmstudio-community/gemma-4-E4B-it-GGUF'], reuseLoaded:true,
    managed:{enabled:true,unslothBin:'auto',autoStart:true,startTimeoutSeconds:120,loadTimeoutSeconds:300,loadContextTokens:131072,idleUnloadMinutes:0},
    contextTokens: 131072, maxConcurrent: 1, resourceCeiling: 90, timeoutSeconds: 240,
    tokenEnv: 'NIMBUS_LOCAL_TOKEN', tokenDpapiFile: '', healthUrl: 'http://127.0.0.1:8888/api/health' },
  // cloudBotIds: the only agents that may use ChatGPT and Claude; every other agent stays on local
  // models. null means every agent may.
  routing: { routerModel: '', cloudFallbackTier:'luna', maxAttempts: 4, localWaitSeconds: 300, providerRanking: {}, cloudBotIds: null },
  // Paid usage (Claude extra usage, purchased Codex credits) is never used unless the owner turns it on,
  // here for every agent or per agent with the allow_paid_usage setting.
  billing: { allowPaidUsage: false },
  workers: { maxConcurrent: 4, executionMode: 'bounded', maxSteps: 32, timeoutMinutes: 45, approvalPollMs: 500, permissionMode: 'rules' },
  toolDevelopment: { maxAutomaticContinuations: 3, maxAutomaticRepairs: 2 },
  context: { automaticCompression: true, maxHistoryChars: 240000, maxToolChars: 12000 },
  browser: { enabled: true, headless: true, channel: '', maxGroups: 12, maxTabsPerGroup: 8 },
  // Backups. keep: good backups that stay, per day, week and month. lumosFolder: the folder of Lumos, used by the whole program (runtime/lumos-folder.js).
  // extraFolders: more folders to save, [{name, path}]. leftOut: paths never saved. optional: paths of other
  // projects; when one of them cannot be saved, the backup only mentions it.
  backup: { keep: { daily: 14, weekly: 8, monthly: 12 }, lumosFolder: '', extraFolders: [], leftOut: [], optional: [] },
  pictures: { enabled: true }, // agents may make pictures on the ChatGPT plan (runtime/pictures.js)
  mcpServers: {},
  mcpScopeGroups: {},
};
function merge(base, incoming) {
  const out = structuredClone(base);
  for (const [key, value] of Object.entries(incoming || {})) {
    if (['__proto__', 'prototype', 'constructor'].includes(key)) throw new Error('Invalid configuration key');
    out[key] = value && typeof value === 'object' && !Array.isArray(value) && base[key] && typeof base[key] === 'object'
      ? merge(base[key], value) : value;
  }
  return out;
}
export function validateConfig(c) {
  if(typeof c.local?.enabled!=='boolean')throw new Error('Local models enabled must be a boolean');
  if(typeof c.context.automaticCompression!=='boolean')throw new Error('Automatic context compression must be a boolean');
  for(const [key,min,max] of [['maxHistoryChars',24000,900000],['maxToolChars',256,32000]])if(!Number.isSafeInteger(c.context[key])||c.context[key]<min||c.context[key]>max)throw new Error(`Invalid context ${key}`);
  for(const value of [c.toolDevelopment.maxAutomaticContinuations,c.toolDevelopment.maxAutomaticRepairs])if(!Number.isInteger(value)||value<0||value>10)throw new Error('Automatic tool recovery limits must be integers from 0 to 10');
  if(c.local.serverIdleMinutes!=null && (!c.local.external||!Number.isInteger(c.local.serverIdleMinutes)||c.local.serverIdleMinutes<1||c.local.serverIdleMinutes>1440))throw new Error('Invalid server model idle timeout');
  if(c.local.serverName!=null && (typeof c.local.serverName!=='string'||c.local.serverName.length>60))throw new Error('Invalid model server name');
  if(c.local.agentTemperature!=null && (!Number.isFinite(c.local.agentTemperature)||c.local.agentTemperature<0||c.local.agentTemperature>2))throw new Error('Invalid local agent temperature');
  for(const field of ['maxDelegatedActions','inspectionLimit']){
    const n=c.workers[field];
    if(n!=null && (!Number.isSafeInteger(n)||n<1||n>1000000))throw new Error('Invalid worker '+field);
  }
  if(c.workers.strictChecks!=null && typeof c.workers.strictChecks!=='boolean')throw new Error('Invalid strict check setting');
  if(c.workers.autoResolveBlockers!=null && typeof c.workers.autoResolveBlockers!=='boolean')throw new Error('Invalid blocker recovery setting');
  if(c.local.external && (c.local.managed.enabled || c.local.managed.autoStart))throw new Error('An external inference server cannot auto-start on this PC');
  if(c.local.mainEnabled!=null && typeof c.local.mainEnabled!=='boolean')throw new Error('local.mainEnabled must be true or false');
  const fast=c.local.fast;
  if(fast!=null && (typeof fast.enabled!=='boolean'||fast.enabled&&(!Number.isInteger(fast.port)||fast.port<1024||fast.port>65535||
     typeof fast.model!=='string'||!fast.model.trim()||Number(new URL(c.local.baseUrl).port)===fast.port)))throw new Error('Invalid fast model endpoint');
  validateNodes(c);
  validateMcpScopes(c);
  validateLumosConfig(c.lumos);
  if(typeof c.pictures?.enabled!=='boolean')throw new Error('pictures.enabled must be true or false');
  validateVoice(c.voice);
  if (!['bounded','progress'].includes(c.workers.executionMode)) throw new Error('Invalid execution mode');
  if (!['rules', 'all'].includes(c.workers?.permissionMode)) throw new Error('Invalid worker permission mode');
  for (const [label, value, min, max] of [
    ['local concurrency', c.local.maxConcurrent, 1, 1], ['worker concurrency', c.workers.maxConcurrent, 1, 32],
    ['cloud concurrency', c.cloud.maxConcurrent, 1, 16], ['resource ceiling', c.local.resourceCeiling, 10, 90],
    ['maximum steps', c.workers.maxSteps, 1, 200], ['context size', c.local.contextTokens, 4096, 1000000],
    ['local timeout', c.local.timeoutSeconds, 5, 1800], ['local wait', c.routing.localWaitSeconds, 1, 3600],
    ['worker timeout', c.workers.timeoutMinutes, 1, 1440], ['browser groups', c.browser.maxGroups, 1, 64],
    ['tabs per group', c.browser.maxTabsPerGroup, 1, 64], ['model attempts',c.routing.maxAttempts,1,5],
    ['Unsloth start timeout',c.local.managed.startTimeoutSeconds,5,900],['Unsloth load timeout',c.local.managed.loadTimeoutSeconds,10,3600],
    ['Unsloth load context',c.local.managed.loadContextTokens,2048,1000000],['Unsloth idle unload minutes',c.local.managed.idleUnloadMinutes,0,1440]
  ]) if (!Number.isFinite(value) || value < min || value > max) throw new Error(`Invalid ${label}`);
  const url = new URL(c.local.baseUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Invalid local inference URL');
  if (!Object.keys(c.cloud.models).every(k => ['luna', 'terra', 'sol', 'astra'].includes(k))) throw new Error('Unknown model tier');
  if(!['luna','terra','sol','astra'].includes(c.routing.cloudFallbackTier))throw new Error('Invalid cloud fallback tier');
  if(c.routing.cloudBotIds!==null&&(!Array.isArray(c.routing.cloudBotIds)||c.routing.cloudBotIds.some(id=>!Number.isSafeInteger(id)||id<1)))throw new Error('routing.cloudBotIds must be null or a list of agent ids');
  if(typeof c.claude?.enabled!=='boolean')throw new Error('Claude enabled must be a boolean');
  {const b=c.backup,full=p=>typeof p==='string'&&path.isAbsolute(p);
    for(const k of ['daily','weekly','monthly'])if(!Number.isSafeInteger(b?.keep?.[k])||b.keep[k]<1||b.keep[k]>366)throw new Error(`backup.keep.${k} must be a whole number from 1 to 366`);
    if(b.lumosFolder!==''&&!full(b.lumosFolder))throw new Error('backup.lumosFolder must be empty or a full path');
    for(const k of ['leftOut','optional'])if(!Array.isArray(b[k])||!b[k].every(full))throw new Error(`backup.${k} must list full paths`);
    if(!Array.isArray(b.extraFolders)||b.extraFolders.some(f=>!/^[\w-]{1,40}$/.test(f?.name||'')||!full(f.path)))throw new Error('backup.extraFolders must list folders with a name and a full path');}
  if(!Number.isInteger(c.claude.maxConcurrent)||c.claude.maxConcurrent<1||c.claude.maxConcurrent>16)throw new Error('Invalid Claude concurrency');
  const claudeTiers=['claude-haiku','claude-sonnet','claude-opus','claude-fable'];
  if(!Object.keys(c.claude.models||{}).every(k=>claudeTiers.includes(k))||!Array.isArray(c.claude.disabledTiers)||c.claude.disabledTiers.some(t=>!claudeTiers.includes(t)))throw new Error('Unknown Claude model tier');
  const rankable=['luna','terra','sol','astra',...claudeTiers];
  for(const [category,order] of Object.entries(c.routing.providerRanking||{}))if(!Array.isArray(order)||order.some(t=>!rankable.includes(t)))throw new Error(`Invalid provider ranking for ${category}`);
  if(typeof c.billing?.allowPaidUsage!=='boolean')throw new Error('Allow paid usage must be a boolean');
  if(!Array.isArray(c.local.approvedModels)||c.local.approvedModels.some(m=>typeof m!=='string'))throw new Error('Invalid local model allowlist');
  return c;
}
// Synchronous read/check/write is serialized in the host event loop. Exclusive
// lock also protects independent Nimbus processes; never steal an uncertain lock.
export function updateMcpScope(args,write=false){
  const lock=CONFIG_FILE+'.scope.lock';let fd;
  if(write){try{fd=fs.openSync(lock,'wx');}catch{throw new Error('MCP policy busy; inspect before retrying');}}
  let part;
  try{
    const raw=fs.existsSync(CONFIG_FILE)?fs.readFileSync(CONFIG_FILE,'utf8'):'{}';
    const file=JSON.parse(raw),current=validateConfig(merge(defaults,file));
    if(write&&(!/^[0-9a-f]{64}$/.test(args.expectedPolicyHash||'')||args.expectedPolicyHash!==policyHash(current)))throw new Error('policy_conflict');
    if(args.scope===undefined&&args.groups===undefined)throw new Error('Provide scope or groups');
    if(args.scope!==undefined){
      if(typeof args.server!=='string'||!Object.hasOwn(file.mcpServers||{},args.server))throw new Error('Unknown configured MCP server');
      file.mcpServers[args.server].scope=structuredClone(args.scope);
    }else if(args.server!==undefined)throw new Error('Server requires scope');
    if(args.groups!==undefined)file.mcpScopeGroups=structuredClone(args.groups);
    const next=validateConfig(merge(defaults,file));
    if(write){
      // Optimistic comparison includes unrelated config to avoid lost writes.
      if((fs.existsSync(CONFIG_FILE)?fs.readFileSync(CONFIG_FILE,'utf8'):'{}')!==raw)throw new Error('policy_conflict');
      const target=CONFIG_FILE+'.scope.part';const output=fs.openSync(target,'wx');part=target;
      try{fs.writeFileSync(output,JSON.stringify(file,null,2)+'\n');}finally{fs.closeSync(output);}
      fs.renameSync(part,CONFIG_FILE);part=undefined;
      if(policyHash(config())!==policyHash(next))throw new Error('Policy verification failed; inspect configuration');
    }
    return {written:write,policyHash:policyHash(next),...policyView(next)};
  }finally{if(part&&fs.existsSync(part))fs.unlinkSync(part);if(fd!==undefined){fs.closeSync(fd);fs.unlinkSync(lock);}}
}
export function config() {
  const file = fs.existsSync(CONFIG_FILE) ? JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) : {};
  return validateConfig(merge(defaults, file));
}
export function saveConfig(patch) {
  const lock=CONFIG_FILE+'.scope.lock';let fd;
  try{fd=fs.openSync(lock,'wx');}catch{throw new Error('MCP policy busy; inspect before retrying');}
  try{
  const next = merge(config(), patch);
  // Policy maps and scopes are replacements, never recursive security-rule merges.
  if(Object.hasOwn(patch,'mcpScopeGroups'))next.mcpScopeGroups=structuredClone(patch.mcpScopeGroups);
  for(const [name,def] of Object.entries(patch.mcpServers||{}))if(Object.hasOwn(def,'scope'))next.mcpServers[name].scope=structuredClone(def.scope);
  validateConfig(next);
  fs.mkdirSync(path.dirname(CONFIG_FILE), { recursive: true });
  fs.writeFileSync(CONFIG_FILE + '.part', JSON.stringify(next, null, 2) + '\n');
  fs.renameSync(CONFIG_FILE + '.part', CONFIG_FILE);
  return next;
  }finally{fs.closeSync(fd);fs.unlinkSync(lock);}
}
