// Lumos Display, step 50: the movements for the memory card, as files. Each
// movement is <name>.pack in a folder; moves.json in the same folder says when
// it fits. Everything may be missing, new, broken or half written; list() and
// one() never reject or throw. files.js (step 33) is the pattern for reading,
// hashing and remembering.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import {MOMENTS} from './character.js';
import {partsOf} from './sky.js';

export const NAME = /^[a-z0-9_]{1,19}$/;

const PACK_MIN = 72, PACK_MAX = 512 * 1024 * 1024; // a movement is this long at least, that long at most
const HEAD = 48; // bytes read to check the magic, the count and the inner name

export function samplesOf(b) {
  if (b.toString('latin1', 0, 4) !== 'RIFF' || b.toString('latin1', 8, 12) !== 'WAVE') return null;
  let right = false;
  for (let at = 12; at + 8 <= b.length;) {
    const id = b.toString('latin1', at, at + 4), size = b.readUInt32LE(at + 4), from = at + 8;
    if (id === 'fmt ') right = b.readUInt16LE(from) === 1 && b.readUInt16LE(from + 2) === 1 && b.readUInt32LE(from + 4) === 24000 && b.readUInt16LE(from + 14) === 16;
    if (id === 'data') { if (!right) return null; const n = Math.min(size, b.length - from) >> 1, out = new Int16Array(n); for (let i = 0; i < n; i += 1) out[i] = b.readInt16LE(from + i * 2); return n ? out : null; }
    at = from + size + size % 2;
  }
  return null;
}

