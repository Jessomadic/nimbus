import fs from 'node:fs';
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

export async function unslothFetch(c, pathname, { method = 'GET', body, timeoutMs = 10000, signal } = {}) {
  const token = await localToken(c.local);
  const timeout = AbortSignal.timeout(timeoutMs);
  let response;
  try {
    response = await fetch(origin(c) + pathname, { method, redirect: 'error',
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body), signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  } catch (error) {
    if (signal?.aborted) throw error;
    if (error?.name === 'TimeoutError') throw localError('local_timeout', `request timed out after ${Math.round(timeoutMs / 1000)}s`, error);
    throw localError('local_unreachable', `not reachable at ${hostOf(c)} (${error?.cause?.code || error?.message})`, error);
  }
  if (response.status === 401 || response.status === 403) { await response.body?.cancel(); throw localError('local_auth', `API key rejected (${response.status})${token ? '' : '; no key is configured (set local.tokenDpapiFile or ' + c.local.tokenEnv + ')'}`); }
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
export async function probeHealth(c, timeoutMs = 2000) {
  try {
    const response = await fetch(healthTarget(c), { redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
    await response.body?.cancel();
    return response.ok ? { ok: true } : { ok: false, reason: `health check returned ${response.status}` };
  } catch (error) { return { ok: false, reason: error?.cause?.code || error?.message || 'unreachable' }; }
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
  const deadline = Date.now() + c.local.managed.startTimeoutSeconds * 1000;
  while (Date.now() < deadline) {
    if (spawnError) throw fail(spawnError.message);
    if ((await probeHealth(c)).ok) return;
    if (exitCode !== null && exitCode !== 0) throw fail(`the launcher exited with code ${exitCode}`);
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  throw fail(`no healthy response within ${c.local.managed.startTimeoutSeconds}s; first probe: ${firstReason}`);
}
export function ensureServer(c = config()) {
  return once('server|' + origin(c), async () => {
    const first = await probeHealth(c);
    if (first.ok) return;
    if (!c.local.managed.enabled || !c.local.managed.autoStart) throw localError('local_unreachable', `not running at ${hostOf(c)} and auto-start is disabled (${first.reason})`);
    await startServer(c, first.reason);
  });
}

// Catalog in the shape the rest of Nimbus consumes. Unsloth's models listing carries per-model
// context only for loaded models; the active model's tool support comes from /v1/status.
export async function readCatalog(c, { timeoutMs = 10000, signal } = {}) {
  const [list, status] = await Promise.all([unslothJson(c, '/v1/models', { timeoutMs, signal }), unslothJson(c, '/v1/status', { timeoutMs, signal })]);
  const active = status.active_model || status.model_identifier || null;
  const loadedIds = new Set([...(Array.isArray(status.loaded) ? status.loaded : []), ...(active ? [active] : [])]);
  const models = (list.data || []).filter(m => m && typeof m.id === 'string').map(m => {
    const loaded = m.loaded === true || loadedIds.has(m.id), isActive = m.id === active;
    const context = m.context_length ?? (isActive ? status.context_length : undefined);
    return { id: m.id, loaded, toolCapable: loaded && isActive ? status.supports_tools === true : undefined,
      contextTokens: m.max_context_length ?? (isActive ? status.max_context_length : undefined) ?? undefined,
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

export function ensureModel(c, model, { signal } = {}) {
  return once('model|' + origin(c) + '|' + model, async () => {
    const before = await readCatalog(c, { signal });
    if (before.models.find(m => m.id === model)?.loaded) return before;
    const seconds = c.local.managed.loadTimeoutSeconds, deadline = Date.now() + seconds * 1000;
    const failed = detail => localError('local_load_failed', `model ${model} failed to load (${detail})`);
    let response;
    try {
      response = await unslothFetch(c, '/v1/load', { method: 'POST', timeoutMs: seconds * 1000, signal,
        body: { model_path: model, require_idle: true, max_seq_length: Math.min(c.local.managed.loadContextTokens, c.local.contextTokens) } });
    } catch (error) {
      if (error.code === 'local_timeout') throw localError('local_timeout', `model ${model} did not finish loading within ${seconds}s`, error);
      throw error;
    }
    const text = await response.text();
    let deferred = null;
    try { deferred = JSON.parse(text)?._deferred_error; } catch {}
    if (!response.ok || deferred) throw failed(errorText(text));
    for (;;) {
      const catalog = await readCatalog(c, { signal });
      if (catalog.models.find(m => m.id === model)?.loaded) { owned = { model }; return catalog; }
      if (!catalog.loadInFlight) break;
      if (Date.now() >= deadline) throw localError('local_timeout', `model ${model} did not finish loading within ${seconds}s`);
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
