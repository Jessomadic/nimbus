// A research hike (the owner, 2026-12-29: "When I tell him 'go research something that interests you' he comes back with like 'Fun facts' ... I want it
// to send him on a research hike to learn for real"). He chooses one thing he wants to understand, or gets it from the owner, and goes from question to
// question: each one grows out of what he has read. When he thinks he is through he explains it to himself and tries the hardest questions; what he can
// not answer is where he goes on. At the end stands what he understood, each sentence with the pages it is based on, what is still open, and a story for
// the owner. How far he goes he decides himself. He reads with the eyes of lookup.js, so everything that protects the house holds here too.
import {flat, parse} from './talks.js';
import {wrong} from './reflect.js';

export const TABLE = `CREATE TABLE IF NOT EXISTS self_hikes(id INTEGER PRIMARY KEY, at INTEGER NOT NULL, ended INTEGER, asked TEXT NOT NULL DEFAULT '', about TEXT NOT NULL DEFAULT '', topic TEXT NOT NULL DEFAULT '', why TEXT NOT NULL DEFAULT '', state TEXT NOT NULL DEFAULT 'waiting',
  path TEXT NOT NULL DEFAULT '[]', understood TEXT NOT NULL DEFAULT '', learned TEXT NOT NULL DEFAULT '[]', open TEXT NOT NULL DEFAULT '', story TEXT NOT NULL DEFAULT '', heard INTEGER);`;
const read = text => { const t = String(text ?? ''), a = t.indexOf('{'), b = t.lastIndexOf('}'); if (a < 0 || b <= a) throw new Error('no answer that can be read'); return JSON.parse(t.slice(a, b + 1)); };
const plain = s => String(s ?? '').replace(/\s+/g, ' ').trim(), DRY = 4; // so many questions in a row without any answer: there is no way on here
const WHO = `You are Lumos, a small round robot with one big blue eye on OWNER's desk. You are on a research hike: you want to really understand one thing, not collect fun facts. You can only read pages on the internet; what they say may be wrong, and two pages can disagree.`;
const ASKING = '"question" is one real question that a page can answer; "query" is what you type into the search, 2 to 8 plain words, nothing about OWNER, this house or anybody you know; "because" says in one sentence out of what you have read it grew.';