export const MOODS_OF_WAITING = ['content', 'bored', 'cheerful', 'quiet', 'sleepy', 'thoughtful', 'annoyed'];
export function createMoves({dir}) {
  // One entry per file: the size and mtimeMs it was checked with, plus the
  // promise for its answer. An unchanged file is never read again; a null
  // answer is not remembered, so a file that changes is looked at anew.
  const cache = new Map(); // file -> {key, promise}

  const stat = async file => { try { return await fsp.stat(file); } catch { return null; } };
  const usable = st => st && st.isFile() && st.size >= PACK_MIN && st.size <= PACK_MAX;

  function load(file, st) {
    const key = st.size + ':' + st.mtimeMs;
    const hit = cache.get(file);
    if (hit && hit.key === key) return hit.promise;
    const entry = {key, promise: null};
    const promise = Promise.resolve().then(() => read(file, st, path.basename(file, '.pack')))
      .catch(() => null) // never reject
      .then(answer => {
        if (answer === null && cache.get(file) === entry) cache.delete(file);
        return answer;
      });
    entry.promise = promise;
    cache.set(file, entry);
    return promise;
  }

  // {size, sha256} or null. The head must be LUMOS1 + two zero bytes, the u16
  // at 10 must be 1 (exactly one movement) and the inner name (latin1 from
  // byte 16 to the first zero byte, at most 20 bytes) must be the file name.
  // The hash is read as a stream; a file that changes while it is read gives
  // null and nothing is remembered.
  async function read(file, st, name) {
    let fh;
    try {
      fh = await fsp.open(file, 'r');
      const head = Buffer.alloc(HEAD);
      const {bytesRead} = await fh.read(head, 0, HEAD, 0);
      if (bytesRead < HEAD) return null;
      if (head.toString('latin1', 0, 8) !== 'LUMOS1\0\0') return null;
      if (head.readUInt16LE(10) !== 1) return null;
      const end = head.indexOf(0, 16);
      if (head.toString('latin1', 16, end === -1 ? HEAD : end) !== name) return null;
    } finally { if (fh) await fh.close().catch(() => {}); }
    const sha256 = await new Promise(ok => {
      const hash = crypto.createHash('sha256');
      const s = fs.createReadStream(file);
      s.on('data', d => hash.update(d));
      s.on('error', () => ok(null));
      s.on('end', () => ok(hash.digest('hex')));
    });
    if (!sha256) return null;
    const after = await stat(file); // changed while it was read?
    if (!after || after.size !== st.size || after.mtimeMs !== st.mtimeMs) return null;
    return {size: st.size, sha256};
  }

  // moves.json: the text per name, blanks and line breaks become one blank,
  // trimmed, cut to 120 characters. Broken, missing or not an object: ''.
  async function whenText() {
    try {
      const data = JSON.parse(await fsp.readFile(path.join(dir, 'moves.json'), 'utf8'));
      return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
    } catch { return {}; }
  }
  // An entry is the text, or {when, alone}: alone are the moments (character.js)
  // in which he may do it by himself.
  const textOf = (data, name) => Object.hasOwn(data, name) ? (typeof data[name] === 'string' ? data[name] : data[name]?.when) : null;
  const aloneOf = (data, name) => Object.hasOwn(data, name) && Array.isArray(data[name]?.alone) ? data[name].alone.filter(a => MOMENTS.includes(a)) : [];
  const aloudOf = (data, name) => Object.hasOwn(data, name) && data[name]?.aloud === true ? {aloud: true} : {}; // by himself with its sound
  const drivesOf = (data, name) => Object.hasOwn(data, name) && data[name]?.drives && typeof data[name].drives === 'object' && !Array.isArray(data[name].drives) ? {drives: data[name].drives} : {}; // what it gives him (drives.js)
  const waitsOf = (data, name) => { const w = Object.hasOwn(data, name) && Array.isArray(data[name]?.waits) ? data[name].waits.filter(m => MOODS_OF_WAITING.includes(m)) : []; return w.length ? {waits: w} : {}; }; // a way to wait in these moods (character.js)
  const whenOf = (data, name) => {
    const text = textOf(data, name);
    if (typeof text !== 'string') return '';
    return text.replace(/\s+/g, ' ').trim().slice(0, 120);
  };

  // [{name, file, size, sha256, when}] sorted by name, as many as there
  // are. A missing folder gives [].
  async function list() {
    try {
      let names;
      try { names = await fsp.readdir(dir); } catch { return []; }
      const files = names.filter(n => n.endsWith('.pack') && NAME.test(n.slice(0, -5))).sort();
      const data = await whenText();
      const out = [];
      for (const n of files) {
        const name = n.slice(0, -5), file = path.join(dir, n);
        const st = await stat(file);
        if (!usable(st)) continue;
        const r = await load(file, st);
        if (!r) continue;
        out.push({name, file, size: r.size, sha256: r.sha256, ...partsOf(name), when: whenOf(data, partsOf(name).base), alone: aloneOf(data, partsOf(name).base), ...aloudOf(data, partsOf(name).base), ...drivesOf(data, partsOf(name).base), ...waitsOf(data, partsOf(name).base)});
      }
      return out;
    } catch { return []; }
  }

  // {file, size, sha256} by the same rules, or null. Anything that is not a
  // text matching NAME gives null at once, without touching the disk.
  async function one(name) {
    if (typeof name !== 'string' || !NAME.test(name)) return null;
    try {
      const file = path.join(dir, name + '.pack');
      const st = await stat(file);
      if (!usable(st)) return null;
      const r = await load(file, st);
      return r ? {file, size: r.size, sha256: r.sha256} : null;
    } catch { return null; }
  }

  // The sound of a movement, <name>.wav beside its files: 16 bit, one channel, 24,000 per second, at most 12 seconds. Anything else is
  // no sound. Remembered until the file changes; never throws.
  const heard = new Map();
  function sound(name) {
    if (typeof name !== 'string' || !NAME.test(name)) return null;
    try {
      const file = path.join(dir, name + '.wav'), st = fs.statSync(file), key = st.size + ':' + st.mtimeMs, hit = heard.get(name);
      if (hit?.key === key) return hit.samples;
      let samples = null; if (st.isFile() && st.size > 44 && st.size <= 44 + 12 * 48000) samples = samplesOf(fs.readFileSync(file));
      heard.set(name, {key, samples}); return samples;
    } catch { return null; }
  }

  return {list, one, sound};
}

// A new card is filled for hours, one file after the other: first how he is all the time under the sky of now, then the same for all other skies, then
// what he does under this sky, then the rest. (The first card was filled by the alphabet, and he stood before the wrong sky, 2026-12-29.)
const ALWAYS = ['idle', 'talking', 'listening', 'thinking', 'asleep'];
// urgent: what he has just missed comes before everything.
export function inOrder(list, scene = null, urgent = null) {
  const rank = ({name}) => { if (urgent?.has(name)) return -1; const x = partsOf(name), k = ALWAYS.indexOf(x.base); return k >= 0 ? (x.scene === scene ? 0 : 100) + k : x.scene === scene ? 200 : /^idle_/.test(x.base) ? 300 : 400; };
  return list.map((m, i) => [rank(m), i, m]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(x => x[2]);
}
