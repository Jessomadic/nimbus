// Own tests of the movements for the memory card (step 50):
// runtime/voice/moves.js. Files are made here; nothing outside a temp folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {syncBuiltinESMExports} from 'node:module';
import {NAME, createMoves} from '../runtime/voice/moves.js';

const folder = t => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'lumos-moves-test-'));
  t.after(() => fs.rmSync(d, {recursive: true, force: true, maxRetries: 5, retryDelay: 100}));
  return d;
};
const sha = b => crypto.createHash('sha256').update(b).digest('hex');

// A small movement file in the shape of the step: LUMOS1 + two zero bytes,
// width 466, count 1 at 10, the name at 16, then the pictures with offsets.
const film = (name, n = 3, seed = 1) => {
  const pics = Array.from({length: n}, (_, i) => Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(300 + i * 7, seed + i), Buffer.from([0xff, 0xd9])]));
  const head = Buffer.alloc(48 + n * 16);
  head.write('LUMOS1', 0, 'latin1');
  head.writeUInt16LE(466, 8);
  head.writeUInt16LE(1, 10);
  head.writeUInt32LE(n, 12);
  head.write(name, 16, 19, 'latin1');
  head.writeUInt16LE(15, 36);
  head.writeUInt32LE(n, 44);
  let at = head.length;
  pics.forEach((p, i) => { head.writeUInt32LE(at, 48 + i * 16); head.writeUInt32LE(p.length, 52 + i * 16); at += p.length; });
  return Buffer.concat([head, ...pics]);
};

test('NAME: the shape of a movement name', () => {
  assert.ok(NAME.test('good_night') && NAME.test('a') && NAME.test('x'.repeat(19)));
  for (const bad of ['', 'Wave', 'a-b', 'a.b', 'x'.repeat(20), 'a b', 'ä']) assert.ok(!NAME.test(bad), bad);
});

test('the list: names, sizes, hashes and when it fits, sorted, no limit', async t => {
  const dir = folder(t), m = createMoves({dir});
  const put = (n, b) => fs.writeFileSync(path.join(dir, n), b);
  assert.deepEqual(await m.list(), [], 'an empty folder');
  assert.deepEqual(await createMoves({dir: path.join(dir, 'nowhere')}).list(), [], 'a missing folder');
  const wave = film('wave'), night = film('good_night', 5, 9);
  put('wave.pack', wave);
  put('good_night.pack', night);
  put('moves.json', JSON.stringify({good_night: '  he says\n good   night ', wave: 5, other: 'x'}));
  const l = await m.list();
  assert.deepEqual(l.map(({base, scene, ...x}) => ({...x, file: path.basename(x.file)})), [
    {name: 'good_night', file: 'good_night.pack', size: night.length, sha256: sha(night), when: 'he says good night', alone: []},
    {name: 'wave', file: 'wave.pack', size: wave.length, sha256: sha(wave), when: '', alone: []},
  ]);
  put('moves.json', JSON.stringify({wave: {when: 'he waves', alone: ['bored', 'never', 5]}, good_night: {alone: 'evening'}}));
  assert.deepEqual((await m.list()).map(x => [x.when, x.alone]), [['', []], ['he waves', ['bored']]], 'with the moments in which he may do it by himself');
  put('moves.json', JSON.stringify({wave: 'x'.repeat(500)})); // cut to 120
  assert.equal((await m.list())[1].when.length, 120);
  for (const bad of ['{', '[]', 'null', '"x"', '']) { // broken or not an object: no when
    put('moves.json', bad);
    assert.deepEqual((await m.list()).map(x => x.when), ['', ''], bad);
  }
  const dir2 = folder(t), put2 = (n, b) => fs.writeFileSync(path.join(dir2, n), b);
  for (let i = 0; i < 1300; i++) put2('m' + String(i).padStart(4, '0') + '.pack', film('m' + String(i).padStart(4, '0'), 1));
  const many = await createMoves({dir: dir2}).list();
  assert.equal(many.length, 1300);
  assert.equal(many[0].name, 'm0000');
  assert.equal(many[1299].name, 'm1299', 'in name order');
});

test('files that can not be used are left out', async t => {
  const dir = folder(t), m = createMoves({dir});
  const put = (n, b) => fs.writeFileSync(path.join(dir, n), b);
  const good = film('good');
  put('good.pack', good);
  put('Wave.pack', film('Wave')); // the name must match NAME
  put('a-b.pack', film('a-b'));
  put('a.b.pack', film('a.b'));
  put('x'.repeat(20) + '.pack', film('x'.repeat(19))); // name too long
  put('note.txt', 'x'); // not a pack
  put('other.pack', film('good')); // the inner name is not the file name
  put('short.pack', film('short').subarray(0, 60)); // under 72 bytes
  put('empty.pack', '');
  const two = film('two'); two.writeUInt16LE(2, 10); put('two.pack', two); // not exactly one movement
  const old = film('old'); old[5] = 50; put('old.pack', old); // the magic is broken
  const noname = film('noname'); noname.fill(0, 16, 22); noname.write('other', 16, 5, 'latin1'); // wrong inner name
  put('noname.pack', noname);
  fs.mkdirSync(path.join(dir, 'dir.pack')); // a folder is not a file
  assert.deepEqual((await m.list()).map(x => x.name), ['good']);
  assert.equal((await m.one('good')).sha256, sha(good));
});

