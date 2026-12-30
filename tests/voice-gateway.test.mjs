// Own tests of the door for the screens (step 10). Real TLS and WebSocket on this computer.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import https from 'node:https';
import {createRequire} from 'node:module';
import {DatabaseSync} from 'node:sqlite';
import {createGateway, isHome} from '../runtime/voice/gateway.js';
import {createScreens, createGuard} from '../runtime/voice/screens.js';
import {createMoves} from '../runtime/voice/moves.js';

const require = createRequire(import.meta.url);
const WebSocket = require('ws');
const HERE = 'F:/Nimbus/data/projects/lumos-display/steps/';
const tls = {key: fs.readFileSync(HERE + 'test-key.pem'), cert: fs.readFileSync(HERE + 'test-cert.pem')};
const ca = tls.cert;
const wait = ms => new Promise(r => setTimeout(r, ms));
const A = {'device-id': 'aa:bb:cc:dd:ee:02', 'client-id': 'client-secret-number-two'};
const hello = {type: 'hello', version: 1, transport: 'websocket', features: {mcp: true}, audio_params: {format: 'opus', sample_rate: 16000, channels: 1, frame_duration: 60}};

async function door(t, o = {}) {
  const screens = createScreens({db: new DatabaseSync(':memory:')}), guard = createGuard(), seen = [];
  const g = createGateway({screens, guard, tls, host: '127.0.0.1', port: 0, onConnect: c => seen.push(c), ...o.gateway});
  await g.start();
  t.after(() => g.stop());
  return {screens, guard, seen, g, port: g.port()};
}

const ask = (port, path, {method = 'POST', headers = {}, body = ''} = {}) => new Promise((ok, no) => {
  const r = https.request({host: '127.0.0.1', port, path, method, headers: {...headers, ...(body ? {'content-length': Buffer.byteLength(body)} : {})}, ca, agent: false}, res => {
    let s = '';
    res.on('data', d => s += d).on('end', () => { let v = null; try { v = JSON.parse(s); } catch {} ok({status: res.statusCode, value: v, headers: res.headers}); });
  });
  r.on('error', no);
  r.end(body);
});

const connect = (port, key, o = {}) => {
  const w = new WebSocket(`wss://127.0.0.1:${port}${o.path || '/voice'}`, {ca, headers: key ? {authorization: 'Bearer ' + key} : {}, ...o});
  w.got = [];
  w.on('message', (d, bin) => w.got.push(bin ? d : JSON.parse(d)));
  w.opened = new Promise((ok, no) => {
    w.on('open', ok);
    w.on('unexpected-response', (q, r) => { no(Object.assign(new Error('refused'), {status: r.statusCode})); q.destroy(); });
    w.on('error', no);
  });
  w.opened.catch(() => {});
  w.gone = new Promise(r => w.on('close', code => r(code)));
  return w;
};

const ready = async (d, key) => { const w = connect(d.port, key); await w.opened; w.send(JSON.stringify(hello)); for (let i = 0; i < 100 && !w.got.length; i++) await wait(10); return w; };
const enter = async d => { const w = await ask(d.port, '/xiaozhi/ota/', {headers: A}); d.screens.approve(w.value.activation.code, 'Desk'); return (await ask(d.port, '/xiaozhi/ota/', {headers: A})).value.websocket.token; };

