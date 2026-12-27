// Own tests of the files for the screen (step 33): runtime/voice/files.js and
// the new file routes of the gateway. Real TLS on this computer.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {syncBuiltinESMExports} from 'node:module';
import {DatabaseSync} from 'node:sqlite';
import {createFiles} from '../runtime/voice/files.js';
import {createGateway} from '../runtime/voice/gateway.js';
import {createScreens, createGuard} from '../runtime/voice/screens.js';

const HERE = 'F:/Nimbus/data/projects/lumos-display/steps/';
const tls = {key: fs.readFileSync(HERE + 'test-key.pem'), cert: fs.readFileSync(HERE + 'test-cert.pem')};
const ca = tls.cert;
const wait = ms => new Promise(r => setTimeout(r, ms));
const A = {'device-id': 'aa:bb:cc:dd:ee:03', 'client-id': 'client-secret-number-three'};
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const PACK = Buffer.concat([Buffer.from('LUMOS1\0\0', 'latin1'), crypto.randomBytes(100_000)]);
const program = (version = '1.4.2', n = 40_000) => {
  const b = Buffer.alloc(n, 7);
  b[0] = 0xe9;
  b.writeUInt32LE(0xabcd5432, 32);
  b.fill(0, 48, 80);
  b.write(version, 48, 32, 'latin1');
  return b;
};

function folder(t) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'lumos-files-own-'));
  t.after(() => fs.rmSync(d, {recursive: true, force: true, maxRetries: 5, retryDelay: 100}));
  return d;
}

async function door(t, o = {}) {
  const screens = createScreens({db: new DatabaseSync(':memory:')}), guard = createGuard();
  const g = createGateway({screens, guard, tls, host: '127.0.0.1', port: 0, ...o.gateway});
  await g.start();
  t.after(() => g.stop());
  return {screens, guard, g, port: g.port()};
}

const ask = (port, where, {method = 'POST', headers = {}, body = ''} = {}) => new Promise((ok, no) => {
  const r = https.request({host: '127.0.0.1', port, path: where, method, headers: {...headers, ...(body ? {'content-length': Buffer.byteLength(body)} : {})}, ca, agent: false}, res => {
    let s = '';
    res.on('data', d => s += d).on('end', () => {
      let v = null;
      try { v = JSON.parse(s); } catch {}
      ok({status: res.statusCode, value: v, headers: res.headers});
    });
  });
  r.on('error', no);
  r.end(body);
});

const get = (port, where, {headers = {}} = {}) => new Promise((ok, no) => {
  const r = https.request({host: '127.0.0.1', port, path: where, headers, ca, agent: false}, res => {
    const parts = [];
    res.on('data', d => parts.push(d)).on('end', () => ok({status: res.statusCode, body: Buffer.concat(parts), headers: res.headers})).on('error', () => {});
  });
  r.on('error', e => no(e));
  r.end();
});

const enter = async d => {
  const w = await ask(d.port, '/xiaozhi/ota/', {headers: A});
  d.screens.approve(w.value.activation.code, 'Desk');
  return (await ask(d.port, '/xiaozhi/ota/', {headers: A})).value.websocket.token;
};

test('pack: a good pack, and null for a missing, short or false file', async t => {
  const d = folder(t), f = createFiles({dir: d}), p = path.join(d, 'lumos.pack');
  assert.equal(await f.pack(), null, 'missing');
  assert.equal(await createFiles({dir: path.join(d, 'nope')}).pack(), null, 'no folder');
  fs.writeFileSync(p, PACK);
  const a = await f.pack();
  assert.deepEqual({...a, file: path.resolve(a.file)}, {file: path.resolve(p), size: PACK.length, sha256: sha(PACK)});
  fs.writeFileSync(p, PACK.subarray(0, 47));
  assert.equal(await f.pack(), null, 'short');
  fs.writeFileSync(p, Buffer.concat([Buffer.from('LUMOS2\0\0', 'latin1'), PACK]));
  assert.equal(await f.pack(), null, 'other beginning');
  fs.rmSync(p);
  fs.mkdirSync(p);
  assert.equal(await f.pack(), null, 'a folder instead of a file');
});

