// Own tests of the door for the screens (step 10). Real TLS and WebSocket on this computer.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import https from 'node:https';
import {createRequire} from 'node:module';
import {DatabaseSync} from 'node:sqlite';
import {createGateway, isHome} from '../runtime/voice/gateway.js';
import {createScreens, createGuard} from '../runtime/voice/screens.js';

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