test('isHome knows the home network', () => {
  for (const a of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.1', '192.168.1.50', '::1', 'fe80::1', 'fd12::1', 'fc00::5', '::ffff:192.168.1.5']) assert.equal(isHome(a), true, a);
  for (const a of ['8.8.8.8', '172.32.0.1', '172.15.0.1', '192.169.0.1', '100.64.0.1', '2600::1', '11.0.0.1', '::ffff:8.8.8.8', '', undefined, '1922.168.1.1', '10.evil.com']) assert.equal(isHome(a), false, String(a));
});

test('a screen reports: code, confirmation, address and key', async t => {
  const d = await door(t);
  const w = await ask(d.port, '/xiaozhi/ota/', {headers: A, body: JSON.stringify({application: {version: '2.6.1'}})});
  assert.equal(w.status, 200);
  assert.match(w.value.activation.code, /^\d{6}$/);
  assert.equal(w.value.activation.message, 'Confirm in Nimbus: ' + w.value.activation.code);
  assert.equal(w.value.activation.timeout_ms, 30000);
  assert.equal(w.value.websocket, undefined);
  assert.ok(Math.abs(w.value.server_time.timestamp - Date.now()) < 5000);
  assert.equal(w.value.server_time.timezone_offset, -new Date().getTimezoneOffset());
  assert.equal(w.value.firmware.version, '2.6.1');
  assert.equal(w.headers['cache-control'], 'no-store');
  d.screens.approve(w.value.activation.code, 'Desk');
  const k = await ask(d.port, '/xiaozhi/ota', {headers: A, body: '{broken'});
  assert.equal(k.status, 200);
  assert.equal(k.value.websocket.url, `wss://127.0.0.1:${d.port}/voice`);
  assert.equal(k.value.websocket.version, 1);
  assert.ok(d.screens.open(k.value.websocket.token));
  assert.equal(k.value.activation, undefined);
  assert.equal((await ask(d.port, '/xiaozhi/ota/', {method: 'GET', headers: A})).status, 200);
  assert.equal((await ask(d.port, '/')).status, 404);
  assert.equal((await ask(d.port, '/xiaozhi/ota/', {headers: A, body: 'x'.repeat(20000)}).catch(() => ({status: 413}))).status, 413);
  assert.equal((await ask(d.port, '/xiaozhi/ota/', {})).status, 400);
});

test('guessing is stopped', async t => {
  const d = await door(t);
  for (let i = 0; i < 5; i++) await assert.rejects(connect(d.port, 'f'.repeat(64)).opened, e => e.status === 401);
  await assert.rejects(connect(d.port, 'f'.repeat(64)).opened, e => e.status === 429);
  assert.equal((await ask(d.port, '/xiaozhi/ota/', {headers: A})).status, 429);
});

test('connect, greet, messages and sound in both directions', async t => {
  const d = await door(t), key = await enter(d);
  await assert.rejects(connect(d.port, null).opened, e => e.status === 401);
  await assert.rejects(connect(d.port, key, {path: '/other'}).opened, e => [400, 404].includes(e.status));
  const w = await ready(d, key), h = w.got[0];
  assert.equal(h.type, 'hello');
  assert.equal(h.transport, 'websocket');
  assert.match(h.session_id, /^[0-9a-f]{16}$/);
  assert.deepEqual(h.audio_params, {format: 'opus', sample_rate: 24000, channels: 1, frame_duration: 60});
  assert.equal(d.seen.length, 1);
  const c = d.seen[0], messages = [], sounds = [];
  assert.equal(c.screen.name, 'Desk');
  assert.equal(c.sessionId, h.session_id);
  c.on('message', m => { messages.push(m); if (m.type === 'boom') throw new Error('listener broke'); });
  c.on('sound', b => sounds.push(b));
  let closed = 0;
  c.on('close', () => closed++);
  for (const m of ['{"type":"listen","state":"start"}', 'not json', '5', 'null', '{"no":1}', '{"type":7}', '{"type":"boom"}', '{"type":"abort"}']) w.send(m);
  w.send(Buffer.from([1, 2, 3]));
  await wait(150);
  assert.deepEqual(messages.map(m => m.type), ['listen', 'boom', 'abort']);
  assert.ok(Buffer.isBuffer(sounds[0]));
  assert.deepEqual([...sounds[0]], [1, 2, 3]);
  c.send({type: 'tts', state: 'start'});
  c.sound(Buffer.from([7, 8]));
  await wait(100);
  assert.deepEqual(w.got[1], {type: 'tts', state: 'start', session_id: h.session_id});
  assert.deepEqual([...w.got[2]], [7, 8]);
  w.close();
  await wait(100);
  assert.equal(closed, 1);
  c.send({type: 'x'}); // after the end: nothing happens
  c.sound(Buffer.from([1]));
  c.close();
});

test('one connection per screen; strange beginnings are closed', async t => {
  const d = await door(t, {gateway: {helloMs: 250}}), key = await enter(d);
  const one = await ready(d, key), two = await ready(d, key);
  assert.equal(await one.gone, 4000);
  assert.equal(two.readyState, 1);
  two.close();
  for (const [first, code] of [[JSON.stringify({type: 'listen'}), 4001], [JSON.stringify({...hello, audio_params: {...hello.audio_params, format: 'pcm'}}), 4001], [Buffer.from([1]), 4001], [null, 4002]]) {
    const w = connect(d.port, key);
    await w.opened;
    if (first) w.send(first);
    assert.equal(await w.gone, code, String(first).slice(0, 40));
  }
  assert.equal(d.seen.length, 2);
});

test('a device that behaves badly does not end the gateway', async t => {
  const net = require('net'), tlsSock = require('tls');
  const d = await door(t), key = await enter(d);
  // 1. A message above 64 KB and a broken frame close only this connection.
  const big = connect(d.port, key); await big.opened;
  big.send(Buffer.alloc(200000));
  assert.ok(await Promise.race([big.gone, wait(2000).then(() => 'still open')]) !== 'still open', 'the 200 KB message ends the connection');
  const broken = connect(d.port, key); await broken.opened;
  broken._socket.write(Buffer.from([0xff, 0xff, 0xff, 0xff, 0x00, 0x01]));
  assert.ok(await Promise.race([broken.gone, wait(2000).then(() => 'still open')]) !== 'still open', 'the broken frame ends the connection');
  // 2. A connection that is reset while it asks for /voice, and a report that breaks off.
  const reset = (text, after) => new Promise(done => {
    const plain = net.connect(d.port, '127.0.0.1');
    const s = tlsSock.connect({socket: plain, ca, servername: 'localhost'}, async () => {
      s.write(text); await wait(40); plain.resetAndDestroy(); await wait(40); done();
    });
    plain.on('error', done); s.on('error', done);
  });
  await reset('GET /voice HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n');
  await reset(`POST /xiaozhi/ota/ HTTP/1.1\r\nHost: x\r\nDevice-Id: aa:bb:cc:dd:ee:77\r\nClient-Id: client-secret-number-77\r\nContent-Length: 5000\r\n\r\n{"half":`);
  await new Promise(done => { const s = net.connect(d.port, '127.0.0.1', () => { s.write('GET / HTTP/1.1\r\n\r\n'); setTimeout(() => { s.destroy(); done(); }, 60); }); s.on('error', done); });
  // The gateway still works after all of that.
  const w = await ready(d, key);
  assert.equal(w.readyState, 1, 'the gateway lives');
  w.close();
});

test('errors inside Nimbus stay with this one connection', async t => {
  const screens = createScreens({db: new DatabaseSync(':memory:')});
  const real = screens.contact.bind(screens);
  const wrapped = {...screens, open: k => screens.open(k), contact: x => { if (x.deviceId === 'boom:boom') throw new Error('database is locked'); return real(x); }};
  let throwing = false;
  const g = createGateway({screens: wrapped, guard: createGuard(), tls, host: '127.0.0.1', port: 0,
    onConnect: c => { c.on('message', m => { if (m.type === 'throw-next') throwing = true; }); if (throwing) { throwing = false; throw new Error('no session'); } }});
  await g.start();
  t.after(() => g.stop());
  // 3. An error of the database: 500, and the gateway lives.
  assert.equal((await ask(g.port(), '/xiaozhi/ota/', {headers: {'device-id': 'boom:boom', 'client-id': 'client-secret-number-88'}})).status, 500);
  // 4. onConnect throws: this connection closes with 1011, the next one still works.
  const first = await ask(g.port(), '/xiaozhi/ota/', {headers: A});
  screens.approve(first.value.activation.code, 'Desk');
  const key = (await ask(g.port(), '/xiaozhi/ota/', {headers: A})).value.websocket.token;
  const w = connect(g.port(), key); await w.opened;
  w.send(JSON.stringify(hello));
  await wait(60);
  w.send(JSON.stringify({type: 'throw-next'})); // the next onConnect will throw
  await wait(60);
  w.terminate();
  const x = connect(g.port(), key); await x.opened;
  x.send(JSON.stringify(hello)); // onConnect throws for this one
  assert.equal(await Promise.race([x.gone, wait(2000).then(() => 'still open')]), 1011, 'onConnect threw: closed with 1011');
  const y = connect(g.port(), key); await y.opened;
  y.send(JSON.stringify(hello));
  await wait(100);
  assert.equal(y.readyState, 1, 'the next connection still works');
  y.close();
});

test('hello with the wrong audio is closed with 4001', async t => {
  const d = await door(t), key = await enter(d);
  for (const audio of [{sample_rate: 48000}, {channels: 2}]) {
    const w = connect(d.port, key); await w.opened;
    w.send(JSON.stringify({...hello, audio_params: {...hello.audio_params, ...audio}}));
    assert.equal(await Promise.race([w.gone, wait(1500).then(() => 'still open')]), 4001, JSON.stringify(audio));
  }
});

test('a silent connection is ended', async t => {
  const d = await door(t, {gateway: {pingMs: 80}}), key = await enter(d);
  const good = await ready(d, key);
  await wait(400);
  assert.equal(good.readyState, 1, 'a screen that answers stays');
  good.close();
  const w = connect(d.port, key, {autoPong: false});
  await w.opened;
  w.send(JSON.stringify(hello));
  const code = await Promise.race([w.gone, wait(1500).then(() => 'still there')]);
  assert.notEqual(code, 'still there');
});

// Step 37: the key is looked at again with the hello, drop(), separate
// download counters, at most 16 connections of one address, the address in
// the report.
test('the key is looked at again with the hello (step 37)', async t => {
  const d = await door(t), key = await enter(d);
  const w = connect(d.port, key); await w.opened;
  d.screens.remove(d.screens.list()[0].id); // the key is not valid any more
  w.send(JSON.stringify(hello));
  assert.equal(await Promise.race([w.gone, wait(1500).then(() => 'still open')]), 4003, 'ended with 4003');
  assert.equal(w.got.length, 0, 'no answer to the hello');
  assert.equal(d.seen.length, 0, 'no onConnect');
});

test('drop ends the connections of one screen (step 37)', async t => {
  const d = await door(t), key = await enter(d);
  const greeted = await ready(d, key);
  const quiet = connect(d.port, key); await quiet.opened; // no hello yet
  d.g.drop(d.screens.list()[0].id);
  assert.equal(await greeted.gone, 4000, 'the greeted one gets the polite end');
  assert.ok(await Promise.race([quiet.gone, wait(1500).then(() => 'still open')]) !== 'still open', 'the quiet one is terminated at once');
});

test('slow downloads of one kind do not hold up the other (step 37)', async t => {
  const os = require('os'), path = require('path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumos-gate-'));
  fs.writeFileSync(dir + '/big', Buffer.alloc(40e6));
  fs.writeFileSync(dir + '/small', 'pack');
  const screen = {id: 1, name: 'Desk', settings: {}};
  const g = createGateway({screens: {open: k => (k === 'good' ? screen : null), contact: () => ({state: 'refused'})},
    guard: {allowed: () => true, failed() {}, passed() {}}, tls, host: '127.0.0.1', port: 0,
    files: {program: async () => ({file: dir + '/big', size: 40e6, version: '9.9.9'}), pack: async () => ({file: dir + '/small', size: 4, sha256: 'x'})}});
  await g.start();
  const held = [];
  t.after(async () => { for (const s of held) s.destroy(); await g.stop(); fs.rmSync(dir, {recursive: true, force: true}); });
  const get = (p, headers = {}, slow) => new Promise((ok, no) => {
    const r = https.get({host: '127.0.0.1', port: g.port(), path: p, ca, agent: false, headers}, res => {
      held.push(res.socket);
      if (slow) { res.pause(); return ok(res.statusCode); }
      res.resume().on('end', () => ok(res.statusCode));
    });
    r.on('error', no);
  });
  for (let i = 0; i < 4; i++) assert.equal(await get('/lumos.bin', {}, true), 200);
  assert.equal(await get('/lumos.bin'), 503, 'a fifth of the same kind waits');
  assert.equal(await get('/lumos.pack', {authorization: 'Bearer good'}), 200, 'the other kind still goes');
});

