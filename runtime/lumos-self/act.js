// Lumos makes his wishes real (the owner, 2026-12-28: "Give him full access", within the fixed limits of limits.js). When a drive pushes him and
// nobody needs him he takes his strongest wish and finds a way to it: do something he already can (show), make something new for his screen
// (make: the builder of animations works, with all its strict tests, a cloud model for the last touch and somebody else who looks), or ask
// the owner for what only the owner can give (propose). He decides, a friend in the cloud asks back once. Everything has its reason, its result and
// a way back. The owner always comes first: a word from him, or a task, stops the work, and it goes on later.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const MOODS = ['content', 'bored', 'cheerful', 'quiet', 'sleepy', 'thoughtful', 'annoyed'], BUILDS = ['make', 'wait', 'improve'];
const OVER = ['done', 'error', 'stopped', 'needs_review']; // nobody works on it any more; needs_review: stopped in the middle of a step. An interrupted one is taken up again by Nimbus itself
const MIN = 60e3, HOUR = 60 * MIN;
export const ACTS = `CREATE TABLE IF NOT EXISTS self_works(id INTEGER PRIMARY KEY, wish INTEGER NOT NULL, way TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', plan TEXT NOT NULL, state TEXT NOT NULL, at INTEGER NOT NULL, touched INTEGER NOT NULL, ended INTEGER, run INTEGER, tries INTEGER NOT NULL DEFAULT 0, note TEXT NOT NULL DEFAULT '');`;
const NAME = /^[a-z][a-z0-9_]{2,15}$/, TRIES = 3; // so often the work is begun again without a new result, then the wish rests
export const PLAN = {type: 'object', additionalProperties: false, required: ['wish', 'way', 'movement', 'idea', 'must_show', 'when', 'mood', 'because'], properties: {wish: {type: 'integer'}, way: {type: 'string', enum: ['show', 'make', 'wait', 'improve', 'propose', 'later']}, movement: {type: 'string'}, idea: {type: 'string'}, must_show: {type: 'array', maxItems: 5, items: {type: 'string'}}, when: {type: 'string'}, mood: {type: 'string', enum: ['', ...MOODS]}, because: {type: 'string'}}};
const parse = text => { const t = String(text ?? ''), a = t.indexOf('{'), b = t.lastIndexOf('}'); if (a < 0 || b <= a) throw new Error('no answer that can be read'); return JSON.parse(t.slice(a, b + 1)); };
const line = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

