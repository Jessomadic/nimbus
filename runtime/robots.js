// robots.txt (RFC 9309) and per-site pacing for Nimbus's own automated fetches of
// third-party sites (research_fetch, check_links, scholar_search, health_probe).
// Nimbus matches the product token "Nimbus" (case-insensitive), falling back to
// the "*" group.
//
// RFC 9309 behaviour:
// - 2xx: parse and obey the rules for the matching group;
// - 4xx (including 404) except 429: no restrictions;
// - 429, 5xx, network failure or timeout: the site is treated as fully disallowed;
// - up to 5 redirects are followed for robots.txt itself, each hop signed for its
//   own host;
// - the most specific (longest) matching rule wins; Allow wins a tie;
// - "*" matches any characters and "$" anchors the end of the path; paths and rules
//   are compared in one percent-encoded form;
// - at most 500 KiB of the file is parsed; results are cached for 24 hours.
// Requests to one host are spaced at least MIN_INTERVAL_MS apart, robots.txt
// fetches and redirect hops included. Loopback hosts (the operator's own
// machine) are exempt from both.

export const PRODUCT_TOKEN = 'Nimbus';
const MAX_BYTES = 512000, CACHE_MS = 24 * 3600 * 1000, ROBOTS_TIMEOUT_MS = 10000, MAX_REDIRECTS = 5;
const MAX_SITES = 1000, MATCH_BUDGET = 20_000_000;
export const MIN_INTERVAL_MS = 1000;

export function isLoopback(hostname) {
  const h = String(hostname).toLowerCase().replace(/^\[|\]$/g, '');
  return h === 'localhost' || h.endsWith('.localhost') || h === '::1' || /^127(?:\.\d{1,3}){3}$/.test(h);
}

// The product token a User-agent line names: its leading letters, "_" and "-"
// (so "Nimbus/0.2" names "nimbus"), or "*".
function agentToken(value) {
  if (value.startsWith('*')) return '*';
  return (/^[A-Za-z_-]+/.exec(value)?.[0] || '').toLowerCase();
}

// Parses robots.txt text into groups: [{agents: [lowercase tokens], rules: [{allow, path}]}].
// Consecutive User-agent lines share one group; only an Allow or Disallow line
// ends that run. Other lines (Sitemap, Crawl-delay, unknown) are ignored.
export function parseRobots(text) {
  const groups = [];
  let current = null, lastWasAgent = false;
  for (const raw of String(text).replace(/^﻿/, '').split(/\r\n|\r|\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1].toLowerCase(), value = m[2].trim();
    if (key === 'user-agent') {
      if (!current || !lastWasAgent) { current = {agents: [], rules: []}; groups.push(current); }
      const token = agentToken(value);
      if (token) current.agents.push(token);
      lastWasAgent = true;
    } else if (key === 'allow' || key === 'disallow') {
      lastWasAgent = false;
      if (current && value) current.rules.push({allow: key === 'allow', path: normalizePath(value)});
    }
  }
  return groups;
}

// Rules for `token`: every group naming it (merged), else every "*" group, else none.
export function rulesFor(groups, token = PRODUCT_TOKEN) {
  const t = token.toLowerCase();
  const named = groups.filter(g => g.agents.includes(t));
  const chosen = named.length ? named : groups.filter(g => g.agents.includes('*'));
  return chosen.flatMap(g => g.rules);
}

const UNRESERVED = /^[A-Za-z0-9\-._~]$/;

// One comparable form (RFC 9309 2.2.2): characters outside printable ASCII are
// UTF-8 percent-encoded, escapes of unreserved characters are decoded, and every
// other escape is upper-cased. "*" and "$" are left alone.
export function normalizePath(p) {
  let out = '';
  for (const ch of String(p)) {
    const code = ch.codePointAt(0);
    out += code > 0x7e || code < 0x21 ? [...Buffer.from(ch, 'utf8')].map(b => '%' + b.toString(16).toUpperCase().padStart(2, '0')).join('') : ch;
  }
  return out.replace(/%([0-9a-fA-F]{2})/g, (_, hex) => {
    const c = String.fromCharCode(parseInt(hex, 16));
    return UNRESERVED.test(c) ? c : '%' + hex.toUpperCase();
  });
}

