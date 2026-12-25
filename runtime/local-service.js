import fs from 'node:fs';
import http from 'node:http';
import { StringDecoder } from 'node:string_decoder';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { config } from './config.js';
import { localToken } from './credentials.js';

// Unsloth Studio lifecycle: reach its OpenAI-compatible API, start the API server when it is
// down, load the configured model, and unload a model Nimbus itself loaded after idling.
// Every failure carries a stable `code` and an `Unsloth: ` message for the fallback waterfall.
export function localError(code, message, cause) {
  const error = new Error('Unsloth: ' + message);
  error.code = code;
  if (cause) error.cause = cause;
  return error;
}
const origin = c => new URL(c.local.baseUrl).origin;
const hostOf = c => new URL(c.local.baseUrl).host;
const flights = new Map();
// Concurrent callers with the same key share one in-flight operation.
const once = (key, fn) => {
  if (flights.has(key)) return flights.get(key);
  const promise = fn().finally(() => flights.delete(key));
  flights.set(key, promise);
  return promise;
};
const errorText = (text) => {
  try {
    const body = JSON.parse(text);
    const detail = body._deferred_error?.detail ?? body.error?.message ?? body.error ?? body.detail ?? body.message;
    if (detail) return String(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 400);
  } catch {}
  return text.trim().slice(0, 400) || 'no message';
};

// Plain node:http, not fetch: fetch abandons a response that has not started within
// 5 minutes, and a long prompt on a partly offloaded model legitimately takes longer.
// No time limit by default: local work runs until it finishes or the caller's signal
// (the owner stopping the task) cancels it. timeoutMs is only for short probes.
// onText receives the answer piece by piece while it arrives (streamed answers).
function request(c, pathname, { method, body, timeoutMs, signal, onText }) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    let timer = null, settled = false;
    const finish = (fn, value) => { if (settled) return; settled = true; clearTimeout(timer); signal?.removeEventListener('abort', onAbort); fn(value); };
    const req = http.request(origin(c) + pathname, { method, agent: false, headers: { ...c.__headers,
      ...(payload === undefined ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) }) } }, res => {
      const chunks = [], decoder = onText && new StringDecoder('utf8');
      const streamed = onText && res.statusCode === 200 && /text\/event-stream/i.test(res.headers['content-type'] || '');
      res.on('data', chunk => { chunks.push(chunk); if (streamed) { try { onText(decoder.write(chunk)); } catch (error) { req.destroy(); finish(reject, error); } } });
      res.on('error', error => finish(reject, error));
      res.on('end', () => { const text = Buffer.concat(chunks).toString('utf8');
        finish(resolve, { status: res.statusCode, streamed: !!streamed, ok: res.statusCode >= 200 && res.statusCode < 300, text: async () => text, json: async () => JSON.parse(text), body: { cancel: async () => {} } }); });
    });
    const onAbort = () => { req.destroy(); finish(reject, signal.reason ?? new Error('Cancelled')); };
    req.on('error', error => finish(reject, error));
    if (signal) { if (signal.aborted) return onAbort(); signal.addEventListener('abort', onAbort, { once: true }); }
    if (timeoutMs != null) timer = setTimeout(() => { req.destroy(); finish(reject, Object.assign(new Error('timed out'), { name: 'TimeoutError' })); }, timeoutMs);
    req.end(payload);
  });
}
// Windows has no free port for a new connection. Seen on 2026-12-24, when a test opened thousands of
// short connections: the task was then paused as if the model were down. Nothing has been sent in
// that case, so asking again is safe, and the ports come back by themselves after some minutes.
const NO_PORT = new Set(['EADDRINUSE', 'EADDRNOTAVAIL']);
export const portWait = { ms: 2000 };
async function requestWithPort(...args) {
  const { timeoutMs, signal } = args[2];
  for (;;) {
    try { return await request(...args); }
    catch (error) { if (!NO_PORT.has(error?.code) || timeoutMs != null || signal?.aborted) throw error; }
    await new Promise(resolve => setTimeout(resolve, portWait.ms));
    if (signal?.aborted) throw signal.reason ?? new Error('Cancelled');
  }
}
export async function unslothFetch(c, pathname, { method = 'GET', body, timeoutMs = null, signal, onText } = {}) {
  const token = await localToken(c.local);
  let response;
  try {
    response = await requestWithPort({ ...c, __headers: token ? { authorization: `Bearer ${token}` } : {} }, pathname, { method, body, timeoutMs, signal, onText });
  } catch (error) {
    if (signal?.aborted) throw error;
    if (error?.name === 'TimeoutError') throw localError('local_timeout', `request timed out after ${Math.round(timeoutMs / 1000)}s`, error);
    throw localError('local_unreachable', `not reachable at ${hostOf(c)} (${error?.code || error?.cause?.code || error?.message})`, error);
  }
  if (response.status === 401 || response.status === 403) throw localError('local_auth', `API key rejected (${response.status})${token ? '' : '; no key is configured (set local.tokenDpapiFile or ' + c.local.tokenEnv + ')'}`);
  return response;
}
async function unslothJson(c, pathname, options) {
  const response = await unslothFetch(c, pathname, options);
  if (!response.ok) throw localError('local_http', `${pathname} returned ${response.status}: ${errorText(await response.text())}`);
  return response.json();
}

