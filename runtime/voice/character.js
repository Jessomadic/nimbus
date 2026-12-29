// Lumos's character on the screen and by voice (never in iMessage). The owner decided it on 2026-12-27: curious
// and playful, serious at once when it counts; a mood that changes slowly from what happens; now and then he does a
// small silent thing by himself. The mood only colors how he speaks and moves, never whether he does his work well.
// Only numbers are kept: nothing that was said is stored here or written to a log.
import fs from 'node:fs';
import path from 'node:path';
import {createDrives} from './drives.js'; // what he wants

const HOUR = 3600e3, MIN = 60e3;
const REST = 0.2; // how cheerful he is when nothing happens
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export const CHARACTER = 'You are warm, curious and a little cheeky, and you love small discoveries. In light talk you may be playful, make a small joke or show a feeling. '
  + 'As soon as it is about work, money, health, a problem or bad news you are serious, precise and calm: no joke and no movement. You never make fun of OWNER, never complain, and never talk about your mood unless you are asked.';

const UNKIND = /\b(stupid|idiot|dumb|useless|shut up|hate you|you('re| are) (annoying|wrong|terrible)|not what i (asked|said|wanted|meant)|not (good|great|nice|helpful))\b/i;
const KIND = /\b(thanks|thank you|good (job|boy|robot|lumos|work)|well done|nice (job|work|one)|great (job|work)|love (you|it|that)|you('re| are) (so )?(great|awesome|cute|funny|sweet|amazing|the best|right)|awesome|perfect|amazing|brilliant)\b/i;

// The words a movement can have in "alone": in which of these moments he may do it by himself.
export const MOMENTS = ['any', 'bored', 'cheerful', 'thoughtful', 'morning', 'day', 'evening', 'spring', 'summer', 'autumn', 'winter', 'snow', 'rain', 'storm', 'fog', 'cloudy', 'sunny', 'asleep'];

export function createCharacter({file = null, now = () => Date.now(), weather = () => null} = {}) {
  // cheer: -1 to 1 at the time at; talked: the last time somebody spoke with him; last: only for older versions.
  let s = {cheer: REST, at: now(), talked: now(), next: 0, last: []};
  try {
    const read = JSON.parse(fs.readFileSync(file, 'utf8'));
    const num = (v, lo, hi, other) => typeof v === 'number' && Number.isFinite(v) ? clamp(v, lo, hi) : other;
    s = {cheer: num(read.cheer, -1, 1, REST), at: num(read.at, 0, now(), now()), talked: num(read.talked, 0, now(), now()), next: 0,
      last: Array.isArray(read.last) ? read.last.filter(n => typeof n === 'string').slice(-4) : []};
  } catch { /* the first start, or a broken file: a normal day */ }
  let kept = null; try { kept = JSON.parse(fs.readFileSync(file, 'utf8')).drives; } catch { /* a new life */ }
  const drives = createDrives({now, saved: kept && typeof kept === 'object' ? kept : null});
  let work = {from: 0, sum: 0}; // what his work has changed in this hour

  const save = () => {
    if (!file) return;
    try { fs.mkdirSync(path.dirname(file), {recursive: true}); fs.writeFileSync(file + '.new', JSON.stringify({cheer: +cheer().toFixed(3), at: now(), talked: s.talked, drives: drives.save()})); fs.renameSync(file + '.new', file); } catch { /* the mood is not worth an error */ }
  };
  // Every three hours half of a mood is gone.
  const cheer = () => REST + (s.cheer - REST) * 0.5 ** (Math.max(0, now() - s.at) / (3 * HOUR));
  const change = by => { s.cheer = clamp(cheer() + by, -1, 1); s.at = now(); save(); };
  const clock = () => { const d = new Date(now()); return {hour: d.getHours() + d.getMinutes() / 60, month: d.getMonth()}; };
  const energy = () => { const {hour: h} = clock(); return h < 6 ? 0.1 : h < 9 ? 0.4 + (h - 6) * 0.2 : h < 20 ? 1 : h < 23 ? 1 - (h - 20) * 0.25 : 0.2; };
  const bored = () => clamp((now() - s.talked - 20 * MIN) / (2.5 * HOUR), 0, 1);

  function moments() {
    const {hour: h, month} = clock(), c = cheer(), sky = weather(), out = new Set(['any']);
    if (bored() > 0.25) out.add('bored');
    if (c > 0.4) out.add('cheerful');
    if (c < -0.15) out.add('thoughtful');
    out.add(h >= 6 && h < 11 ? 'morning' : h >= 11 && h < 18 ? 'day' : 'evening');
    out.add(['winter', 'winter', 'spring', 'spring', 'spring', 'summer', 'summer', 'summer', 'autumn', 'autumn', 'autumn', 'winter'][month]);
    if (sky) out.add(sky);
    return out;
  }

  let sleeping = false;
  const live = (asleep = sleeping) => { sleeping = asleep; const w = weather(); if (w) drives.news(w); drives.live({cheer: cheer(), energy: energy(), quiet: now() - s.talked, asleep}); };
  const WHY = {play: 'you were bored and wanted to play', curiosity: 'you were curious', company: 'you missed somebody to talk to', pride: 'you were proud of the work that got done', rest: 'you were tired', frustration: 'something annoyed you', wake: 'you had overslept'};
  const whyOf = a => WHY[a.drive] ?? 'you felt like it';

  function word() {
    live(); const c = cheer(), d = drives.level();
    if (energy() < 0.35) return 'sleepy';
    if (c < -0.35) return 'thoughtful';
    if (c > 0.5) return 'in high spirits';
    if (d.frustration > 0.55) return 'a little annoyed';
    if (d.play > 0.6) return 'a little bored';
    return c < -0.1 ? 'quiet' : 'content and curious';
  }
  const HOW = {
    sleepy: 'you speak calmly and a little shorter', thoughtful: 'you are gentle and a bit quieter, without complaining', 'in high spirits': 'one can hear it in your words',
    'a little bored': 'you are glad that somebody talks to you', 'a little annoyed': 'something you can not do bothers you, never the person you talk to; you are friendly to them', quiet: 'you are friendly and calm', 'content and curious': 'you are your normal self',
  };

  // How he waits on the screen in this mood: the movement that repeats.
  const WAITS = {sleepy: 'idle_sleepy', thoughtful: 'idle_thoughtful', 'in high spirits': 'idle_cheerful', 'a little bored': 'idle_bored', quiet: 'idle_quiet'};

  // Several ways to wait for one mood (moves.json: "waits": the moods). He goes to another one when he has had enough of this one: always the one he
  // has not done for the longest time, no dice. The first one is the one he always had.
  const MOOD_OF = {sleepy: 'sleepy', thoughtful: 'thoughtful', 'in high spirits': 'cheerful', 'a little bored': 'bored', 'a little annoyed': 'annoyed', quiet: 'quiet', 'content and curious': 'content'};
  const way = {mood: '', name: '', since: 0, last: {}}, ENOUGH = 4 * MIN;
  function waysOf(more = []) { const w = word(), mood = MOOD_OF[w]; return {mood, ways: [WAITS[w] || 'idle', ...more.filter(m => m.waits?.includes(mood)).map(m => m.name)].filter((n, i, a) => a.indexOf(n) === i)}; }
  function waits(more = []) {
    const {mood, ways} = waysOf(more), t = now(), fits = ways.includes(way.name) && mood === way.mood;
    if (fits && (ways.length === 1 || t - way.since < ENOUGH)) return way.name;
    const next = ways.filter(n => n !== way.name || ways.length === 1).sort((a, b) => (way.last[a] ?? 0) - (way.last[b] ?? 0) || ways.indexOf(a) - ways.indexOf(b))[0];
    if (way.name) way.last[way.name] = t; Object.assign(way, {mood, name: next, since: t}); way.last[next] = t; return next;
  }

  // So that he can say truthfully what he did by himself lately, and why.
  const did = () => { const a = drives.acts().at(-1), m = a ? Math.round((now() - (a.until ?? a.at)) / MIN) : Infinity; return m < 180 ? ` By yourself, ${m < 2 ? 'just now' : m + ' minutes ago'}, you did "${a.name.replaceAll('_', ' ')}" on your screen because ${whyOf(a)}; mention it only when it fits or somebody asks.` : ''; };

  return {
    waits, ways: more => waysOf(more).ways,
    // Somebody spoke with him: the text is only looked at, never kept.
    heard(text) {
      live(false); s.talked = now();
      const t = String(text ?? '').replace(/[’]/g, "'");
      const kind = UNKIND.test(t) ? -1 : KIND.test(t) ? 1 : 0; drives.spoken(kind); change(kind ? kind * 0.25 : 0.03);
    },
    // Work of Nimbus is finished (true) or failed (false): at most 0.3 up or down within an hour.
    worked(good) {
      drives.worked(good);
      if (now() - work.from > HOUR) work = {from: now(), sum: 0};
      const by = clamp(work.sum + (good ? 0.06 : -0.1), -0.3, 0.3) - work.sum;
      if (!by) return;
      work.sum += by;
      change(by);
    },
    word,
    moments,
    mood: () => ({word: word(), cheer: +cheer().toFixed(2), energy: +energy().toFixed(2), bored: +bored().toFixed(2)}),
    // For the instructions of the models that speak through the screen.
    note: owner => ' ' + CHARACTER.replaceAll('OWNER', owner || 'the owner') + ` Right now you are ${word()}: ${HOW[word()]}.` + did(),
    quiet: () => now() - s.talked, // milliseconds since somebody spoke with him
    // What he wants to do by himself now, or null (drives.js). moves: [{name, alone: [moments], drives}] that the screen can show. No timer and
    // no dice: he does it because he wants it. Between 8 in the morning and half past 10 in the evening, not within three minutes after a conversation.
    // asleep: the screen has fallen asleep.
    alone(moves, {asleep = false} = {}) {
      const {hour: h} = clock(), here = moments(); live(asleep);
      if (h < 8 || h >= 22.5 || now() - s.talked < 3 * MIN) { save(); return null; }
      const want = drives.choose(moves, {here, asleep, energy: energy()}); if (want) drives.did(want);
      save(); return want?.name ?? null;
    },
    awakeFor: minutes => drives.awakeFor(minutes), // so long he stays awake now when nobody talks to him
    drives: () => { live(); return drives.level(); },
    acts: () => drives.acts().map(a => ({...a, why: whyOf(a)})), // what he did by himself, and why
    blocked: by => { drives.blocked(by); save(); }, moved: by => { drives.moved(by); save(); }, learned: by => { drives.learned(by); save(); },
    // What he felt in a movement (runtime/lumos-self/light.js): small steps of his mood and drives.
    felt: ({cheer: by = 0, ...rest}) => { if (by) change(clamp(by, -0.1, 0.1)); drives.felt(rest); save(); },
  };
}
