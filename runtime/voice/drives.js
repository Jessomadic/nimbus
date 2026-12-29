// What Lumos wants (the owner, 2026-12-28: "I want him to WANT to do it", never a timer or a dice roll). Six drives between 0 and 1
// grow and fall by themselves and with what happens. The strongest one that something can satisfy makes him act; doing it satisfies it,
// and he gets tired of what he does too often. The same life gives the same day: every act has a reason that he can name.
const HOUR = 3600e3, MIN = 60e3;
const clamp = (v, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v)), round = v => Math.round(v * 1000) / 1000;
export const DRIVES = ['play', 'curiosity', 'company', 'rest', 'pride', 'frustration'];
export const START = {play: 0.2, curiosity: 0.3, company: 0.1, rest: 0.1, pride: 0.3, frustration: 0};

// What a movement gives him, when its description does not say it ("drives" in moves.json): out of the moments in "alone".
const GIVES = {bored: {play: 0.22}, cheerful: {play: 0.1}, thoughtful: {curiosity: 0.12}, asleep: {wake: 1},
  ...Object.fromEntries(['snow', 'rain', 'storm', 'fog', 'cloudy', 'sunny'].map(w => [w, {curiosity: 0.3}])),
  ...Object.fromEntries(['spring', 'summer', 'autumn', 'winter', 'morning', 'day', 'evening', 'any'].map(w => [w, {curiosity: 0.16}]))};
const FEELINGS = new Set(['bored', 'cheerful', 'thoughtful', 'asleep']); // the others are about the world outside and have to be true
export function givesOf(move) {
  if (move.drives && typeof move.drives === 'object') return Object.fromEntries(Object.entries(move.drives).filter(([k, v]) => (DRIVES.includes(k) || k === 'wake') && v > 0 && v <= 1));
  const out = {};
  for (const a of move.alone || []) for (const [k, v] of Object.entries(GIVES[a] || {})) out[k] = Math.max(out[k] || 0, v);
  return out;
}

const BEGIN = 0.55; // so much he has to want something before he begins
const GO_ON = 0.32; // and so little is enough to go on with what he is doing
const ASLEEP = 2.6; // to get up for it he has to want it more, by this much when he is tired
const NAP = 40 * MIN; // nothing wakes him before that
// Slow inner rhythms, each drive in its own time (hours), so that no day of his is like the one before, also when nothing happens.
const RHYTHM = {play: 31, curiosity: 43.7, company: 57.3, rest: 26.9, pride: 71, frustration: 37};
const tide = (d, t) => 1 + 0.3 * Math.sin(2 * Math.PI * t / HOUR / RHYTHM[d]);