// A configured healthUrl on a different origin than baseUrl is stale (e.g. a pre-Unsloth config)
// and would report the wrong server, so it is ignored.
const healthTarget = c => {
  try { const url = new URL(c.local.healthUrl); if (url.origin === origin(c)) return url.href; } catch {}
  return origin(c) + '/api/health';
};
// A short liveness probe. A probe that times out means something is listening but busy
// (for example generating), which is not the same as down: `busy` keeps callers from
// starting a second server on the same port.
export async function probeHealth(c, timeoutMs = 2000) {
  try {
    const response = await fetch(healthTarget(c), { redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
    await response.body?.cancel();
    return response.ok ? { ok: true } : { ok: false, reason: `health check returned ${response.status}` };
  } catch (error) {
    if (error?.name === 'TimeoutError') return { ok: false, busy: true, reason: `health check did not answer within ${timeoutMs}ms` };
    if (NO_PORT.has(error?.cause?.code)) return { ok: false, busy: true, reason: 'this computer has no free port for the check' };
    return { ok: false, reason: error?.cause?.code || error?.message || 'unreachable' };
  }
}

export function resolveUnslothBin(managed) {
  if (managed.unslothBin && managed.unslothBin !== 'auto') return managed.unslothBin;
  const exe = path.join(os.homedir(), '.unsloth', 'studio', 'bin', process.platform === 'win32' ? 'unsloth.exe' : 'unsloth');
  return fs.existsSync(exe) ? exe : 'unsloth';
}
// Cheap, side-effect-free: could ensureServer start Unsloth if it were down?
export function canStartServer(c) {
  const m = c.local.managed, url = new URL(c.local.baseUrl);
  if (!m.enabled || !m.autoStart) return { ok: false, reason: 'auto-start is disabled' };
  if (!['127.0.0.1', 'localhost'].includes(url.hostname)) return { ok: false, reason: 'auto-start only applies to a loopback endpoint' };
  const bin = resolveUnslothBin(m);
  if (path.isAbsolute(bin) && !fs.existsSync(bin)) return { ok: false, reason: `${bin} does not exist` };
  return { ok: true, bin };
}

async function startServer(c, firstReason) {
  const fail = reason => localError('local_unreachable', `not running at ${hostOf(c)} and could not be started (${reason})`);
  const can = canStartServer(c);
  if (!can.ok) throw fail(can.reason);
  const url = new URL(c.local.baseUrl);
  // Loopback only; Nimbus supplies its own client-side tools, so server-side tools stay off.
  const args = ['studio', '-H', url.hostname, '-p', url.port || '80', '--api-only', '--disable-tools', '-q'];
  let spawnError = null, exitCode = null;
  const child = spawn(can.bin, args, { detached: true, stdio: 'ignore', windowsHide: true });
  child.once('error', error => { spawnError = error; });
  child.once('exit', code => { exitCode = code; });
  child.unref();
  // No deadline: a cold start can take a while. It ends when the server answers, or when
  // the launcher (the server process itself) fails or exits.
  for (;;) {
    if (spawnError) throw fail(spawnError.message);
    const health = await probeHealth(c);
    if (health.ok || health.busy) return;
    if (exitCode !== null) throw fail(`the launcher exited with code ${exitCode}; first probe: ${firstReason}`);
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
}
export function ensureServer(c = config()) {
  return once('server|' + origin(c), async () => {
    const first = await probeHealth(c);
    if (first.ok || first.busy) return;
    if (!c.local.managed.enabled || !c.local.managed.autoStart) throw localError('local_unreachable', `not running at ${hostOf(c)} and auto-start is disabled (${first.reason})`);
    await startServer(c, first.reason);
  });
}

// Catalog in the shape the rest of Nimbus consumes. Unsloth's models listing carries per-model
// context only for loaded models; the active model's tool support comes from /v1/status.
export async function readCatalog(c, { timeoutMs = null, signal } = {}) {
  // A further node (nodes.js) is a plain llama-server that holds exactly one model.
  if (c.local.node) return { ok: true, loadInFlight: false, models: [{ id: c.local.model, loaded: true, toolCapable: true, contextTokens: c.local.contextTokens, instances: [{ id: c.local.model, context: c.local.contextTokens }] }] };
  const [list, status] = await Promise.all([unslothJson(c, '/v1/models', { timeoutMs, signal }), unslothJson(c, '/v1/status', { timeoutMs, signal })]);
  const active = status.active_model || status.model_identifier || null;
  const loadedIds = new Set([...(Array.isArray(status.loaded) ? status.loaded : []), ...(active ? [active] : [])]);
  const models = (list.data || []).filter(m => m && typeof m.id === 'string').map(m => {
    const loaded = m.loaded === true || loadedIds.has(m.id), isActive = m.id === active;
    const context = m.context_length ?? (isActive ? status.context_length : undefined);
    return { id: m.id, loaded, toolCapable: loaded && isActive ? status.supports_tools === true : undefined,
      contextTokens: m.max_context_length ?? (isActive ? status.max_context_length : undefined) ?? undefined,
      ...(Number.isFinite(m.native_context_length) ? { nativeContextTokens: m.native_context_length } : {}),
      ...(loaded && isActive && Number.isFinite(status.parallel_slots) ? { parallelSlots: status.parallel_slots } : {}),
      ...(loaded && isActive && typeof status.gguf_variant === 'string' ? { variant: status.gguf_variant } : {}),
      instances: loaded ? [{ id: m.id, context: context ?? undefined }] : [] };
  });
  return { ok: true, models, loadInFlight: status.load_in_flight === true };
}

let owned = null, idleTimer = null, busy = 0;
async function unloadOwned(c) {
  if (!owned || busy > 0) return;
  const model = owned.model;
  owned = null;
  try { await unslothFetch(c, '/v1/unload', { method: 'POST', body: { model_path: model }, timeoutMs: 60000 }); } catch {}
}
function armIdleUnload(c) {
  clearTimeout(idleTimer);
  const minutes = c.local.managed.idleUnloadMinutes;
  if (!owned || !minutes) return;
  idleTimer = setTimeout(() => { unloadOwned(c).catch(() => {}); }, minutes * 60000);
  idleTimer.unref?.();
}
export function localBusy(c) { busy++; clearTimeout(idleTimer); return () => { busy--; if (busy === 0) armIdleUnload(c); }; }

// The context Nimbus asks for: the configured target, never above the model's own limit.
export function targetContext(c, entry) {
  return Math.min(c.local.managed.loadContextTokens, c.local.contextTokens, entry?.nativeContextTokens || Infinity);
}
// A model id may name its GGUF variant: 'unsloth/Qwen4-35B-A3B-GGUF:UD-Q5_K_XL'. A path such
// as 'C:\\models\\x.gguf' is not split: the part after the last colon has a slash.
export function splitModel(model) {
  const i = String(model).lastIndexOf(':'), repo = String(model).slice(0, i), variant = String(model).slice(i + 1);
  return i > 0 && repo.includes('/') && variant && !/[\\/]/.test(variant) ? { repo, variant } : { repo: String(model), variant: null };
}
// The variant to load when nothing is loaded: the one named in the settings, otherwise the
// one the owner last chose in Unsloth Studio for this model. Without either, Unsloth picks
// its default. (Nimbus once loaded the default Q4 right after the owner's Q5 was unloaded.)
async function chosenVariant(c, model, signal) {
  const { repo, variant } = splitModel(model);
  if (variant) return { repo, variant };
  try {
    const last = await unslothJson(c, '/api/settings/last-local-model', { timeoutMs: 10000, signal });
    if (last?.id === repo && typeof last.gguf_variant === 'string' && last.gguf_variant) return { repo, variant: last.gguf_variant };
  } catch (error) { if (signal?.aborted) throw error; }
  return { repo, variant: null };
}
// Loaded with a smaller window than the target, or split into parallel slots.
export const underfitted = (c, entry) => entry?.loaded && ((entry.instances?.[0]?.context ?? Infinity) < targetContext(c, entry) || entry.parallelSlots > 1);
const isLoaded = (catalog, model) => {
  const { repo, variant } = splitModel(model);
  return !!(catalog.models.find(m => m.id === model)?.loaded || (variant && catalog.models.some(m => m.id === repo && m.loaded && m.variant === variant)));
};
// A model someone else loaded (the owner, in Unsloth Studio) is used exactly as it is: never
// reloaded or replaced. Only a model Nimbus loaded itself may be reloaded, once per process,
// with new settings and the same variant, so agents never cycle the model up and down.
const reloadTried = new Set();
const ownedHere = (c, model) => owned?.origin === origin(c) && owned.model === model;
export function ensureModel(c, model, { signal } = {}) {
  return once('model|' + origin(c) + '|' + model, async () => {
    const before = await readCatalog(c, { signal });
    const entry = before.models.find(m => m.id === model);
    const key = origin(c) + '|' + model;
    if (isLoaded(before, model) && (!underfitted(c, entry) || !ownedHere(c, model) || reloadTried.has(key))) return before;
    const reload = isLoaded(before, model);
    if (reload) reloadTried.add(key);
    const { repo, variant } = reload ? { repo: splitModel(model).repo, variant: entry?.variant ?? owned?.variant ?? null } : await chosenVariant(c, model, signal);
    const failed = detail => localError('local_load_failed', `model ${model} failed to load (${detail})`);
    // GPU memory first, then RAM, then disk: 'manual' with gpu_layers -1 hands placement to
    // llama.cpp's --fit, which fills VRAM and keeps the remaining layers in RAM without
    // shrinking the context; mmap leaves the weights mapped from disk when RAM is short.
    // Unsloth refuses require_idle whenever any model is loaded, which blocked every reload;
    // force_cancel_active:false still refuses (409) while a chat is generating, so no reply is cut off.
    // One slot, so a request gets the whole window. No time limit: a large model takes a
    // while to read from disk; the caller's signal still cancels the wait.
    const response = await unslothFetch(c, '/v1/load', { method: 'POST', signal,
      body: { model_path: repo, ...(variant ? { gguf_variant: variant } : {}), require_idle: false, force_cancel_active: false, max_seq_length: targetContext(c, entry), gpu_memory_mode: 'manual', gpu_layers: -1, load_mode: 'mmap', n_parallel: 1 } });
    const text = await response.text();
    let deferred = null;
    try { deferred = JSON.parse(text)?._deferred_error; } catch {}
    if (!response.ok || deferred) {
      // A reload is an improvement, not a requirement: keep serving the loaded model.
      if (reload) { const now = await readCatalog(c, { signal }); if (isLoaded(now, model)) return now; }
      throw failed(errorText(text));
    }
    for (;;) {
      signal?.throwIfAborted();
      const catalog = await readCatalog(c, { signal });
      if ((isLoaded(catalog, model) || catalog.models.find(m => m.id === repo)?.loaded) && !catalog.loadInFlight) { owned = { origin: origin(c), model, variant }; return catalog; }
      if (!catalog.loadInFlight) break;
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    let detail = 'the server reported it is not loaded after the load request returned';
    try { const progress = await unslothJson(c, '/v1/load-progress', { timeoutMs: 5000 }); if (progress.warning) detail = String(progress.warning).slice(0, 300); } catch {}
    throw failed(detail);
  });
}

export async function startLocalService(c = config()) {
  if (!c.local.enabled || !c.local.managed.enabled || !c.local.managed.autoStart) return null;
  await ensureServer(c);
  return { url: origin(c) };
}
export async function closeLocalService() { clearTimeout(idleTimer); idleTimer = null; owned = null; }