test('at most 16 connections of one address (step 37)', async t => {
  const d = await door(t), tlsSock = require('tls'), held = [];
  const one = () => new Promise(r => {
    const s = tlsSock.connect({host: '127.0.0.1', port: d.port, ca, checkServerIdentity: () => undefined});
    s.dead = false;
    s.on('error', () => {});
    s.on('close', () => { s.dead = true; r(s); });
    s.on('secureConnect', () => r(s));
    held.push(s);
  });
  const all = [];
  for (let i = 0; i < 16; i++) all.push(await one());
  await wait(200);
  assert.equal(all.filter(s => s.dead).length, 0, '16 are allowed');
  const more = await one();
  await wait(200);
  assert.ok(more.dead, 'the 17th is destroyed');
  all[0].destroy();
  await wait(200);
  const again = await one();
  await wait(200);
  assert.ok(!again.dead, 'a place that is free again is given');
});

test('the gateway names the address of the report (step 37)', async t => {
  let seen;
  const screens = createScreens({db: new DatabaseSync(':memory:')});
  const g = createGateway({screens: {...screens, contact: x => { seen = x; return {state: 'refused'}; }}, guard: createGuard(), tls, host: '127.0.0.1', port: 0});
  await g.start();
  t.after(() => g.stop());
  await ask(g.port(), '/xiaozhi/ota/', {headers: A});
  assert.equal(seen?.address, '127.0.0.1');
});

