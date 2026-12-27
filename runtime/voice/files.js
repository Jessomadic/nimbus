// Lumos Display, step 33: the animations (lumos.pack) and the software of the
// screen (lumos.bin) that the gateway hands out. Both may be missing, new,
// broken or half written; pack() and program() then give null and never reject.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

const PACK_MIN = 48; // a pack is at least this long and begins with LUMOS1 + two zero bytes
const PACK_MAGIC = 'LUMOS1\0\0';
const BIN_MIN = 288; // a program is at least this long, begins with E9 and has 32 54 CD AB at 32
const VERSION_AT = 48, VERSION_MAX = 32;

export function createFiles({dir}) {
  // One entry per file: the size and mtimeMs it was checked with, plus the
  // promise for its answer. Two calls at the same time share one promise, so
  // a hash is calculated only once while size and mtimeMs stay the same.
  // Only an answer that is not null is remembered (step 26b): a file that is
  // locked for a moment is looked at again by the next call.
  const cache = new Map(); // file -> {key, promise}

  const stat = async file => {
    try { return await fsp.stat(file); } catch { return null; }
  };

  // The answer for a file as long as it has not changed under our feet.
  function load(file, st, make) {
    const key = st.size + ':' + st.mtimeMs;
    const hit = cache.get(file);
    if (hit && hit.key === key) return hit.promise;
    const entry = {key, promise: null};
    const promise = make(file, st).catch(() => null) // never reject
      .then(answer => {
        if (answer === null && cache.get(file) === entry) cache.delete(file); // a null is not remembered
        return answer;
      });
    entry.promise = promise;
    cache.set(file, entry);
    return promise;
  }

  // A pack: {file, size, sha256} or null. The hash is read as a stream; a file
  // that changes while it is read gives null.
  async function pack() {
    try {
      const file = path.join(dir, 'lumos.pack');
      const st = await stat(file);
      if (!st || !st.isFile() || st.size < PACK_MIN) return null;
      return await load(file, st, async (file, st) => {
        let fh;
        try {
          fh = await fsp.open(file, 'r');
          const head = Buffer.alloc(PACK_MAGIC.length);
          const {bytesRead} = await fh.read(head, 0, head.length, 0);
          if (bytesRead < head.length || head.toString('latin1') !== PACK_MAGIC) return null;
        } finally {
          if (fh) await fh.close().catch(() => {});
        }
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
        return {file, size: st.size, sha256};
      });
    } catch { return null; }
  }

  // A program: {file, size, version} or null. The version is the text at 48,
  // at most 32 bytes, up to the first zero byte, and must look like 2.6.1.
  async function program() {
    try {
      const file = path.join(dir, 'lumos.bin');
      const st = await stat(file);
      if (!st || !st.isFile() || st.size < BIN_MIN) return null;
      return await load(file, st, async (file, st) => {
        let fh, version;
        try {
          fh = await fsp.open(file, 'r');
          const head = Buffer.alloc(VERSION_AT + VERSION_MAX);
          const {bytesRead} = await fh.read(head, 0, head.length, 0);
          if (bytesRead < 1) return null;
          if (head[0] !== 0xe9) return null;
          if (bytesRead < 36 || head.readUInt32LE(32) !== 0xabcd5432) return null;
          const end = head.indexOf(0, VERSION_AT);
          version = head.toString('latin1', VERSION_AT, end === -1 ? VERSION_AT + VERSION_MAX : end);
          if (!/^\d+(\.\d+)*$/.test(version)) return null;
        } finally {
          if (fh) await fh.close().catch(() => {});
        }
        const after = await stat(file); // changed while it was read?
        if (!after || after.size !== st.size || after.mtimeMs !== st.mtimeMs) return null;
        return {file, size: st.size, version};
      });
    } catch { return null; }
  }

  return {pack, program};
}
