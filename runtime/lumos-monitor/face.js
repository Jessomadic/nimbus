// What he shows, by the same rules as the real screen (firmware/lumos: lumos_view.cc, lumos_face.cc, lumos_light.cc, lumos_loud.cc). No page, no clock
// of its own, so it can be tested: every function gets the time in milliseconds.
export const MOODS = ['neutral', 'idle', 'listening', 'talking', 'asleep', 'thinking', ''];
const MIX = 240, SKY = 800, DIM = 60000;

// An animation file: LUMOS1, the movements, and for every picture where it is, how big, and where his eye is.
export function readPack(buffer) {
  const v = new DataView(buffer), text = (at, n) => { let s = ''; for (let i = 0; i < n; i++) { const c = v.getUint8(at + i); if (!c) break; s += String.fromCharCode(c); } return s; };
  if (buffer.byteLength < 48 || text(0, 8) !== 'LUMOS1') throw new Error('not an animation'); const count = v.getUint16(10, true), all = v.getUint32(12, true), table = 16 + count * 32, moves = {};
  for (let i = 0; i < count; i++) {
    const o = 16 + i * 32, first = v.getUint32(o + 24, true), n = v.getUint32(o + 28, true), mark = v.getUint16(o + 22, true), two = mark >> 15 ? 2 : 1, ways = {in: (mark >> 1 & 15) * two, out: (mark >> 5 & 15) * two, every: mark >> 9 & 31, moving: !!(mark >> 14 & 1)}, whole = ways.every ? n + ways.in + ways.out * Math.ceil(n / ways.every) : n, pictures = []; if (first + whole > all) throw new Error('broken animation');
    for (let k = first; k < first + whole; k++) { const e = table + k * 16, at = v.getUint32(e, true), size = v.getUint32(e + 4, true); if (at + size > buffer.byteLength) throw new Error('broken animation'); pictures.push({at, size, x: v.getInt16(e + 8, true), y: v.getInt16(e + 10, true), open: v.getUint16(e + 12, true)}); }
    moves[text(o, 20)] = {name: text(o, 20), fps: v.getUint16(o + 20, true), loop: (mark & 1) === 1, pictures: pictures.slice(0, n), all: pictures, ways, buffer};   // all: with the ways in and out behind the movement itself
  }
  return moves;
}

// What Nimbus says -> how he is. The device: idle, listening or speaking.
export function createView(now = 0) {
  let device = 'idle', thinking = false, last = now, sleepAfter = 5 * 60000, scene = '', idle = 'idle', brightness = 100, volume = 70;
  const set = (d, t) => { if (d !== device) { device = d; last = t; thinking = false; } };
  return {
    // Returns the name of a movement that has to be played once, or null.
    message(m, t) {
      if (m.type === 'tts') { if (m.state === 'start') set('speaking', t); else if (m.state === 'stop') set('idle', t); return null; }
      if (m.type === 'lumos') {
        if (typeof m.scene === 'string') scene = m.scene; if (typeof m.idle === 'string' && m.idle) idle = m.idle;
        if (m.dim_minutes > 0) sleepAfter = Math.max(60000, m.dim_minutes * 60000); if (m.brightness > 0) brightness = m.brightness; if (m.volume >= 0) volume = m.volume; return null;
      }
      if (m.type !== 'llm' || typeof m.emotion !== 'string') return null; const e = m.emotion;
      if (!MOODS.includes(e)) { last = t; thinking = false; return e; }
      if (e === 'listening') set('listening', t); else if (e === 'idle' && device !== 'speaking') set('idle', t); else if (e === 'thinking' || e === 'talking') last = t;
      thinking = e === 'thinking'; return null;
    },
    touch(t) { last = t; },
    see(t) {
      const ago = t - last, asleep = device === 'idle' && !thinking && ago >= sleepAfter, mood = thinking ? 'thinking' : device === 'speaking' ? 'talking' : device === 'listening' ? 'listening' : asleep ? 'asleep' : 'idle';
      // The real screen gets darker (40 and 15 percent) because it stands in the room at night. On a monitor he would hardly be seen, so less.
      return {mood, base: mood === 'idle' ? idle : mood, scene, light: asleep ? .55 : device === 'idle' && !thinking && ago >= Math.min(DIM, sleepAfter / 2) ? .8 : 1, volume, brightness};
    },
  };
}