// Step 51: the screen loads the movements. Real TLS on this computer.
const nOs = require('os'), nPath = require('path'), nCrypto = require('crypto');
const sha = b => nCrypto.createHash('sha256').update(b).digest('hex');
// A valid movement pack: LUMOS1 head, one picture count, the inner name, and pictures.
const film = (name, n = 3, seed = 1) => {
  const pics = Array.from({length: n}, (_, i) => Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(300 + i * 7, seed + i), Buffer.from([0xff, 0xd9])]));
  const head = Buffer.alloc(48 + n * 16);
  head.write('LUMOS1', 0, 'latin1');
  head.writeUInt16LE(466, 8); head.writeUInt16LE(1, 10); head.writeUInt32LE(n, 12);
  head.write(name, 16, 19, 'latin1'); head.writeUInt16LE(15, 36); head.writeUInt32LE(n, 44);
  let at = head.length;
  pics.forEach((p, i) => { head.writeUInt32LE(at, 48 + i * 16); head.writeUInt32LE(p.length, 52 + i * 16); at += p.length; });
  return Buffer.concat([head, ...pics]);
};
const get = (port, where, {headers = {}} = {}) => new Promise((ok, no) => {
  const r = https.request({host: '127.0.0.1', port, path: where, headers, ca, agent: false}, res => {
    const parts = [];
    res.on('data', d => parts.push(d)).on('end', () => ok({status: res.statusCode, body: Buffer.concat(parts), headers: res.headers}));
  });
  r.on('error', no);
  r.end();
});
const folder = t => { const d = fs.mkdtempSync(nPath.join(nOs.tmpdir(), 'lumos-gate-moves-')); t.after(() => fs.rmSync(d, {recursive: true, force: true, maxRetries: 5, retryDelay: 100})); return d; };
const movesDoor = async (t, dir) => {
  const d = await door(t, {gateway: {moves: createMoves({dir})}});
  const key = await enter(d);
  return {...d, h: {headers: {authorization: 'Bearer ' + key}}};
};