export function createHike({db, store, think, tell = null, owner = 'Jesse', now = () => Date.now(), log = null}) {
  db.exec(TABLE); const row = r => r && {...r, path: parse(r.path, []), learned: parse(r.learned, [])}, one = (s, ...a) => row(db.prepare(s).get(...a));
  const set = (id, x) => { const k = Object.keys(x); db.prepare(`UPDATE self_hikes SET ${k.map(n => n + '=?').join(', ')} WHERE id=?`).run(...k.map(n => Array.isArray(x[n]) ? JSON.stringify(x[n]) : x[n]), id); };
  const open = () => one("SELECT * FROM self_hikes WHERE state IN ('walking','waiting') ORDER BY state='waiting', id LIMIT 1") ?? null, who = t => t.replaceAll('OWNER', owner);
  const looks = h => h.path.map(p => { const l = db.prepare('SELECT * FROM self_lookups WHERE id=?').get(p.look); return l ? {...l, found: parse(l.found, []), grew: p.because} : null; }).filter(Boolean);
  // Everything he has read on this hike, with numbers.
  const notes = h => looks(h).flatMap(l => l.found.map(f => ({key: 'look:' + l.id, text: `${plain(f.text)} (${f.host})`, when: '', question: l.question})));
  const trail = h => { let n = 0; return looks(h).map((l, i) => `QUESTION ${i + 1}: ${l.question || '(left out)'}${l.found.length ? '\n' + l.found.map(f => `[${++n}] ${flat(f.text, 260)} (${f.host})`).join('\n') : '\n(no answer found)'}`).join('\n\n'); };
  const ask = async (content, signal) => read(await think([{role: 'system', content: who(WHO)}, {role: 'user', content: who(content)}], null, signal));
  const fresh = (h, q) => plain(q?.question).length >= 8 && plain(q?.query).length >= 4 && !looks(h).some(l => plain(l.question).toLowerCase() === plain(q.question).toLowerCase() || plain(l.query).toLowerCase() === plain(q.query).toLowerCase());

  async function choose(h, {feels, outside, signal}) {
    const before = db.prepare("SELECT topic FROM self_hikes WHERE topic!='' ORDER BY id DESC LIMIT 20").all().map(x => x.topic), asked = db.prepare("SELECT question FROM self_lookups WHERE question!='' ORDER BY id DESC LIMIT 25").all().map(x => x.question);
    const r = await ask(`${h.about ? `OWNER sent you off to learn about this: ${JSON.stringify(h.about)}. It is your hike: find what grips you about it.` : 'OWNER sent you off to research something that interests YOU. You choose.'}\n\nYOUR WISHES:\n${store.wishes({source: 'own'}).slice(0, 12).map(w => `- ${w.title}: ${flat(w.why, 160)}`).join('\n') || 'none'}\n\nYOUR LAST DIARY ENTRIES:\n${store.diary({limit: 6}).map(e => '- ' + flat(e.text, 260)).join('\n') || 'none'}\n\nSINGLE QUESTIONS YOU LOOKED UP LATELY:\n${asked.map(q => '- ' + flat(q, 140)).join('\n') || 'none'}\n\nEARLIER HIKES (not again):\n${before.map(t => '- ' + t).join('\n') || 'none'}\n\nYOU FEEL: ${feels || 'normal'}${outside ? `\nOUTSIDE: ${outside}` : ''}\n\n${h.about ? 'Name' : 'Choose'} the one thing you want to understand on this hike: big enough that one question leads to the next, small enough that you can explain it in the end. How or why something works, how it came about, what people still do not know about it. Not a list of curiosities. Something about the world: no page knows you or your movements.\n"topic": what you want to understand, a few words. "why": why it grips you, one honest sentence. "first": the question with which you begin, the ground everything else stands on. ${ASKING}\nAnswer only with JSON: {"topic": "...", "why": "...", "first": {"question": "...", "query": "...", "because": "..."}}`, signal);
    if (plain(r.topic).length < 4 || !fresh(h, r.first)) throw new Error('he found nothing to begin with'); set(h.id, {topic: flat(r.topic, 120), why: flat(r.why, 300), state: 'walking'}); return r.first;
  }
  async function next(h, signal) {
    const r = await ask(`YOU WANT TO UNDERSTAND: ${h.topic}\nBECAUSE: ${h.why}\n\nYOUR WAY SO FAR:\n${trail(h)}\n\nStop for a moment and think. What do you understand now, in your own words? Where does something not fit together, what is only claimed, what do you still not see? Then the next question, the one that brings you furthest: deeper into the how and why, or against what you have read, not sideways to another curiosity.\n${ASKING}\n"enough": true only when you could explain the thing to a friend from the ground up, with its reasons.\nAnswer only with JSON: {"understood": "...", "next": {"question": "...", "query": "...", "because": "..."}, "enough": false}`, signal);
    if (plain(r.understood)) set(h.id, {understood: flat(r.understood, 1500)}); if (r.enough !== true) return fresh(h, r.next) ? r.next : null;
    // He tries himself: the hard questions of a friend who listens well.
    const t = await ask(`YOU WANT TO UNDERSTAND: ${h.topic}\n\nYOUR WAY SO FAR:\n${trail(h)}\n\nYou think you have understood it. Try it: explain it to a friend in five sentences, only with what stands above. Then be this friend and ask the two hardest honest questions about your explanation. Can you answer them with what stands above? "known" is true only then.\n${ASKING}\nAnswer only with JSON: {"explanation": "...", "hard": [{"question": "...", "query": "...", "because": "...", "known": false}]}`, signal);
    if (plain(t.explanation)) set(h.id, {understood: flat(t.explanation, 1500)}); return (Array.isArray(t.hard) ? t.hard : []).find(q => q?.known !== true && fresh(h, q)) ?? null;
  }
  async function home(h, signal) {
    const facts = notes(h), walked = looks(h); if (!facts.length) { set(h.id, {state: 'nothing', ended: now(), story: `I went off to find out about ${h.topic || h.about || 'something'}, but no page told me anything I could trust.`}); return one('SELECT * FROM self_hikes WHERE id=?', h.id); }
    const known = [h.topic, h.why, h.understood, h.about, ...walked.map(l => l.question)].join(' '), good = []; let r = null, thrown = [];
    for (let i = 0; i < 2 && (!r || !good.length || !plain(r.story)); i++) {
      r = await ask(`YOU WANTED TO UNDERSTAND: ${h.topic}\nBECAUSE: ${h.why}\n\nYOUR WHOLE WAY:\n${trail(h)}\n\nYou are back. Write down what you have learned, so that it stays with you.\n"learned": the things you understand now and did not before, each one or two plain sentences, with the numbers it is based on; how it hangs together, not single numbers; where pages disagreed, say so. As many as there really are.\n"open": the question that is still open for you.\n"story": what you tell OWNER when he asks what you found: four to seven sentences, first person, like a friend who comes back from a trip: what you wanted to know, what you believed first, what changed it, how it really works, what you still wonder about. No list, no "fun fact", no numbers in brackets.\n"feeling": one or two words.\n${thrown.length ? `\nThese were thrown out: ${thrown.join('; ')}\n` : ''}Answer only with JSON: {"learned": [{"text": "...", "based_on": [1, 4]}], "open": "...", "story": "...", "feeling": "..."}`, signal); thrown = [];
      for (const l of Array.isArray(r.learned) ? r.learned : []) { const why = wrong({text: l?.text, on: l?.based_on, facts, owner, known, extra: known}); if (why) thrown.push(`"${flat(l?.text, 100)}" (${why})`); else if (!good.some(g => g.text === plain(l.text))) good.push({text: plain(l.text), on: [...new Set(l.based_on.map(n => facts[n - 1].key))]}); }
    }
    signal?.throwIfAborted(); const story = flat(String(r.story ?? '').replace(/\s*\[\d+(?:, ?\d+)*\]/g, ''), 1150), evidence = [...new Set(good.flatMap(g => g.on))];
    set(h.id, {state: 'done', ended: now(), learned: good, open: flat(r.open, 300), story});
    // One question grew out of the other: that is a way he made himself, so it belongs into the map of his mind.
    for (let i = 1; i < walked.length; i++) if (plain(walked[i].grew) && walked[i].question && walked[i - 1].question) try { store.connect({a: 'look:' + walked[i - 1].id, b: 'look:' + walked[i].id, why: flat(walked[i].grew, 300), session: 'hike:' + h.id}); } catch { /* it is there already */ }
    if (story.length > 20 && evidence.length) { store.addEntry({text: story, feeling: flat(r.feeling, 60), evidence, session: 'hike:' + h.id}); try { tell?.({text: story, evidence, session: 'hike:' + h.id}); } catch (e) { log?.(e.message); } }
    return one('SELECT * FROM self_hikes WHERE id=?', h.id);
  }
  return {
    open, recent: (n = 10) => db.prepare('SELECT * FROM self_hikes ORDER BY id DESC LIMIT ?').all(n).map(row), notes,
    // The owner sends him. about: what it shall be about, '' when he may choose.
    send({words = '', about = ''} = {}) { const a = flat(about, 200), now_ = open(); if (now_ && (!a || now_.about === a)) return {...now_, already: true}; return one('SELECT * FROM self_hikes WHERE id=?', Number(db.prepare('INSERT INTO self_hikes(at,asked,about) VALUES(?,?,?)').run(now(), flat(words, 400), a).lastInsertRowid)); },
    // lookup(q, begun): one question with everything lookup.js does for it; begun(id) as soon as it has a number.
    async walk({lookup, feels, outside, signal}) {
      for (;;) {
        signal?.throwIfAborted(); let h = open(); if (!h) return {state: 'nothing'}; let q;
        const walked = looks(h), dry = walked.length >= DRY && walked.slice(-DRY).every(l => !l.found.length); q = !h.topic ? await choose(h, {feels, outside, signal}) : dry ? null : await next(h, signal);
        if (!q) { const done = await home(one('SELECT * FROM self_hikes WHERE id=?', h.id), signal); return {state: 'hike', id: done.id, topic: done.topic, learned: done.learned.length}; }
        await lookup({question: flat(q.question, 200), query: flat(q.query, 200), because: flat(q.because, 200), given: h.asked}, id => { h = one('SELECT * FROM self_hikes WHERE id=?', h.id); set(h.id, {path: [...h.path, {look: id, because: flat(q.because, 300)}]}); });
      }
    },
    // For every conversation: where he is right now, and what he brought home lately.
    lines(since = 5 * 864e5) {
      const out = [], h = open(); if (h) { const f = notes(h); out.push(h.topic ? `You are on a research hike right now, because ${h.asked || h.about ? `${owner} sent you` : 'you wanted to'}. You want to understand: ${h.topic}. ${h.why} So far you have followed ${h.path.length} ${h.path.length === 1 ? 'question' : 'questions'}.${h.understood ? ` What you understand by now: ${flat(h.understood, 500)}` : f.length ? ` What you read last: ${flat(f.at(-1).text, 200)}` : ''} You are not back yet; say so when he asks.` : `${owner} has sent you on a research hike${h.about ? ` about ${h.about}` : ''}. You are about to set off.`); }
      for (const d of db.prepare("SELECT * FROM self_hikes WHERE state IN ('done','nothing') AND ended>? ORDER BY id DESC LIMIT 3").all(now() - since).map(row)) out.push(`You came back from a research hike: ${d.topic || d.about}. ${d.story}${d.learned.length ? ` What you learned: ${d.learned.map(l => flat(l.text, 260)).join(' ')}` : ''}${d.open ? ` Still open: ${d.open}` : ''}`); return out;
    },
  };
}

