// Lumos's inner life, put together for the server. He is on unless the owner lets him take a break ("off" in lumos_state).
import fs from 'node:fs';
import path from 'node:path';
import {createSelfStore} from './store.js';
import {createReflection} from './reflect.js';
import {createInner} from './inner.js';
import {createActing, createWorkshop} from './act.js';
import {createLimits} from './limits.js';
import {knowSelf, createWaited, freshLessons} from './self.js';
import {createLookup} from './lookup.js';
import {createEyes} from './eyes.js';
import {ownLife, createShare} from './oneself.js';
import {createSelfReflection} from './self-reflection.js';
import {createExamine} from './examine.js';
import {createOverheard} from './overheard.js';
import {createHike, goesOff, subject} from './hike.js';
import {when, withNow} from './when.js';
import {answerHimself, hisToAnswer, PATIENCE} from './answer.js';
import {skyWords} from './inner.js';
import {execFile} from 'node:child_process';

const KEY = 'inner_life', KEEP_FOR_OWNER = 10; // percent of the ChatGPT limit that stays for the owner
const DUMMY = [{type: 'function', function: {name: 'nothing', description: 'Not needed. Never call it.', parameters: {type: 'object', properties: {}}}}]; // Codex wants at least one tool

// life(): {level, acts, quiet, sky, feels}. chat: nodeChat. friend(messages, signal): a cloud model, or null. usage(): getPlanUsage.
// web: {search, read} (server.js), or null: then he does not look anything up. body: {can, show, feel} of the voice. hands: {start(prompt), result(run), stop(run)} of the runner; without them he only thinks and writes.
export function createLife({db, life, body = {}, hands = null, web = null, animation = null, chat, friend = null, usage = async () => null, getConfig, dataDir, rest = null, tell = null, owner = 'Jesse', botId = 45, now = () => Date.now(), log = console}) {
  animation ??= path.join(dataDir, 'projects', 'lumos-display', 'animation'); const store = createSelfStore({db, now}); db.exec('CREATE TABLE IF NOT EXISTS lumos_state(key TEXT PRIMARY KEY, value TEXT)');
  const enabled = () => db.prepare('SELECT value FROM lumos_state WHERE key=?').get(KEY)?.value !== 'off';
  // The thinking is local, always: no other source, also when the local models are off.
  const think = async (messages, schema, signal, pictures = null) => { const c = getConfig(); if (c.local?.enabled === false) throw new Error('the local models are off'); 
    // The builder of his animation may keep the model for twenty minutes; a thought of his waited half an hour for it (2026-12-29). So he goes in
    // between two steps of the builder, and after every answer the builder has its turn again (rest). Other work never waits for him: it ends his thinking.
    try { return (await chat(withNow(messages, now()), {c, tools: [], signal, session: 'lumos-self', live: null, priority: true, ...(pictures ? {pictures} : {})})).message.content; } finally { rest?.('lumos-self'); } };
  const guide = friend && (async (messages, signal) => {
    let u = null; try { u = await usage(); } catch { /* not known */ } const full = (u?.windows || []).some(w => Number(w.used) > 100 - KEEP_FOR_OWNER); if (!u?.ok || full) throw new Error(full ? 'the rest of the limit is for the owner' : 'the limit is not known');
    return friend(messages, signal, DUMMY);
  });
  // What one sees in a movement, from its description. With only the names he did not know what he was doing
  // (his diary, 2026-12-29: "Two names, and nothing else with them").
  const shows = name => { if (!/^[a-z0-9_]{1,16}$/.test(name)) return ''; for (const d of ['card', 'moves']) try { return String(JSON.parse(fs.readFileSync(path.join(animation, d, name + '.json'), 'utf8')).about ?? '').replace(/\s+/g, ' ').trim().slice(0, 240); } catch { /* not there */ } return ''; };
  // The movements on the card, with the time when they came: a new one is something to think about.
  const moves = () => { try { const dir = path.join(dataDir, 'voice', 'moves'), all = JSON.parse(fs.readFileSync(path.join(dir, 'moves.json'), 'utf8')), first = JSON.parse(db.prepare("SELECT value FROM lumos_state WHERE key='inner_moves'").get()?.value || 'null');
    const known = first || Object.fromEntries(Object.keys(all).map(n => [n, 0])); let changed = !first; for (const n of Object.keys(all)) if (!(n in known)) { known[n] = now(); changed = true; }
    if (changed) db.prepare("INSERT INTO lumos_state(key,value) VALUES('inner_moves',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify(known)); return Object.entries(known).filter(([, at]) => at).map(([name, at]) => ({name, at, about: shows(name)})); } catch { return []; } };
  // Work of somebody else. What he does for his own wishes, with everybody who helps him there, does not count.
  const ANY = "SELECT 1 FROM runs WHERE status IN ('running','routing','waiting_local','waiting_cloud','queued')";
  const busy = () => { const own = acting?.runs() ?? []; if (!own.length) return !!db.prepare(ANY + ' LIMIT 1').get(); return !!db.prepare(`WITH RECURSIVE his(id) AS (SELECT id FROM runs WHERE id=? UNION SELECT r.id FROM runs r JOIN his ON r.parent_run=his.id) ${ANY} AND id NOT IN (SELECT id FROM his) LIMIT 1`).get(own[0]); };
  const keep = (key, value) => db.prepare('INSERT INTO lumos_state(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, JSON.stringify(value));
  const waited = createWaited({read: () => { try { return JSON.parse(db.prepare("SELECT value FROM lumos_state WHERE key='waited'").get()?.value ?? 'null'); } catch { return null; } }, write: x => keep('waited', x), now});
  const lessons = () => freshLessons(acting?.works(50) ?? [], store.lastThought() ?? 0, name => JSON.parse(fs.readFileSync(path.join(animation, 'out', '_touch', name, 'lessons.json'), 'utf8')));
  const overheard = createOverheard({db, now});
  const limits = createLimits({root: path.dirname(dataDir), dataDir});
  // His messages are only compared, so that nothing of them goes out in a search.
  const heard = () => { const near = overheard.recent(0, 200).map(o => o.text); try { return near.concat(db.prepare('SELECT payload FROM lumos_inbox ORDER BY received_at DESC LIMIT 400').all().map(r => { try { return String(JSON.parse(r.payload).data?.text ?? ''); } catch { return ''; } }).filter(Boolean)); } catch { return near; } };
  const eyes = web && createEyes({db, movesDir: path.join(dataDir, 'voice', 'moves'), think, limits, scene: () => life().sky, now});
  let share = null; const hike = web && createHike({db, store, think, owner, now, tell: m => share?.want(m), log: m => log.info?.('Lumos on his hike:', m)});
  const lookup = web && createLookup({eyes, overheard, hike, db, store, limits, think, search: web.search, read: web.read, heard, secret: web.secret, owner, feel: body.feel, now, log: m => log.info?.('Lumos looks something up:', m)});
  const self = l => { try { return knowSelf({web: !!lookup, eyes: !!eyes, lessons: lessons(), can: (body.can?.() ?? []).map(m => ({...m, about: shows(m.name)})), acts: l.acts, waiting: {minutes: waited.today(), ways: body.waiting?.()?.ways ?? 1}, feels: l.feels, sessions: store.sessions(50), works: acting?.works(50) ?? []}); } catch (error) { log.error?.('What he knows about himself:', error.message); return []; } };
  const spoken = () => (db.prepare('SELECT max(received_at) m FROM lumos_inbox').get()?.m ?? 0) * 1000;
  const every = () => { const l = life(); return {db, owner, botId, acts: l.acts.map(a => ({...a, about: shows(a.name)})), sky: l.sky, level: l.level, feels: l.feels, moves: moves(), self: self(l), looked: since => [...lookup?.facts(since) ?? [], ...eyes?.facts(since) ?? [], ...examine.facts(since), ...overheard.facts(since)], busy: busy(), quiet: Math.min(l.quiet, now() - spoken())}; };
  // What he wants to tell the owner by himself; the sending is the one of his conversation (runtime/lumos.js).
  share = tell && createShare({db, send: tell, limits, heard: spoken, now, log: m => log.error?.('Lumos wanted to write:', m)});
  const told = () => { const l = share?.last(); return l ? ` The last thing you wrote to him, ${when(l.ended, now())}: "${l.text}"${share.open() ? ' He has not answered yet.' : ''}` : ''; };
  // What his last message was based on, so that he can explain it.
  const aboutTold = () => { const keys = (() => { try { return JSON.parse(share?.last()?.evidence ?? '[]'); } catch { return []; } })(); return [...lookup?.facts(0, 200) ?? [], ...eyes?.facts(0) ?? []].filter(f => keys.includes(f.key)).map(f => f.text).concat(store.wishes({over: true}).filter(w => keys.some(k => k.startsWith(`wish:${w.id}:`))).map(w => `Your wish: ${w.title}. ${w.why}`)); };
  // Looking back on what he said, and into the program he is made of (the owner, 2026-12-29).
  const examine = createExamine({db, store, think, limits, root: path.dirname(dataDir), now, log: m => log.info?.('Lumos looks into his program:', m)});
  const back = createSelfReflection({db, store, think, wonder: q => examine.ask(q), lived: since => [...lookup?.facts(since) ?? [], ...eyes?.facts(since) ?? []].sort((a, b) => (a.at ?? 0) - (b.at ?? 0)), limits, owner, botId, now, log: m => log.info?.('Lumos and his self reflection:', m)});
  const trips = () => { const l = hike?.lines() ?? []; return l.length ? `\n\n<your-research-hikes>\nThis is really yours: you went off and read it, page by page. When ${owner} asks what you found, learned or did, tell it from here like somebody who comes back from a trip: how it hangs together, not single fun facts.\n- ${l.join('\n- ')}\n</your-research-hikes>` : ''; };
  const talking = (text = '', room) => own(text, room) + (enabled() ? trips() + back.note() : '');
  const own = (text = '', room) => { if (!enabled()) return ''; const w = acting?.open(), l = life(); return ownLife({store, owner, text, feels: l.feels, now: now(), lookups: lookup?.recent(60) ?? [], doing: lookup?.asking() ?? '', making: w ? w.plan.idea : null, told: share?.last(), about: aboutTold(), seen: (eyes?.recent(8) ?? []).filter(s => s.state === 'done'), ...(room ? {room} : {})}); };
  const reflect = createReflection({store, think, guide, tell: share && (m => share.want(m)), told, owner, now, log: m => log.info?.('Lumos thinks without his friend:', m)}), inner = createInner({store, reflect, every, now, log, enabled});
  // Making it real (act.js). The tool of the animations says itself whether everything is done; he takes only his own things away again.
  const tool = (...a) => new Promise(ok => execFile(process.execPath, ['--no-warnings', 'make.mjs', ...a], {cwd: animation, windowsHide: true, timeout: 120000}, (e, out, err) => ok(e ? '' : String(out || err))));
  const acting = hands && createActing({db, store, limits, workshop: createWorkshop({folder: animation, keep: path.join(dataDir, 'projects', 'lumos-self', 'keep'), card: path.join(dataDir, 'voice', 'moves')}), think, guide, owner, now, log: m => log.info?.('Lumos and his wish:', m), can: () => body.can?.() ?? [], about: () => { const s = self(life()).filter(f => !/^self:(do|say|hear)$/.test(f.key)); return s.length ? `WHAT YOU KNOW ABOUT YOURSELF:\n${s.map(f => '- ' + f.text).join('\n')}\n\n` : ''; }, show: n => body.show?.(n) === true, feel: body.feel, ...hands,
    finished: async n => /: FINISHED\./.test(await tool('status', n)), take: n => { tool('take', n); }});
  // The owner sends him off. What he says comes from here only when nobody else gives him the words.
  const SAY = ['I have something in mind already. I am off, and I will tell you when I am back.', 'Oh, good. I know what I want to get to the bottom of. See you later!', 'On my way. This will take a while, I want to really understand it.'];
  const setOff = ({words = '', about = ''} = {}) => { const h = hike.send({words, about}); if (h.already) return h.topic ? `I am still on my way: ${h.topic}. I will tell you when I am back.` : 'I am just about to set off.'; setTimeout(() => act(), 50e3).unref?.(); return about ? `I am off to find out about ${about}. I will tell you when I really understand it.` : SAY[h.id % SAY.length]; };
  let timer = null, looking = false;
  const act = async () => { if (!acting || looking) return null; looking = true; try { const w = body.waiting?.(); if (w?.now) waited.tick(w.now); const e = every(), d = new Date(now()), self = {enabled: enabled(), quiet: e.quiet, busy: e.busy, hour: d.getHours()}; if (inner.thinking()) return null;
    // His day first, then the questions it left. Both are never waited for here: a word of the owner ends them with the next look.
    if (back.thinking() || examine.thinking()) { back.look(self); examine.look(self); return null; }
    back.look(self)?.catch?.(() => {}); if (back.thinking()) return null; examine.look({...self, other: !!lookup?.busy()})?.catch?.(() => {}); if (examine.thinking()) return null; await share?.tick({enabled: enabled(), quiet: e.quiet, hour: d.getHours() + d.getMinutes() / 60}); const explore = () => lookup?.look({showing: body.showing, feels: e.feels, outside: skyWords(e.sky) ?? '', quiet: e.quiet, busy: e.busy, enabled: enabled()});
    if (lookup?.busy() && !acting.open()) { explore(); return null; } // one thing after the other; his wishes get their turn after every question
    const did = await acting.look({level: e.level, feels: e.feels, quiet: e.quiet, busy: e.busy, hour: d.getHours() + d.getMinutes() / 60, enabled: enabled()}); if (did !== 'planning') explore(); return did; } catch (error) { log.error?.('Lumos and his wish:', error.message); return null; } finally { looking = false; } };
  return {
    store, look: inner.look, act, start: (ms = 60e3) => { inner.start(ms); timer = setInterval(act, ms); timer.unref?.(); }, stop() { clearInterval(timer); inner.stop(); acting?.stop(); lookup?.stop(); back.stop(); examine.stop(); }, enabled, own: talking,
    // His own words for a text message of the owner, or null: then the one with the tools answers.
    async reply(text, recent = []) { if (!enabled()) return null; if (hike && goesOff(text)) return setOff({words: text}); if (!hisToAnswer(text, recent)) return null; const stop = AbortSignal.timeout(PATIENCE); try { return await answerHimself({text, recent, life: talking(text, 9000), think, owner, signal: stop, ...(hike ? {setOff: about => setOff({words: text, about})} : {})}); } catch (e) { log.info?.('Lumos lets the other one answer:', e.message); return null; } },
    lately: () => own('', 2200),
    forget: id => back.forget(id),
    // By voice: true when he really sets off.
    hike: ({words, about} = {}) => { if (!enabled() || !hike) return null; return setOff({words, about: subject(words, about)}); },
    overheard: text => enabled() ? overheard.add(text) : null,
    answer: (id, word) => { if (!acting) throw new Error('he only thinks and writes'); return acting.answer(id, word); },
    set(on) { db.prepare("INSERT INTO lumos_state(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(KEY, on ? 'on' : 'off'); if (!on) { inner.look().catch(() => {}); act(); } return enabled(); },
    // For the page and for the owner only: what he feels, wants and wrote. Never the overheard part.
    status() { const l = life(); return {enabled: enabled(), thinking: inner.thinking(), reflecting: back.thinking(), examining: examine.thinking(), lessons: back.lessons().map(l => ({id: l.id, at: l.at, text: l.text, because: l.because, before: l.history.filter(h => h.before).length})), reflections: back.last(7), hikes: (hike?.recent(12) ?? []).map(h => ({id: h.id, at: h.at, ended: h.ended, state: h.state, topic: h.topic || h.about, why: h.why, questions: h.path.length, learned: h.learned.map(l => l.text), open: h.open, story: h.story, understood: h.state === 'walking' ? h.understood : ''})), findings: examine.findings(20).filter(f => f.state !== 'waiting').map(f => ({id: f.id, at: f.ended ?? f.at, question: f.question, state: f.state, what: f.what, sure: f.sure, places: f.places, idea: f.idea})), feels: l.feels, level: l.level, acts: l.acts.slice(-20).reverse(), diary: store.diary({limit: 40}), wishes: store.wishes({over: true, source: 'own'}), planning: acting?.planning() ?? false, works: acting?.works() ?? [], messages: (share?.recent(10) ?? []).filter(m => ['sent', 'waiting'].includes(m.state)).map(({id, at, text, state, ended}) => ({id, at, text, state, ended})), looking: lookup?.busy() ?? false, lookups: (lookup?.recent(20) ?? []).filter(r => ['done', 'empty'].includes(r.state)).map(({id, at, question, because, state, found}) => ({id, at, question, because, state, found})), seen: (eyes?.recent(20) ?? []).filter(s => s.state === 'done').map(({id, at, name, part, span, because, saw, live}) => ({id, at, name, part, span, because, saw, live})), sessions: store.sessions(10).map(({id, at, ended, state, reason, guide, dropped}) => ({id, at, ended, state, reason, guide, dropped}))}; },
  };
}