test('the list and the files, only with a key (step 51)', async t => {
  const dir = folder(t);
  const wave = film('wave', 400), night = film('good_night', 5, 9);
  fs.writeFileSync(nPath.join(dir, 'wave.pack'), wave);
  fs.writeFileSync(nPath.join(dir, 'good_night.pack'), night);
  fs.writeFileSync(nPath.join(dir, 'moves.json'), '{"wave":"he says hello"}');
  const x = await movesDoor(t, dir);
  const l = await get(x.port, '/moves.json', x.h);
  assert.equal(l.status, 200);
  assert.deepEqual(JSON.parse(l.body), {moves: [{name: 'good_night', size: night.length, sha256: sha(night)}, {name: 'wave', size: wave.length, sha256: sha(wave)}]}, 'nothing else, above all no path of this PC');
  const f = await get(x.port, '/moves/wave.pack', x.h);
  assert.equal(f.status, 200);
  assert.equal(Number(f.headers['content-length']), wave.length);
  assert.equal(f.headers['content-type'], 'application/octet-stream');
  assert.equal(sha(f.body), sha(wave));
  for (const p of ['/moves.json', '/moves/wave.pack', '/moves/none.pack']) assert.equal((await get(x.port, p)).status, 401, p);
  for (const p of ['/moves/none.pack', '/moves/Wave.pack', '/moves/..%2fmoves.pack', '/moves/../moves/wave.pack.pack', '/moves/.pack', '/moves/a/wave.pack', '/moves/moves.json', '/moves/']) assert.equal((await get(x.port, p, x.h)).status, 404, p);
  assert.equal((await ask(x.port, '/moves.json', {method: 'POST', headers: x.h.headers})).status, 404);
});

