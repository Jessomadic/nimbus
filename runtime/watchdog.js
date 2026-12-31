// The watchdog: looks after the services Nimbus depends on and those the owner adds, and says so when one stops working
// or works again. No model is asked. The idea comes from Nimbus by Brandon-Rios (MIT, see
// vendor/nimbus-upstream-LICENSE.txt); what is checked here is what this Nimbus really uses.
import fs from 'node:fs';
import net from 'node:net';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {db, q, getSetting, setSetting, DATA_DIR} from '../db.js';

db.exec(`CREATE TABLE IF NOT EXISTS watch_state (key TEXT PRIMARY KEY, state TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '', since INTEGER NOT NULL, checked INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS watch_log (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, name TEXT NOT NULL, state TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL);`);
const MINUTE = 60000, HOUR = 60 * MINUTE, DAY = 24 * HOUR, HOST = /^(?!-)[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/;
const day = t => new Date(t).toLocaleDateString('en-US', {month: 'long', day: 'numeric'});
const whole = t => t && t[0].toUpperCase() + t.slice(1) + (/[.!?]$/.test(t) ? '' : '.');
const lasted = ms => ms < 90 * 1000 ? 'a minute' : ms < 90 * MINUTE ? Math.round(ms / MINUTE) + ' minutes' : ms < 36 * HOUR ? Math.round(ms / HOUR) + ' hours' : Math.round(ms / DAY) + ' days';

// ---------- asking ----------
const REASONS = {ENOTFOUND: 'its name is not known in the network', EAI_AGAIN: 'its name is not known in the network', ECONNREFUSED: 'the computer answers, but nothing runs there', EHOSTUNREACH: 'it cannot be reached', ENETUNREACH: 'there is no network', ECONNRESET: 'it closed the connection'};
const reason = error => REASONS[error?.code] || String(error?.message || error || 'it did not answer').slice(0, 200);
export const tcp = (host, port, ms = 4000) => new Promise(resolve => {
  const s = net.connect({host, port}), end = r => { s.destroy(); resolve(r); };
  s.setTimeout(ms, () => end({ok: false, detail: 'it did not answer'})); s.once('connect', () => end({ok: true})); s.once('error', e => end({ok: false, detail: reason(e)}));
});
// Only whether somebody answers: also a page that asks for a password is there. Certificates of devices at home are often
// made by themselves; nothing is sent, so that does not matter here.
export const web = (url, ms = 8000) => new Promise(resolve => {
  const r = (url.startsWith('https:') ? https : http).request(url, {method: 'GET', rejectUnauthorized: false, headers: {'user-agent': 'Nimbus', connection: 'close'}}, res => { res.destroy(); resolve(res.statusCode < 500 ? {ok: true} : {ok: false, detail: `it answers with error ${res.statusCode}`}); });
  r.setTimeout(ms, () => r.destroy(new Error('it did not answer'))); r.on('error', e => resolve({ok: false, detail: reason(e)})); r.end();
});
const ping = host => new Promise(resolve => execFile('ping', process.platform === 'win32' ? ['-n', '1', '-w', '3000', host] : ['-c', '1', '-W', '3', host], {windowsHide: true, timeout: 8000}, (error, out) => resolve(!error && /ttl=/i.test(out) ? {ok: true} : {ok: false, detail: 'it did not answer'})));
// What the owner types: a web address, computer:port, or the name or address of a computer.
export function readTarget(text) {
  const t = String(text || '').trim(), fail = () => { throw Object.assign(new Error('Give a web address (https://…), a computer with a port (server:32400) or only its name or address.'), {statusCode: 400}); };
  if (/^https?:\/\//i.test(t)) { let u; try { u = new URL(t); } catch { fail(); } if (u.username || u.password) throw Object.assign(new Error('Leave the name and password out of the address.'), {statusCode: 400}); return {target: u.href, ask: () => web(u.href)}; }
  const m = /^(.+?)(?::(\d{1,5}))?$/.exec(t), port = Number(m?.[2]); if (!m || !HOST.test(m[1]) || m[2] && !(port > 0 && port < 65536)) fail();
  return {target: t, ask: () => m[2] ? tcp(m[1], port) : ping(m[1])};
}

// ---------- what Nimbus itself needs ----------
// d: {config(), lumos, pool, backup(), startedAt, cloudStatus(), claudeStatus(), statfs?, readFile?, reach?}
export function ownChecks(d) {
  const reach = d.reach || tcp, statfs = d.statfs || fs.promises.statfs, readFile = d.readFile || (f => fs.promises.readFile(f, 'utf8')), c = () => d.config(), server = () => c().local.serverHost || c().local.serverName || '';
  const renewals = () => c().lumos.renewalLog || 'C:\\Program Files\\Lumos Hermes Backend\\Renewal\\renewal.log', GB = 1e9;
  const space = async (folder, least) => { const s = await statfs(folder), free = s.bavail * s.bsize; return free < least ? `${path.parse(folder).root.replace(/[\\/]+$/, '') || folder} has only ${(free / GB).toFixed(0)} GB left` : ''; };
  return [
    {key: 'internet', name: 'Internet', run: async () => (await Promise.all([reach('1.1.1.1', 443), reach('8.8.8.8', 53), reach('9.9.9.9', 443)])).some(r => r.ok) ? {ok: true} : {ok: false, detail: 'This PC has no connection to the internet.'}},
    {key: 'server', name: () => c().local.serverName || 'Model server', when: () => c().local.enabled && c().local.external && HOST.test(server()), run: async () => { const r = await Promise.all([reach(server(), 22), reach(server(), 445)]); return r.some(x => x.ok) ? {ok: true} : {ok: false, detail: `${c().local.serverName} cannot be reached: ${r[0].detail}.`}; }},
    {key: 'models', name: 'Local models', needs: 'server', when: () => c().local.enabled && c().local.external && c().local.mainEnabled !== false, run: async () => { const s = d.pool.state(); return s.failure && !s.waking ? {ok: false, detail: s.failure} : {ok: true}; }},
    {key: 'imessage', name: 'iMessage', needs: 'internet', when: () => !!c().lumos?.enabled, run: () => d.lumos.bridgeHealth()},
    // Renewing failed for two weeks in December 2026 and nobody was told.
    {key: 'certificate', name: 'iMessage certificate', every: HOUR, when: () => !!c().lumos?.enabled, run: async () => {
      let log; try { log = await readFile(renewals()); } catch { return null; }
      const last = [...log.matchAll(/Certificate expires (\S+Z)\. Renewal due (\S+Z)/g)].at(-1); if (!last) return null; const ends = Date.parse(last[1]), due = Date.parse(last[2]);
      return Date.now() > due + 2 * DAY ? {ok: false, detail: `Renewing it has not worked since ${day(due)}. Without it iMessage ends on ${day(ends)}.`} : {ok: true, detail: `Valid until ${day(ends)}`};
    }},
    {key: 'backup', name: 'Backup', every: 10 * MINUTE, quiet: true, when: () => !!d.backup().target, run: async () => {
      const b = d.backup(); if (b.lastSuccessAt && Date.now() - b.lastSuccessAt < 36 * HOUR) return {ok: true, detail: `Last one ${new Date(b.lastSuccessAt).toLocaleString('en-US', {weekday: 'long', hour: 'numeric', minute: '2-digit'})}`};
      return Date.now() - d.startedAt < 2 * HOUR ? null : {ok: false, // a PC that was off first gets the time to make up for it
        detail: b.lastSuccessAt ? `The last complete backup is from ${day(b.lastSuccessAt)}.` : 'There is no complete backup yet.'};
    }},
    {key: 'disk', name: 'Disk space', every: 10 * MINUTE, run: async () => { const roots = new Set([path.parse(DATA_DIR).root, process.env.SystemDrive ? process.env.SystemDrive + '\\' : '/']), low = (await Promise.all([...roots].map(r => space(r, 20 * GB)))).filter(Boolean); return low.length ? {ok: false, detail: low.join(', ') + '.'} : {ok: true}; }},
    {key: 'backup-disk', name: 'Space for backups', every: HOUR, needs: 'server', when: () => !!d.backup().target, run: async () => { let low; try { low = await space(d.backup().target, 100 * GB); } catch (error) { return {ok: false, detail: `The backup folder cannot be opened: ${reason(error)}.`}; } return low ? {ok: false, detail: low + '.'} : {ok: true}; }},
    {key: 'chatgpt', name: 'ChatGPT sign-in', every: 30 * MINUTE, needs: 'internet', when: () => c().cloud?.enabled !== false, run: async () => { const s = await d.cloudStatus(); return s.ok && s.subscription ? {ok: true} : {ok: false, detail: s.ok ? 'Codex is signed in without a ChatGPT plan.' : s.error ? `ChatGPT does not answer: ${String(s.error).slice(0, 200)}` : 'Nimbus is signed out of ChatGPT. Sign in under Settings → ChatGPT.'}; }},
    {key: 'claude', name: 'Claude sign-in', every: 30 * MINUTE, needs: 'internet', when: () => !!c().claude?.enabled, run: async () => { const s = await d.claudeStatus(); return s.ok || s.limited ? {ok: true} : {ok: false, detail: s.error ? `Claude does not answer: ${String(s.error).slice(0, 200)}` : 'Nimbus is signed out of Claude. Sign in under Settings → Claude.'}; }}
  ];
}

// ---------- the watch itself ----------
// Down is only what failed twice in a row, the second time after a short while: a restart or one lost answer is no news.
// told({name, state, detail, text, quiet}) hears every change once, also across restarts of Nimbus.
export function createWatchdog({checks, told = () => {}, changed = () => {}, now = Date.now, every = 2 * MINUTE, again = 45000, patience = 20000}) {
  const list = key => { try { const v = JSON.parse(getSetting(key) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };
  const failing = new Map(), next = new Map(); let running = null, timer = null, stopped = true;
  const all = () => [...checks, ...list('watch_own').map(o => ({key: o.key, name: o.name, target: o.target, own: true, run: () => readTarget(o.target).ask()}))];
  const nameOf = k => typeof k.name === 'function' ? k.name() : k.name, usable = k => { try { return k.when ? !!k.when() : true; } catch { return false; } }, off = () => new Set(list('watch_off')), stateOf = key => q('SELECT * FROM watch_state WHERE key=?').get(key);
  const isDown = key => failing.has(key) || stateOf(key)?.state === 'down';
  function save(k, state, detail, since) {
    const before = stateOf(k.key), t = now(), start = before?.state === state ? before.since : since ?? t; q('INSERT INTO watch_state(key,state,detail,since,checked) VALUES(?,?,?,?,?) ON CONFLICT(key) DO UPDATE SET state=excluded.state,detail=excluded.detail,since=excluded.since,checked=excluded.checked').run(k.key, state, detail, start, t);
    if (state === (before?.state || 'up')) return before?.detail !== detail && state === 'down';
    q('INSERT INTO watch_log(key,name,state,detail,at) VALUES(?,?,?,?,?)').run(k.key, nameOf(k), state, detail, t); q('DELETE FROM watch_log WHERE id<=(SELECT max(id)-500 FROM watch_log)').run();
    try { told({key: k.key, name: nameOf(k), state, detail, quiet: !!k.quiet, text: state === 'down' ? `⚠ ${nameOf(k)} does not work. ${detail}` : `${nameOf(k)} works again, after ${lasted(t - before.since)}.`}); } catch (error) { console.error('Watchdog:', error.message); }
    return true;
  }
  async function look(k) {
    let clock, r; try { r = await Promise.race([Promise.resolve().then(() => k.run()), new Promise((_, no) => { clock = setTimeout(() => no(new Error('it did not answer')), patience); })]); } catch (error) { r = {ok: false, detail: reason(error)}; } finally { clearTimeout(clock); }
    next.set(k.key, now() + (k.every || every)); if (!r) return false; const text = String(r.detail || '').trim(), detail = r.ok ? text : whole(text || 'it did not answer');
    if (r.ok) { failing.delete(k.key); return save(k, 'up', detail); }
    const first = failing.get(k.key) ?? now(); if (!failing.has(k.key) && stateOf(k.key)?.state !== 'down') { failing.set(k.key, first); next.set(k.key, now() + again); return false; }
    next.set(k.key, Math.min(next.get(k.key), now() + every)); return save(k, 'down', detail, first); // what is down is looked at often, so that "works again" comes soon
  }
  // force: everything now, because the owner asked.
  function sweep({force = false} = {}) {
    if (running) return force ? running.then(() => sweep({force})) : running;
    return running = (async () => {
      const no = off(), due = all().filter(k => !no.has(k.key) && usable(k) && (force || (next.get(k.key) ?? 0) <= now())), first = due.filter(k => !k.needs), rest = due.filter(k => k.needs);
      const news = await Promise.all(first.map(look)); news.push(...await Promise.all(rest.map(k => isDown(k.needs) && !no.has(k.needs) ? false : look(k)))); // without internet there is one message, not five
      if (news.some(Boolean)) changed();
    })().catch(error => console.error('Watchdog:', error.message)).finally(() => { running = null; });
  }
  const view = k => { const s = stateOf(k.key), on = !off().has(k.key), needs = k.needs && on && isDown(k.needs) && !off().has(k.needs) ? k.needs : null; return {key: k.key, name: nameOf(k), on, own: !!k.own, target: k.target || null, state: !on ? 'off' : needs ? 'waiting' : s?.state || 'unknown', detail: on ? s?.detail || '' : '', since: s?.since || null, checked: s?.checked || null}; };
  const known = key => all().find(k => k.key === key) || (() => { throw Object.assign(new Error('This is not watched any more'), {statusCode: 404}); })();
  return {
    sweep,
    start() { if (!stopped) return; stopped = false; const step = () => { if (stopped) return; sweep(); timer = setTimeout(step, 15000); timer.unref?.(); }; timer = setTimeout(step, 30000); timer.unref?.(); },
    stop() { stopped = true; clearTimeout(timer); },
    down: () => all().filter(usable).map(view).filter(k => k.state === 'down').map(({key, name, detail, since}) => ({key, name, detail, since})),
    status: () => ({checks: all().filter(usable).map(view), log: q('SELECT name,state,detail,at FROM watch_log ORDER BY id DESC LIMIT 30').all()}),
    // Switched off means: not looked at and nothing said. Switched on again it starts afresh.
    turn(key, on) { known(key); const no = off(); on ? no.delete(key) : no.add(key); setSetting('watch_off', JSON.stringify([...no])); failing.delete(key); next.delete(key); q('DELETE FROM watch_state WHERE key=?').run(key); changed(); },
    async add({name, target}) {
      const label = String(name || '').trim().slice(0, 60), read = readTarget(target); if (!label) throw Object.assign(new Error('Give it a name.'), {statusCode: 400}); const own = list('watch_own');
      if (own.length >= 40) throw Object.assign(new Error('40 of your own are the most.'), {statusCode: 400}); if (own.some(o => o.target === read.target)) throw Object.assign(new Error('This address is already watched.'), {statusCode: 409});
      const entry = {key: 'own-' + randomBytes(6).toString('hex'), name: label, target: read.target}; setSetting('watch_own', JSON.stringify([...own, entry])); await look(known(entry.key)); changed(); return {key: entry.key, works: !failing.has(entry.key)};
    },
    remove(key) { const k = known(key); if (!k.own) throw Object.assign(new Error('Nimbus needs this one. You can switch it off.'), {statusCode: 400}); setSetting('watch_own', JSON.stringify(list('watch_own').filter(o => o.key !== key))); setSetting('watch_off', JSON.stringify([...off()].filter(x => x !== key))); failing.delete(key); next.delete(key); q('DELETE FROM watch_state WHERE key=?').run(key); changed(); }
  };
}