// Which files show it: in the light of the sky, else plain from the card, else out of the memory of the board.
export const fileFor = (base, scene, cards, own) => scene && cards.has(base + '_' + scene) ? 'card:' + base + '_' + scene : own[base] ? 'own:' + base : cards.has(base) ? 'card:' + base : null;

// Which picture follows inside of a movement: one that repeats begins again, its way in leads to its first picture, a way out ends.
export function after(c, i) { const n = c.pictures.length, w = c.ways; if (i < n) return i + 1 < n ? i + 1 : c.loop === false ? i : 0; if (i < n + w.in) return i + 1 < n + w.in ? i + 1 : 0; return (i - n - w.in) % w.out + 1 < w.out ? i + 1 : i; }

// Which picture now. clip: {id, base, fps, pictures: [...], ways}. As on the real screen (lumos_face.cc): a movement that repeats is left by its next exit
// and through his resting pose, and the next one is entered from there; only without such ways one is mixed into the other.
export function createFace() {
  let loop = null, once = null, begin = 0, mixFrom = 0, mixMs = 0, old = null, now_ = null, lead = 0, leaving = null, asked = false, joined = false, want = null, play = null, stop = false;
  const start = (t, ms, l = 0) => { old = ms ? now_ : null; begin = mixFrom = t; mixMs = ms; lead = l; leaving = null; }, ms = (c, n) => n * 1000 / c.fps;
  // true: he stands in his resting pose, or there is no way out here.
  function out(t) {
    const w = loop?.ways, n = loop?.pictures.length; if (joined || once || !now_ || !w?.out) return true; asked = true;
    if (leaving?.on) return t < leaving.at + ms(loop, w.out) ? false : joined = true;
    if (!leaving) { const i = Math.floor((t - begin) * loop.fps / 1000); let whole = lead, exit = 0; if (i > lead) { const gone = i - lead, turn = Math.floor(gone / n), k = Math.ceil(gone % n / w.every); if (k * w.every < n) { exit = k; whole += turn * n + k * w.every; } else whole += (turn + 1) * n; } leaving = {at: begin + ms(loop, whole + 1), exit, on: false}; }
    if (t >= leaving.at) leaving.on = true; return false;
  }
  return {
    loop(clip, t) {
      if (!clip || clip.id === loop?.id) { want = null; return; } const sky = loop && clip.base === loop.base && clip.pictures.length === loop.pictures.length && !once;
      if (sky) { const at = begin, l = lead, go = leaving; loop = clip; want = null; start(t, SKY, clip.ways?.in ? l : 0); begin = at; leaving = clip.ways?.out ? go : null; } else if (once || !loop?.ways?.out || !now_) { const was = loop; loop = clip; want = null; if (!once && (was || !clip.ways?.in)) start(t, MIX); else if (!once) start(t, 0); } else want = clip;
    },
    play(clip, t) { if (!clip) return; if (once || !loop?.ways?.out || !now_) { once = clip; play = null; start(t, MIX); } else play = clip; },
    calm(t) { play = null; if (once) { once = null; start(t, MIX); } },   // while he listens he shows that and nothing else
    playing: () => (once ?? play)?.base ?? null,
    next(t) {
      asked = joined = false;
      if (once && (t - begin) * once.fps / 1000 >= once.pictures.length) { once = null; if (want) { loop = want; want = null; } const w = loop?.ways; start(t, w?.in && !w.moving ? 0 : MIX, w?.in ?? 0); }
      if (play && out(t)) { const soft = !joined || loop?.ways?.moving; once = play; play = null; start(t, soft ? MIX : 0); }
      else if (want && !once && !play && out(t)) { const still = joined && want.ways?.in, soft = !still || loop.ways.moving || want.ways.moving; loop = want; want = null; start(t, soft ? MIX : 0, still ? loop.ways.in : 0); }
      const c = once ?? loop; if (!c) return null; let i = Math.max(0, Math.floor((t - begin) * c.fps / 1000));
      if (once) i = Math.min(i, c.pictures.length - 1);
      else { const n = c.pictures.length, w = c.ways; if (!asked && leaving) { if (!leaving.on) leaving = null; else if (t >= leaving.at + ms(c, w.out)) { start(t, 0, w.in); i = 0; } } i = leaving?.on ? n + w.in + leaving.exit * w.out + Math.min(w.out - 1, Math.floor((t - leaving.at) * c.fps / 1000)) : i < lead ? n + i : (i - lead) % n; }
      const mixed = t - mixFrom, part = !old || mixed >= mixMs ? 1 : (8 + mixed * 24 / mixMs) / 32; now_ = {clip: c, i}; if (part >= 1) old = null; return {clip: c, i, part, from: old};
    },
  };
}