test('guessing keys is stopped here too (step 51)', async t => {
  const dir = folder(t);
  fs.writeFileSync(nPath.join(dir, 'wave.pack'), film('wave'));
  const x = await movesDoor(t, dir);
  for (let i = 0; i < 5; i++) assert.equal((await get(x.port, '/moves.json', {headers: {authorization: 'Bearer ' + 'f'.repeat(64)}})).status, 401);
  assert.equal((await get(x.port, '/moves.json', x.h)).status, 429);
});

test('without movements the door is as before (step 51)', async t => {
  const d = await door(t), key = await enter(d), h = {headers: {authorization: 'Bearer ' + key}};
  assert.equal((await get(d.port, '/moves.json', h)).status, 404);
  assert.equal((await get(d.port, '/moves/wave.pack', h)).status, 404);
  const e = await movesDoor(t, nPath.join(folder(t), 'none'));
  assert.deepEqual(JSON.parse((await get(e.port, '/moves.json', e.h)).body), {moves: []});
});

test('at most four movements at a time, and a broken off download frees its place (step 51)', async t => {
  const dir = folder(t);
  fs.writeFileSync(nPath.join(dir, 'big.pack'), film('big', 1200));
  fs.writeFileSync(nPath.join(dir, 'wave.pack'), film('wave', 40));
  const x = await movesDoor(t, dir);
  const slow = [];
  for (let i = 0; i < 6; i++) slow.push(new Promise(ok => {
    const r = https.request({host: '127.0.0.1', port: x.port, path: '/moves/big.pack', headers: x.h.headers, ca, agent: false}, res => { res.pause(); ok({status: res.statusCode, r}); });
    r.on('error', () => {});
    r.end();
  }));
  const all = await Promise.all(slow);
  assert.deepEqual(all.map(a => a.status).sort(), [200, 200, 200, 200, 503, 503]);
  all.forEach(a => a.r.destroy());
  let last;
  for (let i = 0; i < 50; i++) { last = await get(x.port, '/moves/wave.pack', x.h); if (last.status === 200) break; await wait(50); }
  assert.equal(last.status, 200);
});

test('the movements have their own counter (step 51)', async t => {
  const dir = folder(t);
  fs.writeFileSync(nPath.join(dir, 'big.pack'), film('big', 1200));
  fs.writeFileSync(nPath.join(dir, 'lumos.pack'), Buffer.alloc(400000)); // big enough that a paused client really holds the place
  const d = await door(t, {gateway: {moves: createMoves({dir}), files: {program: async () => null, pack: async () => ({file: nPath.join(dir, 'lumos.pack'), size: 400000, sha256: 'x'})}}});
  const key = await enter(d), h = {headers: {authorization: 'Bearer ' + key}};
  const held = [];
  t.after(() => { for (const s of held) s.destroy(); });
  const pauseGet = (where, headers) => new Promise(ok => {
    const r = https.request({host: '127.0.0.1', port: d.port, path: where, headers, ca, agent: false}, res => { held.push(res.socket); res.pause(); ok(res.statusCode); });
    r.on('error', () => {});
    r.end();
  });
  for (let i = 0; i < 4; i++) assert.equal(await pauseGet('/moves/big.pack', h.headers), 200);
  assert.equal(await pauseGet('/moves/big.pack', h.headers), 503, 'the movements are full');
  assert.equal(await pauseGet('/lumos.pack', h.headers), 200, 'the pack has its own counter');
  held.splice(0).forEach(s => s.destroy());
  let free = false;
  for (let i = 0; i < 50 && !free; i++) { free = (await get(d.port, '/moves/big.pack', h)).status === 200; if (!free) await wait(50); }
  assert.ok(free, 'a movement place is free again');
  for (let i = 0; i < 4; i++) assert.equal(await pauseGet('/lumos.pack', h.headers), 200);
  assert.equal(await pauseGet('/lumos.pack', h.headers), 503);
  assert.equal(await pauseGet('/moves/big.pack', h.headers), 200, 'a movement still goes');
});