// Wildcard match in time linear in pattern x target (no backtracking): tracks
// every position in `target` the pattern so far can end at. `budget.left`
// counts steps across one allowedBy call.
function matchLength(pattern, target, budget) {
  const anchored = pattern.endsWith('$');
  const body = anchored ? pattern.slice(0, -1) : pattern;
  const literal = body.replace(/\*/g, '').length;
  if (literal > target.length) return -1;
  let positions = [0];
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === '*') {
      while (body[i + 1] === '*') i++;
      const from = positions[0];
      positions = [];
      for (let p = from; p <= target.length; p++) positions.push(p);
      budget.left -= positions.length;
    } else {
      const next = [];
      for (const p of positions) if (p < target.length && target[p] === ch) next.push(p + 1);
      budget.left -= positions.length;
      if (!next.length) return -1;
      positions = next;
    }
    if (budget.left < 0) throw Object.assign(new Error('robots.txt rules are too costly to evaluate'), {code: 'ROBOTS_TOO_COMPLEX'});
  }
  if (anchored && positions[positions.length - 1] !== target.length) return -1;
  return literal + (anchored ? 1 : 0);
}

// True when `pathAndQuery` (e.g. "/a/b?c=d") may be fetched under `rules`. A rule
// set too costly to evaluate disallows (the cautious reading).
export function allowedBy(rules, pathAndQuery) {
  const target = normalizePath(pathAndQuery || '/');
  if (target === '/robots.txt') return true;
  const budget = {left: MATCH_BUDGET};
  let best = null;
  try {
    for (const rule of rules) {
      const length = matchLength(rule.path, target, budget);
      if (length < 0) continue;
      if (!best || length > best.length || (length === best.length && rule.allow && !best.allow)) best = {length, allow: rule.allow};
    }
  } catch (error) {
    if (error.code === 'ROBOTS_TOO_COMPLEX') return false;
    throw error;
  }
  return best ? best.allow : true;
}

// Waits for `promise`, or rejects with the caller's abort reason; the promise
// itself keeps running for anyone else waiting on it.
function abortable(promise, signal) {
  if (!signal) return promise;
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, {once: true});
    promise.then(value => { signal.removeEventListener('abort', onAbort); resolve(value); },
      error => { signal.removeEventListener('abort', onAbort); reject(error); });
  });
}

function remember(map, key, value) {
  map.delete(key); map.set(key, value);
  while (map.size > MAX_SITES) map.delete(map.keys().next().value);
}

