// One connection summary per model service for the settings window: the same four states
// for Unsloth, OpenAI and Claude, each with the real reason. Pure: callers pass the probes.
const hostOf = url => { try { return new URL(url).host; } catch { return String(url || ''); } };

const modelName = id => String(id || '').replace(/-\d{5}-of-\d{5}$/, '');
const minutes = n => `${n} idle minute${n === 1 ? '' : 's'}`;
// Models on another computer: Nimbus reaches them through a private connection, lets them sleep and wakes them.
function serverModels({ c, catalog, availability, pool = {}, fast, nodes = [] }) {
  const place = c.local.serverName || 'the model server', idle = c.local.serverIdleMinutes, main = (catalog?.models || []).find(m => m.id === c.local.model);
  const other = !main?.loaded && !catalog?.loadInFlight && catalog?.models?.find(m => m.loaded), slow = catalog?.code === 'local_timeout';
  // A task checks the servers before each request, so models that already answer are ready, not waking up.
  const state = catalog?.ok && main?.loaded && !catalog.loadInFlight ? 'ready' : pool.waking ? 'waking' : other ? 'off' : catalog?.ok ? 'loading'
    : !slow && (pool.asleep || availability?.startable && !pool.failure) ? 'asleep' : 'off';
  const reason = other ? `${place} runs ${modelName(other.id)} instead of the model chosen under Connection.` : pool.failure || (slow ? `${place} did not answer in time.` : availability?.available && catalog?.error || `${place} did not answer.`);
  const further = nodes || [], mainOff = c.local.mainEnabled === false;
  const models = [{ role: 'main', name: modelName(c.local.model), contextTokens: c.local.contextTokens, state: mainOff ? 'off' : state, ...(mainOff ? { enabled: false } : {}) }];
  if (c.local.fast?.enabled) models.push({ role: 'helper', name: modelName(c.local.fast.model), contextTokens: c.local.fast.contextTokens, state: fast ? 'ready' : state !== 'ready' ? state : pool.waking ? 'waking' : 'off' });
  // A model that is switched off stays in the list, so that it can be switched on again.
  const rows = [...models, ...(c.local.fast?.model && !c.local.fast.enabled ? [{ role: 'helper', name: modelName(c.local.fast.model), contextTokens: c.local.fast.contextTokens, state: 'off', enabled: false }] : []), ...further];
  if (mainOff) return { ...withoutMain(further), server: place, models: rows };
  const both = models.length > 1 ? 'The models' : 'The model', rest = idle ? ` ${both} sleep${models.length > 1 ? '' : 's'} after ${minutes(idle)} and wake${models.length > 1 ? '' : 's'} when Nimbus needs ${models.length > 1 ? 'them' : 'it'}.` : '';
  const view = {
    ready: fast || models.length === 1 ? ['connected', 'Ready', `Running on ${place}.${rest}`] : ['warning', 'Helper is off', `The main model runs on ${place}, but the helper model does not answer. ${pool.failure || (idle ? 'Nimbus tries to start it with the next local task.' : 'Nimbus works without it.')}`],
    waking: ['warning', 'Waking up', `Starting on ${place}. This can take a few minutes.`], loading: ['warning', 'Loading', `Loading on ${place}. This can take a few minutes.`],
    asleep: ['off', 'Asleep', `Nimbus wakes ${models.length > 1 ? 'them' : 'it'} on ${place} when a task needs ${models.length > 1 ? 'them' : 'it'}.`],
    off: ['error', other ? 'Different model' : 'Not connected', reason],
  }[state === 'ready' && models[1]?.state === 'waking' ? 'waking' : state];
  // Further computers with a model of their own (nodes.js). They work at the same time as the main one.
  return { state: view[0], label: view[1], detail: view[2], server: place, models: rows };
}
// The main computer is switched off: what the others do is what counts.
function withoutMain(nodes) {
  const on = nodes.filter(n => n.enabled !== false), names = list => list.map(n => n.place).join(' and '), of = (...states) => on.filter(n => states.includes(n.state));
  if (!on.length) return { state: 'off', label: 'Off', detail: 'Every model is switched off. Agents use ChatGPT and Claude.' };
  if (of('ready').length) return { state: 'connected', label: 'Ready', detail: `Running on ${names(of('ready'))}.` };
  if (of('waking', 'loading').length) return { state: 'warning', label: 'Waking up', detail: `Starting on ${names(of('waking', 'loading'))}.` };
  if (of('asleep').length) return { state: 'off', label: 'Asleep', detail: `Nimbus wakes it on ${names(of('asleep'))} when a task needs it.` };
  return { state: 'error', label: 'Not connected', detail: on.find(n => n.reason)?.reason || `${names(on)} did not answer.` };
}