export function createDrives({now = () => Date.now(), saved = null} = {}) {
  const num = (v, other) => typeof v === 'number' && Number.isFinite(v) ? clamp(v) : other, map = v => v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  const s = {level: Object.fromEntries(DRIVES.map(d => [d, num(map(saved?.level)[d], START[d])])), at: Math.min(now(), Number(saved?.at) || now()),
    tired: {}, liked: {}, often: {}, woke: typeof saved?.woke === 'string' ? saved.woke : '', doing: null, asleep: 0, over: 0, seen: typeof saved?.seen === 'string' ? saved.seen.slice(0, 20) : '',
    acts: Array.isArray(saved?.acts) ? saved.acts.filter(a => a && typeof a.name === 'string' && typeof a.drive === 'string' && Number.isFinite(a.at)).slice(-30) : []};
  for (const k of ['tired', 'liked', 'often']) for (const [n, v] of Object.entries(map(saved?.[k])).slice(0, 60)) if (Number.isFinite(v)) s[k][n] = clamp(v, 0, k === 'liked' ? 1.5 : 1);
  const L = s.level, add = (d, by) => { L[d] = clamp(L[d] + by); };

  // Time goes by. cheer -1 to 1, energy 0 to 1, quiet: milliseconds since somebody spoke with him, asleep: his screen sleeps.
  function live({cheer = 0.2, energy = 1, quiet = 0, asleep = false} = {}) {
    const t = now(); let left = Math.min(Math.max(0, t - s.at), 12 * HOUR); s.at = t;
    s.asleep = asleep ? s.asleep || t : 0; if (!asleep) s.over = 0;
    for (; left > 0; left -= 5 * MIN) {
      const at = t - left, h = Math.min(left, 5 * MIN) / HOUR, awake = asleep ? 0.12 + 0.33 * energy : 1, alone = clamp((quiet - 10 * MIN) / HOUR);
      add('play', h * awake * energy * (0.17 + 0.15 * cheer) * (0.6 + alone) * tide('play', at)); // being alone makes him bored
      add('curiosity', h * awake * (0.03 + 0.12 * energy) * tide('curiosity', at));
      add('company', h * 0.13 * awake * alone * (1 - 0.4 * L.frustration) * tide('company', at));
      add('rest', asleep ? -h * (energy < 0.4 ? 0.045 : 0.16) : h * (0.055 + 0.3 * (1 - energy)) * tide('rest', at));
      if (asleep && L.rest <= 0) s.over += h; // slept enough and still in bed
      add('pride', h * 0.12 * (0.3 - L.pride)); add('frustration', -h * 0.14 * (1 - 0.5 * L.pride));
      for (const n of Object.keys(s.tired)) { s.tired[n] -= h * (n === s.woke ? 0.035 : 0.12); // the alarm clock: about once a day
        if (s.tired[n] <= 0) delete s.tired[n]; }
      for (const n of Object.keys(s.often)) { s.often[n] -= h * 0.012; if (s.often[n] <= 0) delete s.often[n]; } // days until something old is new again
      for (const n of Object.keys(s.liked)) s.liked[n] += (1 - s.liked[n]) * h * 0.01; // favorites fade over weeks
    }
  }

  return {
    level: () => Object.fromEntries(DRIVES.map(d => [d, round(L[d])])),
    live,
    // Somebody spoke with him. When it follows something he did by himself within two minutes, he likes that more from now on.
    spoken(kind = 0) {
      const last = s.acts.at(-1); if (last && now() - last.at < 2 * MIN && !last.noticed) { last.noticed = true; s.liked[last.name] = clamp((s.liked[last.name] ?? 1) + 0.12 + 0.1 * kind, 0.4, 1.5); }
      add('company', -0.35 - 0.1 * kind); add('play', -0.12 - 0.35 * L.play); add('frustration', -0.05 - 0.1 * Math.max(0, kind)); s.doing = null;
    },
    worked(good) { add('pride', good ? 0.07 : -0.12); add('frustration', good ? -0.06 : 0.08); },
    // Something he can not do, or that does not go on. Aimed at the thing, never at a person.
    blocked(by = 0.15) { add('frustration', clamp(by, 0, 0.5)); },
    felt(by) { for (const d of ['frustration', 'pride', 'rest']) if (Number.isFinite(by?.[d])) add(d, clamp(by[d], -0.1, 0.1)); },
    learned(by = 0.05) { add('curiosity', -clamp(by, 0, 1)); add('pride', clamp(by, 0, 1) / 8); }, // he found out what he wanted to know
    moved(by = 0.2) { add('frustration', -clamp(by, 0, 1)); add('pride', clamp(by, 0, 1) / 2); }, // he got further
    // Something new outside: another weather or light. key: only a change counts.
    news(key, by = 0.18) { if (typeof key !== 'string' || !key || key === s.seen) return; if (s.seen) add('curiosity', by); s.seen = key.slice(0, 20); },
    // What he wants to do now, or null: {name, drive, want}. here: the moments that are true now.
    choose(moves, {here = new Set(), asleep = false, energy = 1} = {}) {
      const nap = asleep && s.asleep ? now() - s.asleep : 0; if (asleep && nap < NAP) return null;
      const wants = []; if (!asleep) for (const [n] of Object.entries(s.liked)) if (s.liked[n] < 0.4) s.liked[n] = 0.4;
      for (const m of moves) {
        const world = (m.alone || []).filter(a => !FEELINGS.has(a)); if (world.length && !world.some(a => here.has(a))) continue;
        const gives = givesOf(m), wakes = 'wake' in gives; if (wakes !== asleep && wakes) continue; // the alarm clock only finds him asleep
        let want = 0, drive = null;
        for (const d of Object.keys(gives)) {
          // To be woken up: he oversleeps, the day is bright, and there is something to get up for.
          const level = d === 'wake' ? clamp(s.over / 1.2) * energy ** 2 * (here.has('evening') ? 0.4 : 1) * Math.max(L.play, L.curiosity, L.company) * 1.25 : L[d], w = level * (0.75 + Math.min(1, gives[d] / 0.3) * 0.25);
          if (w > want) { want = w; drive = d; }
        }
        if (!drive) continue;
        want *= (s.liked[m.name] ?? 1) * (1 - (wakes ? 1 : 0.75) * (s.tired[m.name] ?? 0)) * (1 - 0.35 * (s.often[m.name] ?? 0)) * (1 - 0.5 * L.rest) * (1 + 0.04 * Math.min(3, world.filter(a => here.has(a)).length));
        if (asleep && !wakes) want *= energy ** 3; // early in the morning it takes more to get him up
        const goesOn = s.doing?.name === m.name && !asleep;
        if (want >= (goesOn ? GO_ON : BEGIN * (asleep && !wakes ? 1.05 + ASLEEP * L.rest : 1))) wants.push({name: m.name, drive, want: round(want), gives, goesOn});
      }
      if (!wants.length) { s.doing = null; return null; }
      wants.sort((a, b) => (b.goesOn - a.goesOn) || b.want - a.want || (a.name < b.name ? -1 : 1));
      return wants[0];
    },
    did(w) {
      for (const [d, by] of Object.entries(w.gives || {})) if (d === 'wake') { add('rest', 0.05); add('frustration', 0.06); } else add(d, -by);
      add('rest', 0.02); s.tired[w.name] = clamp((s.tired[w.name] ?? 0) + (w.gives?.wake ? 1 : 0.16)); s.often[w.name] = clamp((s.often[w.name] ?? 0) + 0.07); if (w.gives?.wake) s.woke = w.name; s.asleep = 0; s.over = 0;
      const same = s.doing?.name === w.name, last = s.acts.at(-1);
      if (same && last?.name === w.name) { last.times = (last.times || 1) + 1; last.until = now(); } else s.acts = [...s.acts, {name: w.name, drive: w.drive, want: w.want, at: now()}].slice(-30);
      s.doing = {name: w.name};
    },
    // How long he stays awake when nobody talks to him: `minutes` is the owner's setting for a tired evening, wide awake it is up to 90.
    awakeFor: minutes => Math.round(minutes + Math.max(0, 90 - minutes) * clamp(1 - 1.8 * L.rest) ** 2),
    acts: () => s.acts.map(a => ({...a})),
    doing: () => s.doing?.name ?? null,
    strongest: () => DRIVES.reduce((a, b) => L[b] > L[a] ? b : a),
    save: () => ({level: Object.fromEntries(DRIVES.map(d => [d, round(L[d])])), at: s.at, tired: Object.fromEntries(Object.entries(s.tired).map(([k, v]) => [k, round(v)])),
      liked: Object.fromEntries(Object.entries(s.liked).filter(([, v]) => Math.abs(v - 1) > 0.01).map(([k, v]) => [k, round(v)])), often: Object.fromEntries(Object.entries(s.often).map(([k, v]) => [k, round(v)])), woke: s.woke, seen: s.seen, acts: s.acts}),
  };
}