test('program: the version out of the file, and null for the rest', async t => {
  const d = folder(t), f = createFiles({dir: d}), p = path.join(d, 'lumos.bin');
  assert.equal(await f.program(), null, 'missing');
  fs.writeFileSync(p, program());
  assert.deepEqual(await f.program(), {file: path.join(d, 'lumos.bin'), size: 40_000, version: '1.4.2'});
  fs.writeFileSync(p, program('2.6.1'));
  assert.equal((await f.program()).version, '2.6.1');
  fs.writeFileSync(p, program('2.6.1-dirty'));
  assert.equal(await f.program(), null, 'not numbers with points');
  fs.writeFileSync(p, program(''));
  assert.equal(await f.program(), null, 'no version');
  const b = program();
  b[0] = 0;
  fs.writeFileSync(p, b);
  assert.equal(await f.program(), null, 'no E9');
  const c = program();
  c[32] = 0;
  fs.writeFileSync(p, c);
  assert.equal(await f.program(), null, 'no 32 54 CD AB');
  fs.writeFileSync(p, program().subarray(0, 287));
  assert.equal(await f.program(), null, 'short');
});

test('the hash is calculated once and a file that changes gives null', async t => {
  const d = folder(t), p = path.join(d, 'lumos.pack');
  fs.writeFileSync(p, PACK);
  const f = createFiles({dir: d});
  const all = await Promise.all([f.pack(), f.pack(), f.pack()]);
  for (const x of all) assert.deepEqual(x, {file: p, size: PACK.length, sha256: sha(PACK)});
  // A file that changes while it is read: the stat afterwards differs.
  const g = createFiles({dir: d});
  const racing = g.pack();
  fs.writeFileSync(p, Buffer.concat([PACK, Buffer.from('late')]));
  const r = await racing;
  assert.equal(r === null || r.sha256 === sha(PACK) || r.sha256 === sha(Buffer.concat([PACK, Buffer.from('late')])), true);
  // Whatever the race gave, the next call sees the new file.
  assert.equal((await g.pack()).sha256, sha(Buffer.concat([PACK, Buffer.from('late')])));
});

test('the screen hears of the files and loads them over the gateway', async t => {
  const d = folder(t);
  const dd = await door(t, {gateway: {files: createFiles({dir: d})}});
  // Nothing on the disk yet: no lumos, no firmware from the files, 404.
  const first = await ask(dd.port, '/xiaozhi/ota/', {headers: A});
  assert.equal(first.value.lumos, undefined);
  assert.equal((await get(dd.port, '/lumos.pack')).status, 401, 'a key is needed');
  assert.equal((await get(dd.port, '/lumos.bin')).status, 404);
  fs.writeFileSync(path.join(d, 'lumos.pack'), PACK);
  fs.writeFileSync(path.join(d, 'lumos.bin'), program());
  const waiting = await ask(dd.port, '/xiaozhi/ota/', {headers: A});
  assert.equal(waiting.value.lumos, undefined, 'a waiting screen gets no animations');
  assert.deepEqual(waiting.value.firmware, {version: '1.4.2', url: `https://127.0.0.1:${dd.port}/lumos.bin`});
  await enter(dd);
  const known = await ask(dd.port, '/xiaozhi/ota/', {headers: A});
  assert.deepEqual(known.value.lumos, {url: `https://127.0.0.1:${dd.port}/lumos.pack`, size: PACK.length, sha256: sha(PACK)});
  const token = known.value.websocket.token; // the last report gives the key that is valid now
  const got = await get(dd.port, '/lumos.pack', {headers: {authorization: 'Bearer ' + token}});
  assert.equal(got.status, 200);
  assert.equal(got.headers['content-type'], 'application/octet-stream');
  assert.equal(Number(got.headers['content-length']), PACK.length);
  assert.equal(sha(got.body), sha(PACK));
  const bin = await get(dd.port, '/lumos.bin');
  assert.equal(bin.status, 200);
  assert.equal(sha(bin.body), sha(program()));
  // Only these two paths, exactly as they come.
  for (const p of ['/lumos.pack/', '/lumos', '/lumos.pack%00']) assert.equal((await get(dd.port, p, {headers: {authorization: 'Bearer ' + token}})).status, 404, p);
  // A wrong key is a failure for the guard.
  assert.equal((await get(dd.port, '/lumos.pack', {headers: {authorization: 'Bearer ' + 'f'.repeat(64)}})).status, 401);
  // The file gone: 404 again.
  fs.rmSync(path.join(d, 'lumos.pack'));
  assert.equal((await get(dd.port, '/lumos.pack', {headers: {authorization: 'Bearer ' + token}})).status, 404);
});