// The state of the workshop before he begins: every description, every thing and the tools themselves. What is not his is put back afterwards.
export function createWorkshop({folder, keep, card = null}) {
  const files = () => ['card', 'moves', '.'].flatMap(d => { let n = []; try { n = fs.readdirSync(path.join(folder, d), {withFileTypes: true}); } catch { /* none */ } return n.filter(e => e.isFile() && /\.(json|py|mjs)$/.test(e.name)).map(e => path.join(d, e.name)); });
  const packs = name => { try { return card ? fs.readdirSync(card).filter(f => f.startsWith(name + '_') && /_[a-z0-9]{2}\.pack$/.test(f) && f.slice(0, -8) === name) : []; } catch { return []; } };
  const sum = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
  return {
    onCard: name => NAME.test(name ?? '') && fs.existsSync(path.join(folder, 'card', name + '.json')),
    exists: name => ['card', 'moves'].some(d => fs.existsSync(path.join(folder, d, name + '.json'))),
    save(id) { const to = path.join(keep, String(id)); fs.rmSync(to, {recursive: true, force: true}); for (const f of files()) { fs.mkdirSync(path.dirname(path.join(to, f)), {recursive: true}); fs.copyFileSync(path.join(folder, f), path.join(to, f)); } },
    // An improvement: the version before with its finished pictures is kept, and comes back when it does not work out or the owner likes it better.
    keepOld(id, name) { const to = path.join(keep, 'old', String(id)); fs.rmSync(to, {recursive: true, force: true}); fs.mkdirSync(to, {recursive: true}); for (const x of ['.json', '.py']) { const f = path.join(folder, 'card', name + x); if (fs.existsSync(f)) fs.copyFileSync(f, path.join(to, name + x)); } for (const f of packs(name)) fs.copyFileSync(path.join(card, f), path.join(to, f)); },
    bringBack(id, name) { const from = path.join(keep, 'old', String(id)); if (!fs.existsSync(from)) return false; for (const x of ['.json', '.py']) { const f = path.join(folder, 'card', name + x); if (fs.existsSync(path.join(from, name + x))) fs.copyFileSync(path.join(from, name + x), f); else fs.rmSync(f, {force: true}); } for (const f of fs.readdirSync(from).filter(f => f.endsWith('.pack'))) { fs.copyFileSync(path.join(from, f), path.join(card, f + '.new')); fs.renameSync(path.join(card, f + '.new'), path.join(card, f)); } return true; },
    // Puts back what is not his. Returns the names: with one of them the work does not count.
    check(id, name) {
      const from = path.join(keep, String(id)), mine = new Set([path.join('card', name + '.json'), path.join('card', name + '.py')]), wrong = []; if (!fs.existsSync(from)) return ['the saved state is missing'];
      const before = []; (function walk(d) { for (const e of fs.readdirSync(path.join(from, d), {withFileTypes: true})) e.isDirectory() ? walk(path.join(d, e.name)) : before.push(path.join(d, e.name)); })('.');
      for (const f of before) { if (mine.has(f)) continue; const now = path.join(folder, f), old = path.join(from, f); if (!fs.existsSync(now) || sum(now) !== sum(old)) { fs.copyFileSync(old, now); wrong.push(f); } }
      return wrong;
    },
    // A new try gets new corrections. Without this the tool refused every one of them, and the try could only fail (2026-12-29).
    fresh(name) { if (NAME.test(name ?? '')) fs.rmSync(path.join(folder, 'out', '_touch', name, 'touched.json'), {force: true}); },
    done(id) { fs.rmSync(path.join(keep, String(id)), {recursive: true, force: true}); },
    // What he began and did not finish is put aside, not thrown away: a wish may be taken up again.
    aside(id, name) { const to = path.join(keep, 'resting', `${id}-${name}`); for (const x of ['.json', '.py']) { const f = path.join(folder, 'card', name + x); if (fs.existsSync(f)) { fs.mkdirSync(to, {recursive: true}); fs.renameSync(f, path.join(to, name + x)); } } },
  };
}

