import { config } from './config.js';
import { localSlots } from './slots.js';
import { checkResources } from './resources.js';
import { imageData, retainedImages } from './workbench.js';
import {inferenceView} from './inference-context.js';
import { localError, unslothFetch, readCatalog, ensureServer, ensureModel, localBusy, probeHealth, canStartServer } from './local-service.js';

const AVAILABILITY_TTL_MS = 15000;
let availability = null, lastFailure = null;
export async function localChat(messages, { model, tools, jsonSchema, signal, guard = checkResources, c = config(), getConfig = config } = {}) {
  // Task configuration may predate an owner's toggle. Never interrupt an in-flight
  // request, but recheck eligibility at every new dispatch and after queue waits.
  const requireEnabled=()=>{if(!c.local.enabled||!getConfig().local.enabled)throw new Error('Local inference is disabled');};
  requireEnabled();
  return localSlots.use(signal, async () => {
    requireEnabled();
    await guard(c.local.resourceCeiling);
    requireEnabled();
    const release = localBusy(c);
    try {
      return await dispatch();
    } catch (error) {
      if (error?.code?.startsWith?.('local_')) lastFailure = { code: error.code, message: error.message, at: Date.now() };
      throw error;
    } finally { release(); }
    async function dispatch() {
    // Start the Unsloth API server and load the configured model on demand (single-flight).
    await ensureServer(c);
    let catalog = await readCatalog(c, { signal });
    const loaded = catalog.models.find(m => m.loaded && (c.local.approvedModels.includes(m.id) || c.local.reuseLoaded && m.toolCapable === true));
    const selected = model || loaded?.id || c.local.model;
    if (!catalog.models.find(m => m.id === selected)?.loaded) catalog = await ensureModel(c, selected, { signal });
    const entry=catalog.models.find(m=>m.id===selected);
    const capacities=[c.local.contextTokens,entry?.contextTokens,...(entry?.instances||[]).map(instance=>instance.context)].filter(value=>Number.isFinite(value)&&value>0);
    const contextTokens=Math.min(...capacities);
    const reserve=jsonSchema?512:4096;
    const maxChars=Math.floor(Math.min(c.context.maxHistoryChars,(contextTokens-reserve)*2.5)-(tools?.length?JSON.stringify(tools).length:0)-1024);
    if(maxChars<256)throw new Error('The selected loaded model does not have enough context capacity for instructions, tools and output; checkpoint retained.');
    const inference=inferenceView(messages,c.context,{maxChars});
    const visual=[];
    const retainedCallIds=new Set(inference.filter(message=>message.role==='tool').map(message=>message.tool_call_id));
    for(const result of retainedImages(messages.filter(message=>message.role==='tool'&&retainedCallIds.has(message.tool_call_id)))){
      try{visual.push({role:'user',content:[{type:'text',text:'Pixels returned by the retained Nimbus image tool: '+result.image.path},{type:'image_url',image_url:{url:imageData(result)}}]});}
      catch{visual.push({role:'user',content:'A retained image changed or is unavailable. Use view_image again before making visual claims.'});}
    }
    // The model field is informational for Unsloth: the active model answers.
    const body = { model: selected, messages:[...inference,...visual], stream: false, temperature: 0.2, max_tokens: reserve };
    if (tools?.length) body.tools = tools;
    if (jsonSchema) body.response_format = { type: 'json_schema', json_schema: { name: 'nimbus_route', strict: true, schema: jsonSchema } };
    requireEnabled();
    const timeoutMs = c.local.timeoutSeconds * 1000;
    const timedOut = error => error?.name === 'TimeoutError' ? localError('local_timeout', `request timed out after ${c.local.timeoutSeconds}s`, error) : error;
    const response = await unslothFetch(c, '/v1/chat/completions', { method: 'POST', body, timeoutMs, signal });
    if (!response.ok) throw localError('local_http', `request failed (${response.status}): ${(await response.text()).slice(0, 600)}`);
    let data;
    try { data = await response.json(); } catch (error) { throw timedOut(error); }
    const message = data.choices?.[0]?.message;
    if (!message) throw localError('local_empty', 'the local model returned no assistant message');
    if (data.choices[0].finish_reason === 'length') throw localError('local_truncated', 'the local response exceeded its output budget; task checkpoint retained');
    lastFailure = null;
    return { message, usage: data.usage || {}, model: data.model || body.model, contextTokens };
    }
  });
}
export async function localCatalog(c = config()) {
  try { return await readCatalog(c); }
  catch (e) { return { ok: false, models: [], error: e.message, code: e.code }; }
}
// Cheap availability signal for the fallback waterfall: one short health probe, cached ~15s.
// `available` means a local request can be attempted now, including by starting Unsloth on demand.
export async function localAvailability(c = config(), { fresh = false } = {}) {
  if (!c.local.enabled) return { available: false, reason: 'Local inference is disabled', code: 'local_disabled' };
  const key = c.local.baseUrl + '|' + c.local.model;
  if (!fresh && availability?.key === key && Date.now() - availability.at < AVAILABILITY_TTL_MS) return availability.value;
  let value;
  if (lastFailure && ['local_auth', 'local_load_failed'].includes(lastFailure.code) && Date.now() - lastFailure.at < 60000) {
    value = { available: false, reason: lastFailure.message, code: lastFailure.code };
  } else {
    const health = await probeHealth(c, 1500);
    if (health.ok) value = { available: true, reason: `Unsloth is running at ${new URL(c.local.baseUrl).host}` };
    else {
      const start = canStartServer(c);
      value = start.ok ? { available: true, reason: `Unsloth is not running at ${new URL(c.local.baseUrl).host}; it will be started on demand`, startable: true }
        : { available: false, reason: `Unsloth: not running at ${new URL(c.local.baseUrl).host} and cannot be started (${start.reason})`, code: 'local_unreachable' };
    }
  }
  availability = { key, at: Date.now(), value };
  return value;
}