// One gate per process. fetchImpl defaults to global fetch; now() and sleep() are
// injectable for tests.
export function createRobotsGate({fetchImpl = (...a) => fetch(...a), now = () => Date.now(), sleep = ms => new Promise(r => setTimeout(r, ms)), userAgent = 'Nimbus', robotsTimeoutMs = ROBOTS_TIMEOUT_MS} = {}) {
  const cache = new Map(), lastRequest = new Map(), queues = new Map(), inflight = new Map();

  // A per-host queue: each waiter is let through MIN_INTERVAL_MS after the one
  // before it. A waiter that gives up leaves the queue and uses no slot.
  function pace(host, signal) {
    signal?.throwIfAborted();
    let queue = queues.get(host);
    if (!queue) { queue = {waiters: [], running: false}; queues.set(host, queue); }
    return new Promise((resolve, reject) => {
      const waiter = {resolve};
      if (signal) {
        waiter.signal = signal;
        waiter.onAbort = () => {
          const i = queue.waiters.indexOf(waiter);
          if (i >= 0) { queue.waiters.splice(i, 1); reject(signal.reason); }
        };
        signal.addEventListener('abort', waiter.onAbort, {once: true});
      }
      queue.waiters.push(waiter);
      pump(host, queue);
    });
  }

  async function pump(host, queue) {
    if (queue.running) return;
    queue.running = true;
    try {
      while (queue.waiters.length) {
        const wait = (lastRequest.get(host) ?? -Infinity) + MIN_INTERVAL_MS - now();
        if (wait > 0) await sleep(wait);
        const waiter = queue.waiters.shift();
        if (!waiter) break;
        waiter.signal?.removeEventListener('abort', waiter.onAbort);
        remember(lastRequest, host, now());
        waiter.resolve();
      }
    } finally {
      queue.running = false;
      if (!queue.waiters.length && queues.get(host) === queue) queues.delete(host);
    }
  }

  // One robots.txt fetch per origin at a time, shared by every caller. It runs on
  // its own timeout, not a caller's signal, so one caller giving up neither
  // cancels it for the others nor caches the site as unreachable.
  function load(origin, signal, fetcher) {
    const hit = cache.get(origin);
    if (hit && hit.until > now()) return hit;
    let pending = inflight.get(origin);
    if (!pending) {
      pending = fetchRobots(origin, fetcher).finally(() => inflight.delete(origin));
      inflight.set(origin, pending);
    }
    return abortable(pending, signal);
  }

  // Follows redirects itself so that each hop is paced and identified (signed)
  // for its own host; `fetcher` adds Nimbus's identity per call.
  async function fetchRobots(origin, fetcher) {
    let entry;
    try {
      // The timeout starts once the first request's pacing slot is granted, so
      // time spent queued behind Nimbus's own requests never counts against it.
      let target = new URL('/robots.txt', origin), res, signal;
      for (let hop = 0; ; hop++) {
        if (!isLoopback(target.hostname)) await pace(target.hostname, signal);
        signal ??= AbortSignal.timeout(robotsTimeoutMs);
        res = await fetcher(target, {redirect: 'manual', signal, headers: {accept: 'text/plain', 'user-agent': userAgent}});
        const location = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
        if (!location) break;
        await res.body?.cancel();
        if (hop >= MAX_REDIRECTS) { res = null; break; }
        const next = new URL(location, target);
        if (!['http:', 'https:'].includes(next.protocol) || next.username || next.password) { res = null; break; }
        target = next;
      }
      if (!res) {
        entry = {status: 0, unreachable: true, error: 'too many or unsafe redirects'};
      } else if (res.status >= 200 && res.status < 300) {
        const reader = res.body?.getReader(); const chunks = []; let total = 0;
        if (reader) { try { for (;;) { const {value, done} = await reader.read(); if (done) break; chunks.push(value); total += value.length; if (total >= MAX_BYTES) { await reader.cancel(); break; } } } finally { reader.releaseLock(); } }
        const text = Buffer.concat(chunks.map(c => Buffer.from(c))).subarray(0, MAX_BYTES).toString('utf8');
        entry = {status: res.status, rules: rulesFor(parseRobots(text))};
      } else if (res.status >= 400 && res.status < 500 && res.status !== 429) {
        await res.body?.cancel(); entry = {status: res.status, rules: []};
      } else {
        await res.body?.cancel(); entry = {status: res.status, unreachable: true};
      }
    } catch (error) {
      entry = {status: 0, unreachable: true, error: String(error?.name || 'error')};
    }
    entry.until = now() + (entry.unreachable ? 3600 * 1000 : CACHE_MS);
    remember(cache, origin, entry);
    return entry;
  }

  // Throws when robots.txt forbids `url`; otherwise waits for the host's pacing slot.
  // allowUnreadable (health probes): an explicit Disallow still refuses, but when
  // robots.txt cannot be read at all (server error, 429, network failure, bad
  // redirects) the caller is paced and let through, so a single status check can
  // observe the outage itself instead of being blocked by it.
  async function check(url, {signal, fetcher = fetchImpl, allowUnreadable = false} = {}) {
    const u = new URL(url);
    if (isLoopback(u.hostname)) return {exempt: true};
    const entry = await load(u.origin, signal, fetcher);
    if (entry.unreachable && allowUnreadable) {
      await pace(u.hostname, signal);
      return {allowed: true, robotsUnreachable: true};
    }
    if (entry.unreachable) {
      const error = new Error(`robots.txt for ${u.origin} could not be read (${entry.status ? 'HTTP ' + entry.status : entry.error}); Nimbus treats the site as disallowed for now (RFC 9309)`);
      error.code = 'ROBOTS_UNREACHABLE'; error.status = entry.status; throw error;
    }
    if (!allowedBy(entry.rules, u.pathname + u.search)) {
      const error = new Error(`robots.txt for ${u.origin} disallows ${PRODUCT_TOKEN} from fetching ${u.pathname}`);
      error.code = 'ROBOTS_DISALLOWED'; throw error;
    }
    await pace(u.hostname, signal);
    return {allowed: true};
  }

  return {check, clear: () => { cache.clear(); lastRequest.clear(); }};
}

// The one gate every Nimbus tool shares, so pacing and the robots.txt cache are
// per host across research fetches and health probes alike.
export const sharedRobots = createRobotsGate();
