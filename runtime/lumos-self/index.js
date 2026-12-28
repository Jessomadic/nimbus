// Lumos's inner life, put together for the server. He is on unless the owner lets him take a break ("off" in lumos_state).
import fs from 'node:fs';
import path from 'node:path';
import {createSelfStore} from './store.js';
import {createReflection} from './reflect.js';
import {createInner} from './inner.js';

const KEY = 'inner_life', KEEP_FOR_OWNER = 10; // percent of the ChatGPT limit that stays for the owner
const DUMMY = [{type: 'function', function: {name: 'nothing', description: 'Not needed. Never call it.', parameters: {type: 'object', properties: {}}}}]; // Codex wants at least one tool

// life(): {level, acts, quiet, sky, feels}. chat: nodeChat. friend(messages, signal): a cloud model, or null. usage(): getPlanUsage.
export function createLife({db, life, chat, friend = null, usage = async () => null, getConfig, dataDir, owner = 'Jesse', botId = 45, now = () => Date.now(), log = console}) {
  const store = createSelfStore({db, now}); db.exec('CREATE TABLE IF NOT EXISTS lumos_state(key TEXT PRIMARY KEY, value TEXT)');
  const enabled = () => db.prepare('SELECT value FROM lumos_state WHERE key=?').get(KEY)?.value !== 'off';
  // The thinking is local, always: no other source, also when the local models are off.
  const think = async (messages, schema, signal) => { const c = getConfig(); if (c.local?.enabled === false) throw new Error('the local models are off'); return (await chat(messages, {c, tools: [], signal, session: 'lumos-self', live: null})).message.content; };
  const guide = friend && (async (messages, signal) => {
    let u = null; try { u = await usage(); } catch { /* not known */ } const full = (u?.windows || []).some(w => Number(w.used) > 100 - KEEP_FOR_OWNER); if (!u?.ok || full) throw new Error(full ? 'the rest of the limit is for the owner' : 'the limit is not known');
    return friend(messages, signal, DUMMY);
  });
  // The movements on the card, with the time when they came: a new one is something to think about.
  const moves = () => { try { const dir = path.join(dataDir, 'voice', 'moves'), all = JSON.parse(fs.readFileSync(path.join(dir, 'moves.json'), 'utf8')), first = JSON.parse(db.prepare("SELECT value FROM lumos_state WHERE key='inner_moves'").get()?.value || 'null');
    const known = first || Object.fromEntries(Object.keys(all).map(n => [n, 0])); let changed = !first; for (const n of Object.keys(all)) if (!(n in known)) { known[n] = now(); changed = true; }
    if (changed) db.prepare("INSERT INTO lumos_state(key,value) VALUES('inner_moves',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify(known)); return Object.entries(known).filter(([, at]) => at).map(([name, at]) => ({name, at})); } catch { return []; } };
  const busy = () => !!db.prepare("SELECT 1 FROM runs WHERE status IN ('running','routing','waiting_local','waiting_cloud','queued') LIMIT 1").get();
  const spoken = () => (db.prepare('SELECT max(received_at) m FROM lumos_inbox').get()?.m ?? 0) * 1000;
  const every = () => { const l = life(); return {db, owner, botId, acts: l.acts, sky: l.sky, level: l.level, feels: l.feels, moves: moves(), busy: busy(), quiet: Math.min(l.quiet, now() - spoken())}; };
  const reflect = createReflection({store, think, guide, owner, now, log: m => log.info?.('Lumos thinks without his friend:', m)}), inner = createInner({store, reflect, every, now, log, enabled});
  return {
    store, look: inner.look, start: ms => { inner.start(ms); }, stop: inner.stop, enabled,
    set(on) { db.prepare("INSERT INTO lumos_state(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(KEY, on ? 'on' : 'off'); if (!on) inner.look().catch(() => {}); return enabled(); },
    // For the page and for the owner only: what he feels, wants and wrote. Never the overheard part.
    status() { const l = life(); return {enabled: enabled(), thinking: inner.thinking(), feels: l.feels, level: l.level, acts: l.acts.slice(-20).reverse(), diary: store.diary({limit: 40}), wishes: store.wishes({over: true, source: 'own'}), sessions: store.sessions(10).map(({id, at, ended, state, reason, guide, dropped}) => ({id, at, ended, state, reason, guide, dropped}))}; },
  };
}
