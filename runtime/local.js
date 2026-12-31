import {partialAnswer,THINKING_TOKENS} from './local-cutoff.js';
import {createAnswerStream} from './local-stream.js';
import { config } from './config.js';
import {serverPool,canWakePool,catalogWhenReady} from './server-pool.js';
import { localSlots } from './slots.js';
import { imageData, retainedImages } from './workbench.js';
import {inferenceView,continuedView,rememberView,compactConnectorTools,foldConnectorTools} from './inference-context.js';
import { localError, unslothFetch, readCatalog, ensureServer, ensureModel, underfitted, localBusy, probeHealth, canStartServer } from './local-service.js';

const AVAILABILITY_TTL_MS = 15000;
// Use the model maker's recommended sampling unless the owner has configured
// a Qwen4 agent temperature. Structured classification has a separate policy.
const SAMPLING_KEYS = ['temperature', 'top_p', 'top_k', 'min_p', 'presence_penalty'];
const samplingCache = new Map();
async function recommendedSampling(c, model, signal) {
  const key = c.local.baseUrl + '|' + model;
  if (samplingCache.has(key)) return samplingCache.get(key);
  try {
    const response = await unslothFetch(c, '/api/inference/sampling-defaults?recommended=true&model=' + encodeURIComponent(model), { timeoutMs: 10000, signal });
    let value = null;
    if (response.ok) {
      const data = await response.json();
      value = Object.fromEntries(SAMPLING_KEYS.filter(k => Number.isFinite(data?.[k])).map(k => [k, data[k]]));
      if (!Object.keys(value).length) value = null;
    }
    samplingCache.set(key, value);
    return value;
  } catch (error) { if (signal?.aborted) throw error; return null; }
}
let availability = null, lastFailure = null;
// The server's own token count of a prompt; null when it cannot count.
async function countTokens(c,messages,tools,signal){
  const text=messages.map(m=>(m.reasoning_content||'')+(typeof m.content==='string'?m.content:m.content?JSON.stringify(m.content):'')+
    (m.tool_calls||[]).map(call=>call.function?.name+(call.function?.arguments||'')).join('\n')).join('\n')+(tools?.length?JSON.stringify(tools):'');
  try{
    const response=await unslothFetch(c,'/tokenize',{method:'POST',body:{content:text},timeoutMs:15000,signal});
    const tokens=response.ok?(await response.json())?.tokens:null;
    // The chat template writes tools and tool calls out longer than this text: real prompts of
    // 52,000 tokens counted about 7% short.
    return Array.isArray(tokens)&&tokens.length?Math.ceil(tokens.length*1.08)+600+10*messages.length:null;
  }catch(error){if(signal?.aborted)throw error;return null;}
}
// Use the window that is really there. A fixed guess of 2.5 characters per token left almost no
// room on a 65,536 window (real prompts are nearer 4), so the largest history that the server
// counts as fitting is used. The guess remains only for servers that cannot count.
const sentViews=new Map(),SENT_VIEWS=40; // the last view of each running task
export async function fitWindow(c,messages,tools,budget,signal,earlier=0,session=null){
  const keep=view=>{if(session){sentViews.delete(session);sentViews.set(session,rememberView(messages,view));if(sentViews.size>SENT_VIEWS)sentViews.delete(sentViews.keys().next().value);}return view;};
  const toolChars=tools?.length?JSON.stringify(tools).length:0;
  const room=ratio=>Math.floor(Math.min(c.context.maxHistoryChars,budget*ratio)-toolChars-1024);
  const view=ratio=>{
    if(room(ratio)<256)throw new Error('The selected loaded model does not have enough context capacity for instructions, tools and output; checkpoint retained.');
    return inferenceView(messages,c.context,{maxChars:room(ratio),cut:0.6,earlier,thinking:true});
  };
  const continued=session&&continuedView(sentViews.get(session),messages,c.context);
  if(continued){
    if(JSON.stringify(continued).length<=room(2.5))return keep(continued);
    const count=await countTokens(c,continued,tools,signal);
    if(count!==null&&count<=budget)return keep(continued);
  }
  if(JSON.stringify(messages).length<=room(2.5))return keep(view(2.5));
  // A cut that leaves the window nearly full is followed by the next one a few steps later, and
  // each costs minutes of reading: after a cut at most half of the room is taken.
  let failure,best;
  const fixed=toolChars+JSON.stringify(messages.filter(message=>message.role==='system')).length;
  const roomLeft=(candidate,count)=>{const chars=JSON.stringify(candidate).length+toolChars,budgetChars=budget*chars/count;return chars-fixed<=(budgetChars-fixed)/2;};
  for(const ratio of [4,3.5,3,2.5,2,1.6,1.3]){
    let candidate;
    try{candidate=view(ratio);}catch(error){failure??=error;break;}
    const count=await countTokens(c,candidate,tools,signal);
    if(count===null)return keep(view(2.5));
    if(count>budget)continue;
    best=candidate;if(!session||!continued&&candidate.length===messages.length||roomLeft(candidate,count))break;
  }
  // Said aloud, because the worker now has to read again what was left out.
  if(best){if(JSON.stringify(best).length<JSON.stringify(messages).length*0.9)Object.defineProperty(best,'shortened',{value:true});return keep(best);}
  throw failure||Object.assign(new Error('Retained user instructions, replies or unfinished actions exceed model context capacity. Full work is retained; a larger-context model or an explicit narrower task is required.'),{code:'inference_context_capacity'});
}
// Full GPU memory or RAM never refuses local work: the model spills from VRAM to RAM to
// disk (see ensureModel). `guard` is only an admission hook for tests and callers.
// session: the task asking. Consecutive steps of one task keep the single local slot (see
// Slots) so the model's prompt cache stays valid instead of being replaced by another task's.
export async function localChat(messages, { pictures = null, model, tools, jsonSchema, signal, guard = async () => {}, c = config(), getConfig = config, session = null, recovering = false, think = true, thinkingTokens = THINKING_TOKENS, earlier = 0, onProgress = null, live = null, priority = false, slots: queue = localSlots } = {}) {
  // Task configuration may predate an owner's toggle. Never interrupt an in-flight
  // request, but recheck eligibility at every new dispatch and after queue waits.
  const requireEnabled=()=>{if(!c.local.enabled||!getConfig().local.enabled)throw new Error('Local inference is disabled');};
  requireEnabled();
  onProgress?.({ phase: 'waiting', model: model || c.local.model });
  return queue.use(signal, async () => {
    requireEnabled();
    onProgress?.({ phase: 'starting', model: model || c.local.model });
    await guard(c.local.resourceCeiling);
    requireEnabled();
    const release = localBusy(c);
    let releasePool;
    try {
      releasePool=await serverPool.acquire(c,signal);
      requireEnabled();
      return await dispatch();
    } catch (error) {
      if (error?.code?.startsWith?.('local_') && !c.local.node) lastFailure = { code: error.code, message: error.message, at: Date.now() };
      throw error;
    } finally { releasePool?.(); release(); }
    async function dispatch() {
    // Start the Unsloth API server and load the configured model on demand (single-flight).
    if (c.local.node) await (await import('./nodes.js')).ensureNode(c, signal);
    else await ensureServer(c);
    let catalog = await catalogWhenReady(c,readCatalog,signal);
    requireEnabled();
    const loaded = !c.local.external && catalog.models.find(m => m.loaded && (c.local.approvedModels.includes(m.id) || c.local.reuseLoaded && m.toolCapable === true));
    const selected = model || loaded?.id || c.local.model;
    // One shared model for every agent: load it if needed, reload it once if it was loaded
    // with too small a window; otherwise use it as it is.
    const current = catalog.models.find(m => m.id === selected);
    if (c.local.external && (!current?.loaded || catalog.loadInFlight))
      throw localError('local_unreachable','The configured server model is not ready yet.');
    if (!c.local.external && (!current?.loaded || underfitted(c, current))) catalog = await ensureModel(c, selected, { signal });
    const entry=catalog.models.find(m=>m.id===selected);
    // A window split across parallel slots: each request gets one slot's share.
    const slots=entry?.parallelSlots>1?entry.parallelSlots:1;
    const capacities=[c.local.contextTokens,entry?.contextTokens,...(entry?.instances||[]).map(instance=>Number.isFinite(instance.context)?Math.floor(instance.context/slots):instance.context)].filter(value=>Number.isFinite(value)&&value>0);
    const contextTokens=Math.min(...capacities);
    // Output budget, including the model's reasoning tokens: a quarter of a small window, from 40,960 tokens on
    // 10,240 and later an eighth, at most 32768. Pure thinking ends at 4,000 tokens, and only 4 of 1,028 answers were
    // longer than 10,900; what is reserved here is missing for the files a worker has read.
    // Structured routing replies stay small.
    const reserve=jsonSchema?512:Math.max(4096,Math.min(32768,Math.floor(contextTokens/4),Math.max(10240,Math.floor(contextTokens/8))));
    if(contextTokens<100000)tools=compactConnectorTools(foldConnectorTools(tools,messages));
    const inference=await fitWindow(c,messages,tools,contextTokens-reserve,signal,earlier&&earlier+messages.findIndex(message=>message.role!=='system'),session);
    const visual=[];
    const retainedCallIds=new Set(inference.filter(message=>message.role==='tool').map(message=>message.tool_call_id));
    for(const result of retainedImages(messages.filter(message=>message.role==='tool'&&retainedCallIds.has(message.tool_call_id)))){
      try{visual.push({role:'user',content:[{type:'text',text:'Pixels returned by the retained Nimbus image tool: '+result.image.path},{type:'image_url',image_url:{url:imageData(result)}}]});}
      catch{visual.push({role:'user',content:'A retained image changed or is unavailable. Use view_image again before making visual claims.'});}
    }
    // The model field is informational for Unsloth: the active model answers.
    // Structured routing replies stay near-deterministic; agent turns use the model's own sampling.
    const sampling = jsonSchema ? { temperature: 0.2 } :
      tools?.length && /qwen4[-_]/i.test(selected) && c.local.agentTemperature!=null ?
        {temperature:recovering?Math.max(c.local.agentTemperature,0.9):c.local.agentTemperature,top_p:0.95,top_k:20,presence_penalty:0.15} :
        (await recommendedSampling(c, selected, signal)) || {};
    const body = { model: selected, messages:[...inference,...visual,...(pictures||[])], stream: false, ...sampling, max_tokens: reserve };
    if (tools?.length) body.tools = tools;
    if (!think) body.chat_template_kwargs = { enable_thinking: false };
    if (jsonSchema) body.response_format = { type: 'json_schema', json_schema: { name: 'nimbus_route', strict: true, schema: jsonSchema } };
    requireEnabled();
    // No time limit: a long prompt on a partly offloaded model can take many minutes.
    // Stopping the task (signal) cancels it.
    // With a listener or a live text the answer is streamed, so its progress, real speed and pieces can be shown.
    const answer = onProgress || live ? createAnswerStream({ onProgress: value => onProgress?.({ model: selected, ...value }), live }) : null;
    onProgress?.({ phase: 'reading', model: selected });
    if (answer) Object.assign(body, { stream: true, stream_options: { include_usage: true }, return_progress: true });
    const enough = new AbortController();
    // Judging pictures needs more room than code, for which the limit was measured: in task 3446 all six thoughts that were cut
    // came right after a look at 24 pictures, and the fault in them stayed. It stays inside what is reserved for one answer.
    const room = visual.some(v => Array.isArray(v.content)) ? Math.max(thinkingTokens, Math.min(thinkingTokens * 2, reserve - 2000)) : thinkingTokens;
    const listen = text => { answer.push(text); if (think && !jsonSchema && answer.thought().tokens > room) enough.abort(); };
    live?.restart(); // what comes now is the answer; nothing written before this request counts
    const response = await unslothFetch(c, '/v1/chat/completions', { method: 'POST', body, signal: signal ? AbortSignal.any([signal, enough.signal]) : enough.signal, ...(answer ? { onText: listen } : {}) }).catch(error => {
      if (!enough.signal.aborted || signal?.aborted) throw error;
      const { tokens, message, prompt, cached } = answer.thought();
      throw Object.assign(localError('local_truncated', 'the local model only planned for a long time; its thinking is kept'), { kind: 'thinking', shortened: !!inference.shortened, partial: partialAnswer(message), usage: { prompt_tokens: prompt || 0, completion_tokens: tokens, prompt_tokens_details: { cached_tokens: cached || 0 } } });
    });
    if (!response.ok) throw localError('local_http', `request failed (${response.status}): ${(await response.text()).slice(0, 600)}`);
    let data, speed;
    if (response.streamed) {
      const result = answer.result();
      if (result.failure) throw localError('local_http', 'request failed: ' + String(result.failure).slice(0, 600));
      ({ data, speed } = result);
    } else try { data = await response.json(); } catch (error) { throw localError('local_http', 'the local response was not valid JSON', error); }
    const message = data.choices?.[0]?.message;
    if (!message) throw localError('local_empty', 'the local model returned no assistant message');
    if (data.choices[0].finish_reason === 'length') throw Object.assign(localError('local_truncated', 'the local response exceeded its output budget; task checkpoint retained'),{partial:partialAnswer(message),usage:data.usage,shortened:!!inference.shortened});
    if (!c.local.node) lastFailure = null;
    // Writing speed only. Time spent reading the prompt has its own number; without a stream
    // the two cannot be told apart, so no speed is given then.
    return { message, usage: data.usage || {}, model: data.model || body.model, contextTokens, shortened: !!inference.shortened, tokensPerSecond: speed?.writeTps, readTokensPerSecond: speed?.readTps };
    }
  }, session, priority);
}
export function releaseLocalSession(session) { localSlots.finish(session); }
export async function localCatalog(c = config()) {
  // A connection to another computer can hang, and the settings window must not wait for it.
  try { return await readCatalog(c, c.local.external ? { timeoutMs: 8000 } : {}); }
  catch (e) { return { ok: false, models: [], error: e.message, code: e.code }; }
}
// Cheap availability signal for the fallback waterfall: one short health probe, cached ~15s.
// `available` means a local request can be attempted now, including by starting Unsloth on demand.
export async function localAvailability(c = config(), { fresh = false } = {}) {
  if (!c.local.enabled) return { available: false, reason: 'Local inference is disabled', code: 'local_disabled' };
  // The main computer is switched off by itself: the others count, and nobody asks or wakes this one.
  if (c.local.mainEnabled === false && !c.local.node) return (c.local.nodes || []).some(n => n.enabled) ? { available: true, reason: 'Another computer runs the model' } : { available: false, reason: 'Every local model is switched off', code: 'local_disabled' };
  const key = c.local.baseUrl + '|' + c.local.model;
  if (!fresh && availability?.key === key && Date.now() - availability.at < AVAILABILITY_TTL_MS) return availability.value;
  let value;
  if (lastFailure && ['local_auth', 'local_load_failed'].includes(lastFailure.code) && Date.now() - lastFailure.at < 60000) {
    value = { available: false, reason: lastFailure.message, code: lastFailure.code };
  } else {
    const health = await probeHealth(c, 1500);
    if (health.ok) value = { available: true, reason: `Unsloth is running at ${new URL(c.local.baseUrl).host}` };
    else if(canWakePool(c)) value={available:true,startable:true,reason:'Server models can wake on demand'};
    else {
      const start = canStartServer(c);
      value = start.ok ? { available: true, reason: `Unsloth is not running at ${new URL(c.local.baseUrl).host}; it will be started on demand`, startable: true }
        : { available: false, reason: `Unsloth: not running at ${new URL(c.local.baseUrl).host} and cannot be started (${start.reason})`, code: 'local_unreachable' };
    }
  }
  availability = { key, at: Date.now(), value };
  return value;
}