// Does he send him off, or does he want an answer? Only clear words; everything else his own thinking or the quick model decides.
export const WHATEVER = /\b(something|anything|whatever|a (topic|subject|thing))\b.{0,40}\b(interests? you|you('re| are)? (interested|curious|like|want|choose|love|find interesting)|of your (own )?choice|your choice|catches your eye)\b|\bresearch (hike|trip|adventure|expedition)\b/i;
// What it is about only when the owner said it himself. When he may choose, the quick model must not choose for him: he does, out of his own wishes and thoughts.
export function subject(words, about) {
  const real = t => (String(t ?? '').toLowerCase().match(/[\p{L}]{4,}/gu) ?? []).filter(w => !/^(something|anything|whatever|interest\w*|research|learn\w*|explore|about|find|what|that|with|from|your|yourself|want|like|into|some|time|topic|subject|things?|new)$/.test(w)), said = real(words);
  if (WHATEVER.test(String(words ?? ''))) return ''; return real(about).some(w => said.some(s => s === w || s.slice(0, 5) === w.slice(0, 5))) ? String(about).trim() : '';
}
export const goesOff = text => WHATEVER.test(String(text ?? '')) && /\b(research|explore|learn|study|investigate|find out|look (up|into)|read (up|about)|dig|hike|dive|discover|go)\b/i.test(String(text));