test('one(): only a text matching NAME, else null without touching the disk', async t => {
  const dir = folder(t), m = createMoves({dir});
  const wave = film('wave');
  fs.writeFileSync(path.join(dir, 'wave.pack'), wave);
  assert.deepEqual(await m.one('wave'), {file: path.join(dir, 'wave.pack'), size: wave.length, sha256: sha(wave)});
  for (const n of ['Wave', 'other', 'none', '../good', 'good.pack', 'wave.pack', '', null, undefined, 5, {}, [], true]) {
    assert.equal(await m.one(n), null, String(n));
  }
  fs.rmSync(path.join(dir, 'wave.pack'));
  assert.equal(await m.one('wave'), null, 'a missing file');
});

test('a changed file has its new hash, an unchanged one is read once', async t => {
  const dir = folder(t), m = createMoves({dir});
  const f = path.join(dir, 'wave.pack'), a = film('wave', 3, 1), b = film('wave', 4, 5);
  fs.writeFileSync(f, a);
  await m.list(); // the first read, before the counter is on
  const real = fs.createReadStream;
  let reads = 0;
  fs.createReadStream = (...x) => { reads++; return real(...x); };
  syncBuiltinESMExports();
  try {
    for (let i = 0; i < 5; i++) await m.list();
    await m.one('wave');
    assert.equal(reads, 0, 'read again although nothing has changed');
    fs.writeFileSync(f, b);
    assert.equal((await m.list())[0].sha256, sha(b), 'the new hash of the changed file');
    fs.writeFileSync(f, a);
    assert.equal((await m.one('wave')).sha256, sha(a), 'back to the old hash');
    fs.rmSync(f);
    assert.deepEqual(await m.list(), [], 'a deleted file is gone');
    assert.equal(await m.one('wave'), null);
  } finally {
    fs.createReadStream = real;
    syncBuiltinESMExports();
  }
});

test('a file that changes while it is read is left out this time', async t => {
  const dir = folder(t), m = createMoves({dir});
  const f = path.join(dir, 'wave.pack');
  fs.writeFileSync(f, film('wave', 3, 1));
  const real = fsp.open;
  fsp.open = async (...x) => {
    const fh = await real(...x);
    const read = fh.read.bind(fh);
    fh.read = async (...a) => { // change the file under our feet during the head read
      const r = await read(...a);
      await fsp.writeFile(x[0], film('wave', 4, 5));
      return r;
    };
    return fh;
  };
  syncBuiltinESMExports();
  try {
    assert.deepEqual(await m.list(), [], 'a half-written file is not in the list');
  } finally {
    fsp.open = real;
    syncBuiltinESMExports();
  }
  assert.equal((await m.list()).length, 1, 'and the next call sees the settled file');
});

test('the sound beside a movement: only 16 bit, one channel, 24,000 per second; a new file is read again', async t => {
  const {createMoves: make} = await import('../runtime/voice/moves.js'), fsx = await import('node:fs'), osx = await import('node:os'), px = await import('node:path');
  const dir = fsx.mkdtempSync(px.join(osx.tmpdir(), 'moves-sound-')); t.after(() => fsx.rmSync(dir, {recursive: true, force: true}));
  const wav = (rate, values, channels = 1) => { const b = Buffer.alloc(44 + values.length * 2); b.write('RIFF', 0); b.writeUInt32LE(36 + values.length * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(channels, 22); b.writeUInt32LE(rate, 24); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(values.length * 2, 40); values.forEach((v, i) => b.writeInt16LE(v, 44 + i * 2)); return b; };
  const put = (n, b) => fsx.writeFileSync(px.join(dir, n + '.wav'), b), m = make({dir}); put('hiccup', wav(24000, [1, -2, 3])); put('slow', wav(16000, [1])); put('two', wav(24000, [1, 2], 2)); put('broken', 'x'.repeat(99));
  assert.deepEqual([...m.sound('hiccup')], [1, -2, 3]); assert.equal(m.sound('hiccup'), m.sound('hiccup')); for (const n of ['slow', 'two', 'broken', 'none', '../hiccup', null]) assert.equal(m.sound(n), null, String(n));
  put('hiccup', wav(24000, [7, 7, 7, 7])); assert.equal(m.sound('hiccup').length, 4); assert.deepEqual(await m.list(), []);
});
