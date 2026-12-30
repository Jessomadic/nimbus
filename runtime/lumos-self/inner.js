// When Lumos looks inward, and what he can look back on. No timer: he has to be alone for a while, something has to have happened that he
// has not thought about yet, and a drive has to push him. The owner always comes first: a word from him, or a task, ends it at once.
const MIN = 60e3, HOUR = 60 * MIN;
import {PRIVATE, exchanges} from './talks.js';
export {PRIVATE};
const clock = ms => new Date(ms).toLocaleTimeString('en-US', {hour: 'numeric', minute: '2-digit'}), day = ms => new Date(ms).toLocaleDateString('en-US', {weekday: 'long', month: 'long', day: 'numeric'});
const SKY = {da: 'a clear day', sr: 'sunrise', ss: 'sunset', du: 'dusk', c: 'cloudy', r: 'raining', w: 'snowing', t: 'a thunderstorm', f: 'foggy'};
export const skyWords = s => !s ? null : SKY[s] ?? (/^n[0-7]$/.test(s) ? s === 'n4' ? 'a clear night with a full moon' : s === 'n0' ? 'a clear night without a moon' : 'a clear night with the moon' : SKY[s[0]] ? SKY[s[0]] + (s[1] === 'n' ? ' at night' : '') : null);

// What happened since then: [{text, when, key, weight}]. The weight says how much there is to think about.
export function gather({db, since, now = Date.now(), acts = [], sky = null, moves = [], self = [], looked = [], botId = 45, owner = 'Jesse', wishes = []}) {
  const out = [], s = Math.floor(since / 1000), all = (sql, ...a) => { try { return db.prepare(sql).all(...a); } catch { return []; } };
  for (const a of acts.filter(a => (a.until ?? a.at) > since).slice(-10)) out.push({at: a.at, text: `You did "${a.name.replaceAll('_', ' ')}"${a.times > 1 ? ` ${a.times} times` : ''} by yourself on your screen, because ${a.why}.${a.about ? ` What it shows: ${a.about}` : ''}${a.noticed ? ` ${owner} talked with you right after it.` : ''}`, key: `act:${a.name}:${a.at}`, weight: 0.3});
  const talks = all('SELECT * FROM lumos_inbox WHERE received_at>? ORDER BY received_at', s).map(r => { try { const d = JSON.parse(r.payload).data; return d?.isFromMe ? null : {run: r.run_id, at: r.received_at * 1000, text: String(d?.text ?? '').replace(/\s+/g, ' ').trim()}; } catch { return null; } }).filter(t => t && t.text.length >= 12 && !PRIVATE.test(t.text));
  // What he answered himself: it is the same Lumos.
  const answered = run => { const a = run ? all("SELECT body FROM messages WHERE run_id=? AND author=? AND kind='text' ORDER BY id DESC LIMIT 1", run, String(botId))[0]?.body : null, x = String(a ?? '').replace(/\s+/g, ' ').trim(); return x && !PRIVATE.test(x) ? ` You answered: "${x.slice(0, 300)}${x.length > 300 ? '...' : ''}"` : ''; };
  for (const t of talks.slice(-8)) out.push({at: t.at, text: `${owner} wrote to you: "${t.text.slice(0, 200)}${t.text.length > 200 ? '...' : ''}"${answered(t.run)}`, key: `talk:${t.at}`, weight: 1});
  // What was said aloud. It may have been anybody, also a television, so it does not say who it was.
  for (const x of exchanges({db, since, botId}).filter(x => x.way === 'aloud' && x.asked.length >= 12).slice(-8)) out.push({at: x.at, text: `Somebody near you said to you: "${x.asked.slice(0, 200)}" You answered aloud: "${x.said.slice(0, 300)}"`, key: x.key, weight: 0.5});
  const work = all("SELECT status, count(*) n FROM runs WHERE bot_id=? AND source='lumos' AND ended_at>? AND status IN ('done','error') GROUP BY status", botId, s), done = work.find(w => w.status === 'done')?.n ?? 0, failed = work.find(w => w.status === 'error')?.n ?? 0;
  if (done) out.push({at: now - 2, text: `You finished ${done} ${done === 1 ? 'task' : 'tasks'} for ${owner}.`, key: `work:${s}`, weight: 0.4}); if (failed) out.push({at: now - 2, text: `${failed} of your tasks did not work out.`, key: `failed:${s}`, weight: 0.8});
  for (const r of all("SELECT id, title, created_at FROM tool_development_requests WHERE created_at>? ORDER BY id LIMIT 5", s)) if (!PRIVATE.test(r.title ?? '')) out.push({at: r.created_at * 1000, text: `Something could not be done, because Nimbus has no tool for it: "${String(r.title).slice(0, 120)}". You do not know whether it exists by now.`, key: `missing:${r.id}`, weight: 0.8});
  for (const m of moves.filter(m => m.at > since).slice(0, 5)) out.push({at: m.at, text: `You got a new movement for your screen: "${m.name.replaceAll('_', ' ')}"${m.about ? ` (${m.about.slice(0, 240)})` : ''}.`, key: `new:${m.name}`, weight: 1.2});
  // His own thoughts are marked: they may bring him back to it, but never in a circle (look).
  for (const w of wishes) for (const h of w.history.filter(h => h.at > since && h.note)) out.push({at: h.at, text: `${h.thought ? 'You thought about' : 'About'} your wish "${w.title}": ${h.note}`, key: `wish:${w.id}:${h.at}`, weight: 0.8, ...(h.thought ? {thought: true} : {})});
  out.push(...looked); // what he looked up on the internet (lookup.js)
  out.sort((a, b) => a.at - b.at); const facts = out.map(f => ({...f, when: clock(f.at)}));
  const weather = skyWords(sky); facts.push({at: now, when: clock(now), text: `It is ${day(now)}.${weather ? ` Outside it is ${weather}; you know that from the weather report, you can not see it.` : ''}`, key: `day:${day(now)}`, weight: 0});
  // What he knows about himself (self.js): so he does not wish for what he has, and can find what he would like to do better.
  for (const f of self) facts.push({...f, at: now, when: ''});
  return facts;
}