// How loud he is right now, 0 to 1, from the sound that is played.
export function createLoud() {
  let top = .03, level = 0;
  return samples => { let a = 0; for (const s of samples) a += s * s; const rms = Math.sqrt(a / Math.max(1, samples.length)); top = Math.max(rms, top * .997, .03); const raw = Math.min(1, rms / (.8 * top)) ** .75; level = raw > level ? raw : level * .86 + raw * .14; return rms < .0005 && level < .02 ? 0 : level; };
}

// The light of his eye follows his voice: the same formula as on the board. d: the pixels (RGBA), w x h; x, y: his eye; open: 0 to 100.
export function eyeLight(d, w, h, x, y, open, loud) {
  const lim = v => v < 0 ? 0 : v > 1 ? 1 : v, e = lim(loud); if (!e) return; const shown = lim((open / 100 - .25) / .75), ringC = .12 + .88 * shown, spillC = .1 + .9 * shown, T = [];
  for (let i = 0; i <= 528; i++) {
    const r = i / 4, inside = lim((63.5 - r) * .5) * shown, lens = (Math.exp(-((r / 46) ** 2)) * .95 + .16) * inside * e, ring = Math.exp(-(((r - 66) / 4) ** 2)) * e * ringC * .95, k = .5 * Math.exp(-(((Math.max(r, 62) - 62) / 48) ** 2)) * lim((r - 60) * .25) * e * spillC;
    T.push([1 - k, .3 * k, .72 * k, k, lens * .02 + ring * .25, lens * .42 + ring * .75, lens + ring, lim((40 - r) / 6) * shown * (1.5 * e - .38), inside * e * .95, Math.exp(-r * r / 578)]);
  }
  for (let py = Math.max(0, y - 131); py <= Math.min(h - 1, y + 131); py++) for (let px = Math.max(0, x - 131); px <= Math.min(w - 1, x + 131); px++) {
    const dx = px - x, dy = py - y, r = Math.hypot(dx, dy); if (r >= 132) continue; const [keep, tr, tg, tb, ar, ag, ab, glow, inr] = T[Math.floor(r * 4)], o = (py * w + px) * 4; let R = d[o] / 255, G = d[o + 1] / 255, B = d[o + 2] / 255;
    if (glow) { const f = 1 + lim(B - R * .6) * glow; R = Math.min(1, R * f); G = Math.min(1, G * f); B = Math.min(1, B * f); }
    const t = inr ? T[Math.min(528, Math.floor(Math.hypot(dx, dy - 7) * 4))][9] * inr : 0, mix = (v, add, a) => 1 - (1 - v * keep - add) * (1 - Math.min(1, a));
    d[o] = mix(R, tr, ar + t * .7) * 255; d[o + 1] = mix(G, tg, ag + t * .92) * 255; d[o + 2] = mix(B, tb, ab + t) * 255;
  }
}
