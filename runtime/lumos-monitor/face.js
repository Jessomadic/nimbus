// What he shows, by the same rules as the real screen (firmware/lumos: lumos_view.cc, lumos_face.cc, lumos_light.cc, lumos_loud.cc). No page, no clock
// of its own, so it can be tested: every function gets the time in milliseconds.
export const MOODS = ['neutral', 'idle', 'listening', 'talking', 'asleep', 'thinking', ''];
const MIX = 240, SKY = 800, DIM = 60000;

// An animation file: LUMOS1, the movements, and for every picture where it is, how big, and where his eye is.
export function readPack(buffer) {
  const v = new DataView(buffer), text = (at, n) => { let s = ''; for (let i = 0; i < n; i++) { const c = v.getUint8(at + i); if (!c) break; s += String.fromCharCode(c); } return s; };
  if (buffer.byteLength < 48 || text(0, 8) !== 'LUMOS1') throw new Error('not an animation'); const count = v.getUint16(10, true), all = v.getUint32(12, true), table = 16 + count * 32, moves = {};
  for (let i = 0; i < count; i++) {
    const o = 16 + i * 32, first = v.getUint32(o + 24, true), n = v.getUint32(o + 28, true), pictures = []; if (first + n > all) throw new Error('broken animation');
    for (let k = first; k < first + n; k++) { const e = table + k * 16, at = v.getUint32(e, true), size = v.getUint32(e + 4, true); if (at + size > buffer.byteLength) throw new Error('broken animation'); pictures.push({at, size, x: v.getInt16(e + 8, true), y: v.getInt16(e + 10, true), open: v.getUint16(e + 12, true)}); }
    moves[text(o, 20)] = {name: text(o, 20), fps: v.getUint16(o + 20, true), loop: v.getUint16(o + 22, true) === 1, pictures, buffer};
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

// Which picture now. clip: {id, base, fps, pictures: [...]}. A new one mixes in; the same movement in another light goes on where it is.
export function createFace() {
  let loop = null, once = null, begin = 0, mixFrom = 0, mixMs = 0, old = null, now_ = null;
  const start = (t, ms) => { old = now_; begin = mixFrom = t; mixMs = ms; };
  return {
    loop(clip, t) {
      if (!clip || clip.id === loop?.id) return; const sky = loop && clip.base === loop.base && clip.pictures.length === loop.pictures.length && !once, at = begin; loop = clip; if (once) return; start(t, sky ? SKY : MIX); if (sky) begin = at;
    },
    play(clip, t) { if (clip) { once = clip; start(t, MIX); } },
    calm(t) { if (once) { once = null; start(t, MIX); } },   // while he listens he shows that and nothing else
    playing: () => once?.base ?? null,
    next(t) {
      if (once && (t - begin) * once.fps / 1000 >= once.pictures.length) { once = null; start(t, MIX); }
      const c = once ?? loop; if (!c) return null; let i = Math.max(0, Math.floor((t - begin) * c.fps / 1000)); i = once ? Math.min(i, c.pictures.length - 1) : i % c.pictures.length;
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