export function localService({ c, catalog, availability, key, pool, fast, nodes }) {
  const base = { id: 'local', name: 'Unsloth' };
  if (!c.local?.enabled) return { ...base, state: 'off', label: 'Off', detail: 'Local models are switched off.' };
  if (key && key.configured && key.valid === false) return { ...base, state: 'error', label: 'Key rejected', detail: key.message || 'Unsloth rejected the saved API key.' };
  if (key && !key.configured) return { ...base, state: 'error', label: 'No API key', detail: `Save an Unsloth API key ${c.local.external ? 'under Connection' : 'below'}.` };
  if (c.local.external && catalog?.code !== 'local_auth') return { ...base, name: 'Local models', ...serverModels({ c, catalog, availability, pool, fast, nodes }) };
  if (catalog?.ok) {
    const loaded = (catalog.models || []).filter(m => m.loaded).map(m => m.id);
    const detail = loaded.length ? `Running at ${hostOf(c.local.baseUrl)} · ${loaded.join(', ')} loaded` : `Running at ${hostOf(c.local.baseUrl)} · ${c.local.model} loads when a task needs it`;
    return { ...base, state: 'connected', label: 'Connected', detail };
  }
  if (catalog?.code === 'local_auth') return { ...base, state: 'error', label: 'Key rejected', detail: catalog.error || 'Unsloth rejected the API key.' };
  if (availability?.available && availability.startable) return { ...base, state: 'warning', label: 'Not running', detail: `Nimbus starts Unsloth at ${hostOf(c.local.baseUrl)} when a task needs it.` };
  return { ...base, state: 'error', label: 'Not connected', detail: availability?.reason || catalog?.error || 'Unsloth did not answer.' };
}

export function openaiService({ c, openai }) {
  const base = { id: 'openai', name: 'OpenAI' };
  if (c.cloud?.enabled === false) return { ...base, state: 'off', label: 'Off', detail: 'OpenAI is switched off.' };
  if (openai?.ok && openai.subscription) return { ...base, state: 'connected', label: 'Connected', detail: 'ChatGPT through Codex', plan: openai.plan || null };
  if (openai?.ok && !openai.subscription) return { ...base, state: 'error', label: 'Not a subscription', detail: 'Codex is signed in without a ChatGPT subscription; Nimbus will not use API billing.' };
  return { ...base, state: 'error', label: 'Not connected', detail: openai?.error || 'Not signed in to ChatGPT.' };
}

export function claudeService({ claude }) {
  const base = { id: 'claude', name: 'Claude' };
  if (!claude || claude.enabled === false) return { ...base, state: 'off', label: 'Off', detail: 'Claude is switched off.' };
  if (claude.limited) return { ...base, state: 'warning', label: 'Usage limit reached', detail: claude.error || 'Agents use their next model until the limit resets.' };
  if (claude.ok) return { ...base, state: 'connected', label: 'Connected', detail: claude.mode === 'token' ? 'Saved Claude token' : 'This PC’s Claude Code login', plan: claude.plan || null };
  return { ...base, state: 'error', label: 'Not connected', detail: claude.error || 'Not connected.' };
}

export function serviceStatuses(input) {
  return [localService(input), openaiService(input), claudeService(input)];
}
