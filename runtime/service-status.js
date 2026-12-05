// One connection summary per model service for the settings window: the same four states
// for Unsloth, OpenAI and Claude, each with the real reason. Pure: callers pass the probes.
const hostOf = url => { try { return new URL(url).host; } catch { return String(url || ''); } };

export function localService({ c, catalog, availability, key }) {
  const base = { id: 'local', name: 'Unsloth' };
  if (!c.local?.enabled) return { ...base, state: 'off', label: 'Off', detail: 'Local models are switched off.' };
  if (key && key.configured && key.valid === false) return { ...base, state: 'error', label: 'Key rejected', detail: key.message || 'Unsloth rejected the saved API key.' };
  if (key && !key.configured) return { ...base, state: 'error', label: 'No API key', detail: 'Save an Unsloth API key below.' };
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