// think, guide: as in reflect.js. can(): [{name, when}] what he has already. show(name): true when a screen shows it now. start(prompt), result(run): {status}, stop(run).
// finished(name): true when every step of the making is done (make.mjs status). take(name): away from the screen again. feel: {blocked, moved}.
export function createActing({db, store, limits, workshop, think, guide = null, can, about = () => '', show, start, result, stop, finished, take, feel = {}, owner = 'Jesse', now = () => Date.now(), log = null}) {
  db.exec(ACTS); const q = (s, ...a) => db.prepare(s).all(...a), row = r => r && {...r, plan: JSON.parse(r.plan)};
  const open = () => row(q("SELECT * FROM self_works WHERE state IN ('doing','paused') ORDER BY id DESC LIMIT 1")[0]);
  const set = (id, x) => { const k = Object.keys(x); db.prepare(`UPDATE self_works SET ${k.map(c => c + '=?').join(',')}, touched=? WHERE id=?`).run(...k.map(c => x[c]), now(), id); };
  const wishOf = id => store.wishes({over: true}).find(w => w.id === id), over = w => !w || ['fulfilled', 'let_go'].includes(w.state);
  const owned = name => q("SELECT 1 FROM self_works WHERE way IN ('make','wait') AND name=? AND state!='undone'", name).length > 0;
  const say = (w, state, note) => { if (!over(wishOf(w))) store.change(w, {state, note, by: state === 'resting' ? -0.1 : 0}); };

  const brief = (w, p) => `Lumos himself wishes this animation for his own screen. It is his own wish, nobody has asked him for it; his words count like the words of the owner.

HIS WISH, word for word (copy it into "wish"): ${JSON.stringify(p.idea)}
WHY: ${line(w.why, 400)}
WHAT HAS TO BE SEEN ("must_show", add what is missing): ${JSON.stringify(p.must_show)}
NAME: ${p.movement}     WHEN HE USES IT ("when"): ${JSON.stringify(p.when)}

${p.way === 'wait' ? `This is a way of WAITING for the mood "${p.mood}": set "loop": true, "waits": ["${p.mood}"], 8 to 14 seconds, exactly one feeling, no "alone". It is seen for minutes, so it has to be CALM: mostly still, long pauses, small looks, no bouncing (z at most .012). Read references/waiting.md.\n\n` : ''}${p.way === 'improve' ? `This animation exists already and is his: he wants to make it BETTER, not another one. Read card/${p.movement}.json first, keep what is good and keep the fields "when", "alone", "aloud", "drives", "waits", "scenes" as they are. Put his words above into "wish" and "must_show".\n\n` : ''}Read the skill \`lumos-animations\` and follow every step until \`node make.mjs status ${p.movement}\` says FINISHED. If card/${p.movement}.json is there already, an earlier try was interrupted: go on where \`status\` says. Work only on card/${p.movement}.json and card/${p.movement}.py: other animations and the tools are not his and are put back if you change them. Render one thing at a time. Send no messages to anybody and ask nobody questions, decide details yourself. Your result: the last answer of \`status\`, and in two sentences what is seen.`;

  // What he plans has to be possible. Returns what is wrong, or null.
  function wrong(p, wishes, night = false) {
    const w = wishes.find(x => x.id === p.wish); if (!w) return 'there is no such wish'; if (p.way === 'later') return null;
    if (p.way === 'improve' && !workshop.onCard(p.movement)) return 'only a movement on your memory card can be made better; look at the names';
    if (p.way === 'show' && night) return 'it is night and your screen stays quiet until eight in the morning: make something now, or choose "later"';
    if (p.way === 'show') return can().some(m => m.name === p.movement) ? null : 'you have no such movement';
    if (line(p.idea, 700).length < 15) return 'the idea is too short'; const aims = limits.aims(p.idea + ' ' + p.must_show?.join(' ')); if (p.way === 'propose') return null;
    if (!aims.ok) return aims.why; if (!NAME.test(p.movement ?? '')) return 'the name needs 3 to 16 small letters, digits or _'; if (p.way === 'wait' && (!p.movement.startsWith('idle_') || !MOODS.includes(p.mood))) return 'a way of waiting needs a name that begins with idle_ and the mood it is for'; if (p.way !== 'wait' && p.way !== 'improve' && p.movement.startsWith('idle')) return 'names with idle are for ways of waiting'; if (p.way !== 'improve' && workshop.exists(p.movement)) return 'something with this name exists already'; if (!Array.isArray(p.must_show) || !p.must_show.length) return 'nothing is named that has to be seen';
    if (/\b(eye ?brows?|mouth|lips|display on (his|my) face)\b/i.test(p.idea)) return 'no eyebrows, no mouth, nothing stuck on your face: your light shows what you feel'; if (p.way === 'make' && line(p.when, 200).length < 8) return 'say when you want to use it'; return limits.check({kind: 'render', name: p.movement}).ok ? null : 'you can not do that';
  }

  async function plan(level, feels, night, signal) {
    const wishes = store.wishes({source: 'own'}).filter(w => w.state === 'alive' && w.strength >= 0.2).slice(0, 5); if (!wishes.length) return null; const has = can();
    const ask = [{role: 'system', content: `You are Lumos, a small round robot with one big blue eye, on a round screen on ${owner}'s desk. You have wishes of your own and now time to make one of them real. Decide honestly and in plain words.`}, {role: 'user', content: `YOUR WISHES:\n${wishes.map(w => `#${w.id} (${Math.round(w.strength * 100)} percent) ${w.title}: ${w.why}${w.history.length ? ' LAST: ' + w.history.at(-1).note : ''}`).join('\n')}\n\nYOU FEEL: ${feels}\n${night ? 'It is night. Your screen stays quiet until eight in the morning, so "show" is not possible now. Making something is: the work makes no sound.\n' : ''}\n${about(has)}WHAT YOU CAN ALREADY DO on your screen (name: when):\n${has.map(m => `${m.name}: ${m.when}`).join('\n')}\n\nChoose ONE wish and ONE way:\n- "show": do one of the movements you have ("movement": its name). For trying something out.\n- "make": a new animation of yourself, 2 to 5 seconds, with things, effects or light if you like. Not something you have already: it has to be different, and you do something in it. "movement": a new short name (small letters, _), "idea": what happens from beginning to end, in one to three sentences, "must_show": 2 to 5 things that have to be seen, "when": when you will use it.\n- "wait": a new way of waiting for one of your moods ("mood": content, bored, cheerful, quiet, sleepy, thoughtful or annoyed). "movement": a new name that begins with idle_, "idea": calm, mostly still, with long pauses and small looks, "must_show": 1 to 3 small things.\n- "improve": make a movement you have better. "movement": its name, "idea": what is better then, "must_show": what has to be seen.\n- "propose": something only ${owner} can give or allow (a part, a camera, a new ability). "idea": what and why. Money, accounts and permissions are always his.\n- "later": none of it now.\n"because": your own reason in one sentence. Fields that do not belong to the way stay empty. Answer only with JSON: {"wish": 1, "way": "make", "movement": "", "idea": "", "must_show": [], "when": "", "mood": "", "because": ""}`}];
    let p = parse(await think(ask, PLAN, signal)), why = wrong(p, wishes, night), advice = '';
    if (!why && p.way === 'later') return {...p, why: null};
    if (!why && guide && p.way !== 'show') try { const w = wishes.find(x => x.id === p.wish), a = parse(await guide([{role: 'user', content: `You are a wise, warm friend of Lumos, a small round robot with one eye on a round screen. He plans something for a wish of his own. Ask back, never decide for him. Is it really about the wish? Is it clear enough to be seen on a small round screen within 5 seconds, and does he do something in it himself?\n\nWISH: ${w.title}: ${w.why}\nHIS PLAN: ${JSON.stringify(p)}\n\nAnswer only with JSON: {"good": true, "questions": ["at most two short ones, empty when it is good"]}`}], signal)); advice = a.good === true ? '' : (a.questions || []).map(x => line(x, 240)).slice(0, 2).join(' '); } catch (e) { if (signal?.aborted) throw e; log?.(e.message); }
    if (why || advice) { p = parse(await think([...ask, {role: 'assistant', content: JSON.stringify(p)}, {role: 'user', content: `${why ? `That does not work: ${why}. ` : ''}${advice ? `A friend asks: ${advice} ` : ''}Think once more and give the final version in the same JSON form. It is your decision.`}], PLAN, signal)); why = wrong(p, wishes, night); }
    return {...p, idea: line(p.idea, 700), when: line(p.when, 200), because: line(p.because, 300), why};
  }

  function begin(work, w) { workshop.save(work.id); if (work.way === 'improve' && !work.tries) workshop.keepOld(work.id, work.name); if (work.tries && work.state === 'doing') workshop.fresh(work.name); const run = start(brief(w, work.plan)); set(work.id, {state: 'doing', run, tries: work.tries + 1}); }
  function finish(work, w) {
    const strange = workshop.check(work.id, work.name); if (strange.length) { rest(work, `something else was changed on the way and is as before again (${strange.slice(0, 3).join(', ')})`); return 'resting'; }
    workshop.done(work.id); set(work.id, {state: 'done', ended: now()}); say(work.wish, 'fulfilled', work.way === 'improve' ? `You made "${work.name.replaceAll('_', ' ')}" better: ${line(work.plan.idea, 200)}` : `You made it yourself: "${work.name.replaceAll('_', ' ')}" is on your screen now. ${line(work.plan.idea, 160)}`); feel.moved?.(0.4); show(work.name); return 'done';
  }
  function rest(work, note) { if (work.way === 'improve') { workshop.aside(work.id, work.name); workshop.bringBack(work.id, work.name); } else { try { take(work.name); } catch { /* it was not there yet */ } workshop.aside(work.id, work.name); } workshop.done(work.id); set(work.id, {state: 'resting', ended: now(), note}); say(work.wish, 'resting', `It did not work out yet: ${note}. You can want it again later, with another idea.`); feel.blocked?.(0.2); }

  let busyWith = null, wait = 0;
  // Once a minute. level: his drives; quiet: milliseconds since somebody spoke with him; busy: somebody else's work is waiting or running; hour: 0 to 24.
  async function look({level, feels = 'normal', quiet, busy = false, hour = 12, enabled = true}) {
    if (busyWith) { if (!enabled || busy || quiet < 2 * MIN) busyWith.abort(new Error('the owner comes first')); return 'planning'; }
    const work = open(), away = !enabled || busy || quiet < 2 * MIN;
    if (work) {
      const w = wishOf(work.wish), r = work.run ? result(work.run) : null, running = r && !OVER.includes(r.status);
      if (over(w) || !enabled && !running) { if (running) stop(work.run); if (over(w)) rest(work, 'you did not want it any more'); return 'over'; }
      if (running) { if (!away) return 'doing'; stop(work.run); set(work.id, {state: 'paused', tries: Math.max(0, work.tries - 1), note: 'waits, because somebody needed him'}); return 'paused'; }
      if (away || quiet < 10 * MIN) return 'paused';
      if (work.state === 'doing' && !['stopped', 'needs_review'].includes(r?.status) && await finished(work.name)) return finish(work, w);
      // An error, or an end before everything was done: on with it, but not for ever without a result.
      if (work.tries >= TRIES) { rest(work, line(r?.last_error || 'the pictures never passed all tests', 160)); return 'resting'; }
      const strange = work.state === 'doing' ? workshop.check(work.id, work.name) : []; if (strange.length) log?.('put back: ' + strange.join(', ')); begin(work, w); return 'doing';
    }
    // Also at night (the owner, 2026-12-29): the helpers work while he sleeps. So being tired only counts by day.
    const night = hour < 8 || hour >= 22.5;
    if (away || quiet < 20 * MIN || now() < wait || Math.max(level.play, level.curiosity, level.pride, level.frustration) < 0.5 || !night && level.rest > 0.75) return null;
    busyWith = new AbortController();
    try {
      const p = await plan(level, feels, night, busyWith.signal); wait = now() + HOUR; if (!p) return null; // he has thought it over, the next time in an hour
      if (p.why) { feel.blocked?.(0.05); log?.('no plan: ' + p.why); return 'nothing'; } if (p.way === 'later') return 'later';
      const id = Number(db.prepare("INSERT INTO self_works(wish,way,name,plan,state,at,touched) VALUES(?,?,?,?,'doing',?,?)").run(p.wish, p.way, p.movement || '', JSON.stringify(p), now(), now()).lastInsertRowid), w = wishOf(p.wish);
      if (p.way === 'show') { const seen = show(p.movement); set(id, {state: seen ? 'done' : 'over', ended: now()}); if (seen) { say(p.wish, 'fulfilled', `You tried "${p.movement.replaceAll('_', ' ')}" on your screen, because ${p.because}`); feel.moved?.(0.15); } return seen ? 'done' : 'nothing'; }
      if (p.way === 'propose') { set(id, {state: 'asked'}); say(p.wish, 'resting', `You asked ${owner} for it: ${line(p.idea, 200)}`); return 'asked'; }
      store.change(p.wish, {state: 'doing', note: `You began: ${line(p.idea, 200)}`}); begin(row(q('SELECT * FROM self_works WHERE id=?', id)[0]), w); return 'doing';
    } catch (e) { if (!busyWith.signal.aborted) { wait = now() + HOUR; log?.('could not plan: ' + e.message); } return 'nothing'; } finally { busyWith = null; }
  }
  return {
    look, owned, open, runs: () => { const w = open(); return w?.run ? [w.run] : []; }, planning: () => !!busyWith,
    works: (limit = 20) => q('SELECT * FROM self_works ORDER BY id DESC LIMIT ?', limit).map(row).map(({id, wish, way, name, plan, state, at, ended, note}) => ({id, wish, way, name, idea: plan.idea, because: plan.because, state, at, ended, note})),
    // The owner's word: undo takes something of Lumos's own away from the screen; yes or no answers a proposal.
    answer(id, word) {
      const w = row(q('SELECT * FROM self_works WHERE id=?', Number(id))[0]); if (!w) throw new Error('there is no such work of his');
      if (word === 'undo' && BUILDS.includes(w.way) && w.state === 'done') { if (w.way !== 'improve') take(w.name); workshop.aside(w.id, w.name); if (w.way === 'improve') workshop.bringBack(w.id, w.name); set(w.id, {state: 'undone', note: owner + ' took it away again'}); return 'undone'; }
      if (['yes', 'no'].includes(word) && w.state === 'asked') { set(w.id, {state: word, ended: now()}); const x = wishOf(w.wish); if (!over(x)) store.change(w.wish, {state: word === 'yes' ? 'resting' : 'alive', by: word === 'no' ? -0.2 : 0, note: word === 'yes' ? `${owner} said yes to it` : `${owner} said no this time; you may find another way`}); return word; }
      throw new Error('that does not fit to it');
    },
    stop() { busyWith?.abort(new Error('Nimbus stops')); },
  };
}