test('a conversation ends the download of this screen at once, and the next one goes through', async t => {
  const dir = folder(t); fs.writeFileSync(nPath.join(dir, 'big.pack'), film('big', 1200));
  const d = await door(t, {gateway: {moves: createMoves({dir})}}), key = await enter(d), h = {headers: {authorization: 'Bearer ' + key}};
  const w = await ready(d, key), size = fs.statSync(nPath.join(dir, 'big.pack')).size; assert.equal((await get(d.port, '/moves/big.pack', h)).status, 503, 'the connection for a conversation has just come'); await wait(3100);
  const load = () => new Promise(ok => { const o = {bytes: 0}; const r = https.request({host: '127.0.0.1', port: d.port, path: '/moves/big.pack', headers: h.headers, ca, agent: false}, res => { o.gone = new Promise(end => res.on('close', () => end(res.complete))); res.on('error', () => {}); res.once('data', b => { o.bytes += b.length; res.pause(); o.res = res; ok(o); }); }); r.on('error', () => {}); r.end(); });
  const begins = {'his first sound': () => d.seen.at(-1).send({type: 'tts', state: 'start'}), 'the word that wakes him': () => w.send(JSON.stringify({type: 'listen', state: 'detect', text: 'Lumos'}))};
  for (const [what, begin] of Object.entries(begins)) {
    const o = await load(); d.seen.at(-1).send({type: 'llm', emotion: 'happy'}); w.send(JSON.stringify({type: 'listen', state: 'stop'})); await wait(80); assert.equal(o.res.destroyed, false, 'other messages end nothing');
    begin(); assert.equal((await get(d.port, '/moves/big.pack', h)).status, 503, 'and none begins while he talks'); await wait(150); o.res.on('data', b => { o.bytes += b.length; }); o.res.resume(); assert.equal(await Promise.race([o.gone, wait(2000).then(() => 'still there')]), false, what); assert.ok(o.bytes < size, 'not whole');
    await wait(2000); d.seen.at(-1).sound(Buffer.from([1])); await wait(1500); assert.equal((await get(d.port, '/moves/big.pack', h)).status, 503, 'his voice still goes on'); await wait(1700);
  }
  assert.equal((await get(d.port, '/moves/big.pack', h)).body.length, size); assert.equal(w.readyState, WebSocket.OPEN); w.close();
});

test('an interrupted download goes on with the rest', async t => {
  const dir = folder(t); fs.writeFileSync(nPath.join(dir, 'big.pack'), film('big', 300)); const x = await movesDoor(t, dir), all = fs.readFileSync(nPath.join(dir, 'big.pack')), ask2 = range => get(x.port, '/moves/big.pack', {headers: {...x.h.headers, range}});
  const r = await ask2('bytes=4096-'); assert.equal(r.status, 206); assert.equal(r.headers['content-range'], `bytes 4096-${all.length - 1}/${all.length}`); assert.ok(r.body.equals(all.subarray(4096)));
  for (const odd of ['bytes=0-', 'bytes=' + all.length + '-', 'bytes=5-9', 'bytes=-5', 'lines=3-', 'bytes=99999999999999-']) { const o = await ask2(odd); assert.equal(o.status, 200, odd); assert.equal(o.body.length, all.length); }
});