// Is it time to look inward? Returns the reason in his words, or null. level: his drives; quiet: milliseconds since somebody spoke with him.
export function moved({facts, level, quiet, busy = false, hour = 12}) {
  if (busy || quiet < 60 * MIN) return null; const weight = facts.reduce((a, f) => a + (f.weight ?? 0), 0); if (weight < 1) return null;
  const evening = hour >= 21 || hour < 2, push = Math.max(level.curiosity, level.company, level.frustration * 1.2, level.pride * 0.9), alone = Math.min(1, quiet / (3 * HOUR));
  if (weight * (0.4 + push) * (0.5 + alone) * (evening ? 1.5 : 1) < 2.2) return null;
  const top = ['frustration', 'company', 'curiosity', 'pride'].reduce((a, b) => level[b] > level[a] ? b : a);
  return evening ? 'the day is ending and there is something to think about' : {frustration: 'something bothers me', company: 'I have been alone for a while', curiosity: 'something makes me curious', pride: 'something went well'}[top];
}

// A thought of his own may count as news (the owner, 2026-12-29), but it must not go round in circles: every round of thinking was the reason for the
// next one, five within twelve minutes, until he had talked himself out of the wish he was working on. So a thought has to settle for an hour, and
// after two rounds that came only out of his own thoughts something has to happen first.
export const AGAIN = 'a thought of my own does not let me go', SETTLE = HOUR, ROUNDS = 2;
export function why({facts, last = null, inRow = 0, now, ...rest}) {
  const real = moved({facts: facts.filter(f => !f.thought), ...rest}); if (real) return real;
  if (!facts.some(f => f.thought) || inRow >= ROUNDS || now - (last ?? 0) < SETTLE) return null; return moved({facts, ...rest}) && AGAIN;
}

// Looks once a minute. reflect: createReflection(...); every(): {db, acts, sky, moves, level, quiet, feels, busy}.
export function createInner({store, reflect, every, now = () => Date.now(), log = console, enabled = () => true, first = 24 * HOUR}) {
  let running = null, timer = null, failed = 0;
  async function look() {
    let e; try { if (!enabled()) { running?.stop.abort(new Error('switched off')); return null; } e = every(); } catch (error) { log.error?.('Lumos inner life:', error.message); return null; }
    if (running) { if (e.quiet < 2 * MIN || e.busy) running.stop.abort(new Error('the owner comes first')); return running.done; }
    if (now() < failed) return null;
    const since = store.lastThought() || now() - first, facts = gather({db: e.db, since, now: now(), acts: e.acts, sky: e.sky, moves: e.moves, self: e.self, looked: e.looked?.(since) ?? [], wishes: store.wishes({over: true, source: 'own'}), owner: e.owner, botId: e.botId});
    const done = store.sessions(50).filter(s => s.state === 'done'), other = done.findIndex(s => s.reason !== AGAIN), inRow = other < 0 ? done.length : other;
    const reason = why({facts, last: done[0]?.ended, inRow, now: now(), level: e.level, quiet: e.quiet, busy: e.busy, hour: new Date(now()).getHours()}); if (!reason) return null;
    const stop = new AbortController(); running = {stop, done: null};
    running.done = reflect({facts, reason, feels: e.feels, signal: stop.signal}).catch(error => { failed = now() + HOUR; log.error?.('Lumos could not think:', error.message); return {state: 'failed'}; }).finally(() => { running = null; });
    return running.done;
  }
  return {look, thinking: () => !!running, failedUntil: () => failed, stop() { clearInterval(timer); running?.stop.abort(new Error('Nimbus stops')); }, start(ms = MIN) { timer = setInterval(() => { look().catch(() => {}); }, ms); timer.unref?.(); return this; }};
}