test('at most four files at the same time, the rest get 503', async t => {
  const d = folder(t);
  fs.writeFileSync(path.join(d, 'lumos.pack'), PACK);
  const dd = await door(t, {gateway: {files: createFiles({dir: d})}});
  const token = await enter(dd);
  const h = {authorization: 'Bearer ' + token};
  const slow = [];
  for (let i = 0; i < 6; i++) {
    slow.push(new Promise((ok, no) => {
      const r = https.request({host: '127.0.0.1', port: dd.port, path: '/lumos.pack', headers: h, ca, agent: false}, res => {
        res.pause();
        ok({status: res.statusCode, r});
      });
      r.on('error', () => {});
      r.end();
    }));
  }
  const all = await Promise.all(slow);
  assert.deepEqual(all.map(x => x.status).sort(), [200, 200, 200, 200, 503, 503]);
  for (const x of all) x.r.destroy();
  await wait(300);
  assert.equal((await get(dd.port, '/lumos.pack', {headers: h})).status, 200, 'the slots are free again');
});

test('a file that is locked for a moment is looked at again', async t => {
  const d = folder(t);
  fs.writeFileSync(path.join(d, 'lumos.pack'), PACK);
  fs.writeFileSync(path.join(d, 'lumos.bin'), program());
  const f = createFiles({dir: d}), real = fsp.open;
  let opens = 0, release = null;
  const gate = new Promise(r => { release = r; });
  // The first reading waits for the gate, so two calls are really at once.
  fsp.open = async () => { opens++; if (release) await gate; throw Object.assign(new Error('busy'), {code: 'EBUSY'}); };
  syncBuiltinESMExports();
  try {
    const p1 = f.pack();
    await wait(50);
    const p2 = f.pack();
    await wait(50);
    assert.equal(opens, 1, 'two calls at the same time share one reading');
    release();
    assert.equal(await p1, null, 'a locked file gives null');
    assert.equal(await p2, null);
    // After null the next call looks again instead of remembering it.
    opens = 0;
    fsp.open = async () => { opens++; throw Object.assign(new Error('busy'), {code: 'EBUSY'}); };
    syncBuiltinESMExports();
    assert.equal(await f.pack(), null);
    assert.equal(opens, 1, 'after null the next call looks again');
  } finally {
    fsp.open = real;
    syncBuiltinESMExports();
  }
  assert.equal((await f.pack())?.size, PACK.length, 'when the file is free again it is read');
  assert.equal((await f.program())?.version, '1.4.2');
});

test('a stuck download gives its place back', async t => {
  const d = folder(t);
  fs.writeFileSync(path.join(d, 'lumos.bin'), program('1.4.2', 30_000_000));
  const dd = await door(t, {gateway: {files: createFiles({dir: d}), sendMs: 400}});
  const stuck = [];
  for (let i = 0; i < 4; i++) {
    stuck.push(await new Promise((ok, no) => {
      const q = https.request({host: '127.0.0.1', port: dd.port, path: '/lumos.bin', ca, agent: false}, res => {
        res.on('error', () => {});
        res.pause(); // the screen stops reading
        ok(q);
      });
      q.on('error', () => {});
      q.end();
    }));
  }
  assert.equal((await get(dd.port, '/lumos.bin')).status, 503, 'four downloads take all places');
  await wait(1500);
  assert.equal((await get(dd.port, '/lumos.bin')).status, 200, 'a stuck download gives its place back');
  for (const q of stuck) q.destroy();
});

test('a screen that goes away in the middle does no harm', async t => {
  const lost = [], on = e => lost.push(e);
  process.on('unhandledRejection', on);
  process.on('uncaughtException', on);
  t.after(() => { process.off('unhandledRejection', on); process.off('uncaughtException', on); });
  const d = folder(t);
  fs.writeFileSync(path.join(d, 'lumos.pack'), Buffer.concat([PACK, PACK, PACK]));
  const dd = await door(t, {gateway: {files: createFiles({dir: d})}});
  const token = await enter(dd);
  const h = {authorization: 'Bearer ' + token};
  for (let i = 0; i < 5; i++) {
    await new Promise(ok => {
      const r = https.request({host: '127.0.0.1', port: dd.port, path: '/lumos.pack', headers: h, ca, agent: false}, res => {
        let n = 0;
        res.on('data', c => { n += c.length; if (n > 50_000) { r.destroy(); ok(); } });
        res.on('error', () => {});
      });
      r.on('error', () => ok());
      r.end();
    });
  }
  await wait(200);
  const ok = await get(dd.port, '/lumos.pack', {headers: h});
  assert.equal(ok.status, 200);
  assert.equal(sha(ok.body), sha(Buffer.concat([PACK, PACK, PACK])));
  assert.deepEqual(lost.map(e => e.message), []);
});
