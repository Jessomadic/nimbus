// Lumos's character on the screen and by voice (never in iMessage). The owner decided it on 2026-12-27: curious
// and playful, serious at once when it counts; a mood that changes slowly from what happens; now and then he does a
// small silent thing by himself. The mood only colors how he speaks and moves, never whether he does his work well.
// Only numbers are kept: nothing that was said is stored here or written to a log.
import fs from 'node:fs';
import path from 'node:path';

const HOUR = 3600e3, MIN = 60e3;
const REST = 0.2; // how cheerful he is when nothing happens
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export const CHARACTER = 'You are warm, curious and a little cheeky, and you love small discoveries. In light talk you may be playful, make a small joke or show a feeling. '
  + 'As soon as it is about work, money, health, a problem or bad news you are serious, precise and calm: no joke and no movement. You never make fun of OWNER, never complain, and never talk about your mood unless you are asked.';

const UNKIND = /\b(stupid|idiot|dumb|useless|shut up|hate you|you('re| are) (annoying|wrong|terrible)|not what i (asked|said|wanted|meant)|not (good|great|nice|helpful))\b/i;
const KIND = /\b(thanks|thank you|good (job|boy|robot|lumos|work)|well done|nice (job|work|one)|great (job|work)|love (you|it|that)|you('re| are) (so )?(great|awesome|cute|funny|sweet|amazing|the best|right)|awesome|perfect|amazing|brilliant)\b/i;

// The words a movement can have in "alone": in which of these moments he may do it by himself.
export const MOMENTS = ['any', 'bored', 'cheerful', 'thoughtful', 'morning', 'day', 'evening', 'spring', 'summer', 'autumn', 'winter', 'snow', 'rain', 'storm', 'fog', 'cloudy', 'sunny', 'asleep'];

export function createCharacter({file = null, now = () => Date.now(), random = Math.random, weather = () => null} = {}) {
  // cheer: -1 to 1 at the time at; talked: the last time somebody spoke with him; next: when he may do something by himself.
  let s = {cheer: REST, at: now(), talked: now(), next: 0, last: []};
  try {
    const read = JSON.parse(fs.readFileSync(file, 'utf8'));
    const num = (v, lo, hi, other) => typeof v === 'number' && Number.isFinite(v) ? clamp(v, lo, hi) : other;
    s = {cheer: num(read.cheer, -1, 1, REST), at: num(read.at, 0, now(), now()), talked: num(read.talked, 0, now(), now()), next: 0,
      last: Array.isArray(read.last) ? read.last.filter(n => typeof n === 'string').slice(-4) : []};
  } catch { /* the first start, or a broken file: a normal day */ }
  let work = {from: 0, sum: 0}; // what his work has changed in this hour

  const save = () => {
    if (!file) return;
    try { fs.mkdirSync(path.dirname(file), {recursive: true}); fs.writeFileSync(file + '.new', JSON.stringify({cheer: +cheer().toFixed(3), at: now(), talked: s.talked, last: s.last})); fs.renameSync(file + '.new', file); } catch { /* the mood is not worth an error */ }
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

  function word() {
    const c = cheer();
    if (energy() < 0.35) return 'sleepy';
    if (c < -0.35) return 'thoughtful';
    if (c > 0.5) return 'in high spirits';
    if (bored() > 0.6) return 'a little bored';
    return c < -0.1 ? 'quiet' : 'content and curious';
  }
  const HOW = {
    sleepy: 'you speak calmly and a little shorter', thoughtful: 'you are gentle and a bit quieter, without complaining', 'in high spirits': 'one can hear it in your words',
    'a little bored': 'you are glad that somebody talks to you', quiet: 'you are friendly and calm', 'content and curious': 'you are your normal self',
  };

  // How he waits on the screen in this mood: the movement that repeats.
  const WAITS = {sleepy: 'idle_sleepy', thoughtful: 'idle_thoughtful', 'in high spirits': 'idle_cheerful', 'a little bored': 'idle_bored', quiet: 'idle_quiet'};

  return {
    waits: () => WAITS[word()] || 'idle',
    // Somebody spoke with him: the text is only looked at, never kept.
    heard(text) {
      s.talked = now();
      const t = String(text ?? '').replace(/[’]/g, "'");
      change(UNKIND.test(t) ? -0.25 : KIND.test(t) ? 0.25 : 0.03);
    },
    // Work of Nimbus is finished (true) or failed (false): at most 0.3 up or down within an hour.
    worked(good) {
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
    note: owner => ' ' + CHARACTER.replaceAll('OWNER', owner || 'the owner') + ` Right now you are ${word()}: ${HOW[word()]}.`,
    quiet: () => now() - s.talked, // milliseconds since somebody spoke with him
    // What he does by himself now, or null. moves: [{name, alone: [moments]}] that the screen can show.
    // Between 8 in the morning and half past 10 in the evening, not within five minutes after a conversation, and then 15 to 40 minutes nothing.
    // asleep: the screen has fallen asleep, for what wakes him up.
    alone(moves, {asleep = false} = {}) {
      const {hour: h} = clock(), t = now();
      if (h < 8 || h >= 22.5 || t - s.talked < 5 * MIN) return null;
      if (!s.next) { s.next = t + (3 + random() * 12) * MIN; return null; } // not right after a start
      if (t < s.next) return null;
      const here = moments(); if (asleep) here.add('asleep');
      const fits = moves.map(m => ({name: m.name, points: (m.alone || []).filter(a => here.has(a)).length * (s.last.includes(m.name) ? 0.15 : 1)})).filter(m => m.points > 0);
      s.next = t + (15 + random() * 25) * MIN;
      if (!fits.length) return null;
      let at = random() * fits.reduce((a, m) => a + m.points, 0);
      const pick = fits.find(m => (at -= m.points) < 0) || fits.at(-1);
      s.last = [...s.last.filter(n => n !== pick.name), pick.name].slice(-3);
      save();
      return pick.name;
    },
  };
}
