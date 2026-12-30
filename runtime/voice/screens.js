// Lumos Display, step 09: the known screens.
// A new screen shows a six-digit code; the owner confirms it in the settings
// of Nimbus and only then may it connect. The screen proves who it is with
// its clientId, a long random text only it knows. Only the SHA-256 of the
// clientId is saved, never the clientId or a key itself; waiting codes and
// current keys live in memory only and die with a restart.
import {createHash, randomBytes, randomInt, timingSafeEqual} from 'node:crypto';

const DEVICE_RE = /^[A-Za-z0-9:_-]{5,64}$/;
const CODE_SECONDS = 600; // a code is valid for ten minutes
const MAX_WAITING = 5;
const DEFAULT_SETTINGS = {volume: 70, brightness: 80, dimMinutes: 5, followUp: true, alone: true};
const LIMITS = {volume: [0, 100], brightness: [5, 100], dimMinutes: [1, 240]};

function fail(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

const sha = text => createHash('sha256').update(text).digest('hex');

function checkName(name) {
  const t = String(name ?? '').trim();
  if (!t || t.length > 40) throw fail('name', 'name must be 1 to 40 characters');
  return t;
}

// Every given field is checked before anything is changed (rule: update).
function checkSettings(given) {
  if (typeof given !== 'object' || given === null || Array.isArray(given)) throw fail('settings', 'settings must be an object');
  const out = {};
  for (const [key, value] of Object.entries(given)) {
    if (key === 'followUp' || key === 'alone') { // alone: he may do small things by himself
      if (typeof value !== 'boolean') throw fail(key, `${key} must be true or false`);
      out[key] = value;
    } else if (key in LIMITS) {
      const [lo, hi] = LIMITS[key];
      if (!Number.isInteger(value) || value < lo || value > hi) throw fail(key, `${key} must be a whole number from ${lo} to ${hi}`);
      out[key] = value;
    } else {
      throw fail(key, `unknown setting: ${key}`);
    }
  }
  return out;
}

// A row as the outside world sees it: never a hash, settings always whole.
const screenOf = row => ({
  id: row.id,
  deviceId: row.device_id,
  name: row.name,
  createdAt: row.created_at,
  lastSeen: row.last_seen,
  firmware: row.firmware,
  settings: {...DEFAULT_SETTINGS, ...JSON.parse(row.settings || '{}')},
});

export function createScreens({db, now = () => Math.floor(Date.now() / 1000), random = randomBytes, codes = () => randomInt(0, 1000000)} = {}) {
  db.exec(`CREATE TABLE IF NOT EXISTS voice_screens(
    id INTEGER PRIMARY KEY, device_id TEXT NOT NULL UNIQUE, client_hash TEXT NOT NULL,
    name TEXT NOT NULL, created_at INTEGER NOT NULL, last_seen INTEGER, firmware TEXT,
    settings TEXT NOT NULL DEFAULT '{}')`);
  const waiting = new Map(); // code -> {deviceId, clientHash, since}; memory only
  const keys = new Map(); // SHA-256 of the key -> deviceId; memory only, never the key itself

  const rowFor = deviceId => db.prepare('SELECT * FROM voice_screens WHERE device_id = ?').get(deviceId);

  function sameHash(stored, clientId) {
    const a = Buffer.from(stored, 'hex');
    const b = Buffer.from(sha(clientId), 'hex');
    return a.length === b.length && timingSafeEqual(a, b);
  }

  // Codes that are too old are gone (rule: ten minutes).
  function prune() {
    const t = now();
    for (const [code, w] of waiting) if (t - w.since >= CODE_SECONDS) waiting.delete(code);
  }

  function forgetKeys(deviceId) {
    for (const [key, device] of keys) if (device === deviceId) keys.delete(key);
  }

  function contact({deviceId, clientId, firmware = '', address} = {}) {
    if (typeof deviceId !== 'string' || !DEVICE_RE.test(deviceId) ||
        typeof clientId !== 'string' || clientId.length < 16 || clientId.length > 128) {
      return {state: 'refused'};
    }
    const row = rowFor(deviceId);
    if (row && sameHash(row.client_hash, clientId)) {
      // Known: last_seen (and firmware when given), a new key replaces the old.
      if (firmware) db.prepare('UPDATE voice_screens SET last_seen = ?, firmware = ? WHERE id = ?').run(now(), firmware, row.id);
      else db.prepare('UPDATE voice_screens SET last_seen = ? WHERE id = ?').run(now(), row.id);
      forgetKeys(deviceId);
      const key = random(32).toString('hex');
      keys.set(sha(key), deviceId); // only the hash is kept, also in memory (rule 09b)
      return {state: 'known', screen: screenOf(rowFor(deviceId)), key};
    }
    prune();
    // A code belongs to deviceId and clientId together (rule 09b): the same
    // deviceId with another clientId gets a code of its own.
    for (const [code, w] of waiting) if (w.deviceId === deviceId && sameHash(w.clientHash, clientId)) return {state: 'waiting', code};
    // Step 37: at most two waiting codes of one address, so a stranger cannot
    // hold all five places; without an address everything is as before.
    if (typeof address === 'string' && [...waiting.values()].filter(w => w.address === address).length >= 2) return {state: 'full'};
    if (waiting.size >= MAX_WAITING) return {state: 'full'};
    const clientHash = sha(clientId); // only the hash is kept, also in memory
    let code;
    do code = String(codes()).padStart(6, '0'); while (waiting.has(code)); // never the same twice
    waiting.set(code, {deviceId, clientHash, since: now(), address: typeof address === 'string' ? address : undefined});
    return {state: 'waiting', code};
  }

  const waitingList = () => {
    prune();
    // Step 37: replaces names the known screen with the same deviceId that
    // this code would replace, so the owner sees what he would lose.
    return [...waiting].map(([code, w]) => ({code, deviceId: w.deviceId, since: w.since, replaces: rowFor(w.deviceId)?.name ?? null}));
  };

  function approve(code, name) {
    prune();
    const w = waiting.get(code);
    if (!w) throw fail('unknown_code', 'unknown or expired code');
    const finalName = name == null || String(name).trim() === '' ? 'Lumos' : checkName(name);
    waiting.delete(code);
    // Rule 09b: when one code is confirmed, the other codes of this deviceId
    // are forgotten, so a stranger cannot ride along on the same deviceId.
    for (const [other, w2] of waiting) if (w2.deviceId === w.deviceId) waiting.delete(other);
    const existing = rowFor(w.deviceId);
    if (existing) {
      // A screen already in the table is replaced, its settings stay.
      db.prepare('UPDATE voice_screens SET client_hash = ?, name = ?, created_at = ?, last_seen = NULL, firmware = NULL WHERE id = ?')
        .run(w.clientHash, finalName, now(), existing.id);
      forgetKeys(w.deviceId);
    } else {
      db.prepare('INSERT INTO voice_screens (device_id, client_hash, name, created_at, settings) VALUES (?, ?, ?, ?, ?)')
        .run(w.deviceId, w.clientHash, finalName, now(), JSON.stringify(DEFAULT_SETTINGS));
    }
    return screenOf(rowFor(w.deviceId));
  }

  function refuse(code) {
    return waiting.delete(code);
  }

  // Rule 09b: a key that is not a text of 64 characters is refused before
  // anything else; the hash of what is given is compared with timingSafeEqual.
  function open(key) {
    if (typeof key !== 'string' || key.length !== 64) return null;
    const given = Buffer.from(sha(key), 'hex');
    for (const [hash, deviceId] of keys) {
      if (!timingSafeEqual(given, Buffer.from(hash, 'hex'))) continue;
      const row = rowFor(deviceId);
      return row ? screenOf(row) : null;
    }
    return null;
  }

  const list = () => db.prepare('SELECT * FROM voice_screens ORDER BY id').all().map(screenOf);
  const get = id => {
    const row = db.prepare('SELECT * FROM voice_screens WHERE id = ?').get(id);
    return row ? screenOf(row) : null;
  };

  function update(id, {name, settings} = {}) {
    const row = db.prepare('SELECT * FROM voice_screens WHERE id = ?').get(id);
    if (!row) throw fail('not_found', 'no screen with this id');
    const changes = {};
    if (name !== undefined) changes.name = checkName(name);
    if (settings !== undefined) changes.settings = JSON.stringify({...screenOf(row).settings, ...checkSettings(settings)});
    if (Object.keys(changes).length) {
      db.prepare('UPDATE voice_screens SET name = ?, settings = ? WHERE id = ?')
        .run(changes.name ?? row.name, changes.settings ?? row.settings, id);
    }
    return screenOf(db.prepare('SELECT * FROM voice_screens WHERE id = ?').get(id));
  }

  function remove(id) {
    const row = db.prepare('SELECT * FROM voice_screens WHERE id = ?').get(id);
    if (!row) return false;
    db.prepare('DELETE FROM voice_screens WHERE id = ?').run(id);
    forgetKeys(row.device_id);
    return true;
  }

  return {contact, waiting: waitingList, approve, refuse, open, list, get, update, remove};
}

// Against guessing: after `limit` failures within `seconds`, no entry is
// allowed until then; a success forgets the failures. At most 1,000 addresses.
export function createGuard({limit = 5, seconds = 600, now = () => Math.floor(Date.now() / 1000)} = {}) {
  const fails = new Map(); // address -> timestamps of recent failures
  const fresh = (list, t) => list.filter(x => t - x < seconds);

  function allowed(address) {
    const list = fails.get(address);
    if (!list) return true;
    const kept = fresh(list, now());
    if (kept.length !== list.length) fails.set(address, kept);
    return kept.length < limit;
  }

  function failed(address) {
    const list = fresh(fails.get(address) ?? [], now());
    list.push(now());
    fails.set(address, list);
    while (fails.size > 1000) fails.delete(fails.keys().next().value); // oldest first
  }

  const passed = address => { fails.delete(address); };

  return {allowed, failed, passed};
}
