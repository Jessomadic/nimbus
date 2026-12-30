// Lumos on the monitor of the PC: a screen like any other, only from this PC, and it shows him by the rules of the real one.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {WebSocket} from 'ws';
import {createMonitor, allowed, identity} from '../runtime/lumos-monitor/monitor.mjs';
import {readPack, createView, createFace, createLoud, eyeLight, fileFor} from '../runtime/lumos-monitor/face.js';
import {createGateway} from '../runtime/voice/gateway.js';
import {createScreens, createGuard} from '../runtime/voice/screens.js';

const CERTS = 'F:/Nimbus/data/projects/lumos-display/steps', wait = async (f, ms = 6000) => { for (const end = Date.now() + ms; Date.now() < end;) { const x = await f(); if (x) return x; await new Promise(r => setTimeout(r, 20)); } throw new Error('waited too long'); };
const pack = (name, n, {fps = 10, loop = false} = {}) => { const head = 16 + 32 + n * 16, b = Buffer.alloc(head + n * 4); b.write('LUMOS1', 0, 'latin1'); b.writeUInt16LE(466, 8); b.writeUInt16LE(1, 10); b.writeUInt32LE(n, 12); b.write(name, 16, 'latin1'); b.writeUInt16LE(fps, 36); b.writeUInt16LE(loop ? 1 : 0, 38); b.writeUInt32LE(0, 40); b.writeUInt32LE(n, 44); for (let i = 0; i < n; i++) { const o = 48 + i * 16; b.writeUInt32LE(head + i * 4, o); b.writeUInt32LE(4, o + 4); b.writeInt16LE(230 + i, o + 8); b.writeInt16LE(220, o + 10); b.writeUInt16LE(100, o + 12); } return b; };
const array = b => b.buffer.slice(b.byteOffset, b.byteOffset + b.length);

test('only the page of this program on this PC may open it or talk to him', () => {
  const ok = o => allowed({port: 8799, ...o});
  assert.ok(ok({host: '127.0.0.1:8799'})); assert.ok(ok({host: 'localhost:8799', origin: 'http://localhost:8799', needOrigin: true}));
  assert.equal(ok({host: '127.0.0.1:8799', origin: 'https://evil.example'}), false); assert.equal(ok({host: 'evil.example:8799'}), false, 'another name for this PC');
  assert.equal(ok({host: '127.0.0.1:8799', needOrigin: true}), false); assert.equal(ok({host: '127.0.0.1:8799', origin: 'http://127.0.0.1:8787', needOrigin: true}), false); assert.equal(ok({}), false);
});

test('an animation file is read, a broken one is refused', () => {
  const m = readPack(array(pack('ball', 3))).ball; assert.equal(m.fps, 10); assert.deepEqual(m.pictures.map(p => p.x), [230, 231, 232]);
  assert.throws(() => readPack(array(Buffer.alloc(100))), /not an animation/); assert.throws(() => readPack(array(pack('ball', 3).subarray(0, 100))), /broken|bounds/i);
});

test('he is what Nimbus says, and falls asleep after the minutes Nimbus says', () => {
  const v = createView(0); v.message({type: 'lumos', scene: 'wn', idle: 'idle_bored', dim_minutes: 10}, 0); assert.deepEqual([v.see(1).mood, v.see(1).base, v.see(1).scene], ['idle', 'idle_bored', 'wn']);
  assert.equal(v.see(9 * 60000).mood, 'idle'); assert.equal(v.see(10 * 60000).mood, 'asleep'); assert.equal(v.message({type: 'llm', emotion: 'ball'}, 10 * 60000), 'ball'); assert.equal(v.see(10 * 60000 + 1).mood, 'idle', 'a movement wakes him');
  v.message({type: 'llm', emotion: 'listening'}, 700000); assert.equal(v.see(700001).mood, 'listening'); v.message({type: 'llm', emotion: 'thinking'}, 700100); assert.equal(v.see(700101).mood, 'thinking');
  v.message({type: 'tts', state: 'start'}, 700200); v.message({type: 'llm', emotion: 'talking'}, 700201); assert.equal(v.see(700300).mood, 'talking'); v.message({type: 'llm', emotion: 'idle'}, 700400); assert.equal(v.see(700401).mood, 'talking', 'until the sound is over'); v.message({type: 'tts', state: 'stop'}, 700500); assert.equal(v.see(700501).mood, 'idle');
});

test('the movement comes in the light of the sky, else plain, else from the board', () => {
  const cards = new Set(['ball_wn', 'ball', 'happy_da']), own = {happy: {}, idle: {}}; assert.equal(fileFor('ball', 'wn', cards, own), 'card:ball_wn'); assert.equal(fileFor('ball', 'da', cards, own), 'card:ball'); assert.equal(fileFor('happy', 'wn', cards, own), 'own:happy'); assert.equal(fileFor('nothing', 'wn', cards, own), null);
});

test('a movement mixes in, runs once and gives him back; another light goes on where he is', () => {
  const clip = (id, base, n) => ({id, base, fps: 10, pictures: Array(n).fill({})}), f = createFace(); f.loop(clip('a_da', 'a', 20), 0); assert.equal(f.next(0).part, 1, 'the very first is there at once');
  assert.equal(f.next(1500).i, 15); f.loop(clip('a_wn', 'a', 20), 1500); let x = f.next(1600); assert.equal(x.i, 16); assert.equal(x.clip.id, 'a_wn'); assert.ok(x.part < 1 && x.from.clip.id === 'a_da');
  f.play(clip('b', 'b', 5), 3000); x = f.next(3000); assert.deepEqual([x.clip.id, x.i, x.part], ['b', 0, .25]); assert.equal(f.next(3450).i, 4); assert.equal(f.next(3500).clip.id, 'a_wn'); assert.equal(f.playing(), null);
  f.play(clip('b', 'b', 5), 5000); f.calm(5100); assert.equal(f.next(5101).clip.id, 'a_wn', 'while he listens nothing else is shown');
});

test('his eye shines with his voice and is untouched in silence', () => {
  const d = new Uint8ClampedArray(300 * 300 * 4).fill(60), before = d.slice(); eyeLight(d, 300, 300, 150, 150, 100, 0); assert.deepEqual(d, before); eyeLight(d, 300, 300, 150, 150, 100, 1); const at = (150 * 300 + 150) * 4; assert.ok(d[at + 2] > 200 && d[at + 2] > d[at]); assert.equal(d[0], 60, 'far away nothing changes');
  const l = createLoud(); assert.equal(l(new Float32Array(480)), 0); assert.ok(l(new Float32Array(480).fill(.3)) > .9);
});

test('it is a real screen for Nimbus: code, key, card, sound in both directions, and gone with the window', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumos-monitor-')), tls = {key: fs.readFileSync(path.join(CERTS, 'test-key.pem')), cert: fs.readFileSync(path.join(CERTS, 'test-cert.pem'))}; fs.mkdirSync(path.join(dir, 'voice/tls'), {recursive: true}); fs.mkdirSync(path.join(dir, 'voice/moves')); fs.writeFileSync(path.join(dir, 'voice/tls/cert.pem'), tls.cert); fs.writeFileSync(path.join(dir, 'voice/moves/ball.pack'), pack('ball', 3)); fs.writeFileSync(path.join(dir, 'voice/moves/moves.json'), '{}');
  const screens = createScreens({db: new DatabaseSync(':memory:')}), conns = [], got = [], sounds = [], g = createGateway({screens, guard: createGuard(), tls, host: '127.0.0.1', port: 0, onConnect: c => { conns.push(c); c.on('message', m => got.push(m)); c.on('sound', b => sounds.push(b)); }}); await g.start();
  const m = await createMonitor({dataDir: dir, port: 0, door: g.port(), log: {error() {}}, retryMs: 100}), base = '127.0.0.1:' + m.port(); t.after(async () => { await m.stop(); await g.stop(); fs.rmSync(dir, {recursive: true, force: true}); });
  await new Promise(r => setTimeout(r, 100)); assert.equal(conns.length, 0, 'without a window he is not connected'); assert.equal((await fetch(`http://${base}/voice/monitor.json`)).status, 404); assert.equal((await fetch(`http://${base}/move/..%2Fmonitor.pack`)).status, 404); assert.equal((await fetch(`http://${base}/move/ball.pack`)).status, 200);
  const stranger = new WebSocket(`ws://${base}/live`, {origin: 'https://evil.example'}), refused = await new Promise(ok => { stranger.on('error', () => ok(true)); stranger.on('open', () => ok(false)); }); assert.ok(refused);
  const seen = [], heard = [], page = new WebSocket(`ws://${base}/live`, {origin: 'http://' + base}); page.on('message', (d, bin) => bin ? heard.push(d) : seen.push(JSON.parse(d.toString())));
  const code = (await wait(() => seen.find(x => x.state === 'code'))).code; assert.match(code, /^\d{6}$/); assert.equal(conns.length, 0, 'not before the owner confirms'); screens.approve(code, 'Monitor');
  const on = await wait(() => seen.find(x => x.state === 'on')); assert.deepEqual(on.cards, ['ball']); await wait(() => got.find(x => x.card?.moves?.includes('ball')));
  conns[0].send({type: 'llm', emotion: 'ball'}); const e = await wait(() => seen.find(x => x.emotion === 'ball')); assert.equal(e.session_id, undefined);
  page.send(JSON.stringify({type: 'listen', state: 'start'})); page.send(JSON.stringify({type: 'lumos', card: {state: 'none'}})); page.send(Buffer.alloc(1920)); page.send(Buffer.alloc(7)); await wait(() => sounds.length); await wait(() => got.find(x => x.type === 'listen' && x.state === 'start')); assert.equal(sounds.length, 1, 'only whole pieces'); assert.ok(!got.some(x => x.card?.state === 'none'), 'the page can only listen and stop');
  const o = await import('libopus-wasm'), enc = await o.createEncoder({sampleRate: 24000, channels: 1, frameSize: 1440, application: o.Application.Voip}); conns[0].sound(enc.encode(new Int16Array(1440).fill(500))); assert.equal((await wait(() => heard[0])).length, 2880);
  let gone = false; conns[0].on('close', () => { gone = true; }); page.close(); await wait(() => gone); assert.equal(m.status().state, 'off');
  assert.deepEqual(identity(path.join(dir, 'voice/monitor.json')), identity(path.join(dir, 'voice/monitor.json')), 'it stays the same screen');
});

test('the ways of the real screen: out by the next exit, through the resting pose, in to the next one, nothing fades', async () => {
  const {createFace, after, readPack} = await import('../runtime/lumos-monitor/face.js'), ways = {in: 7, out: 10, every: 8, moving: false}, clip = (id, n, w = ways, loop = true) => ({id, base: id, fps: 24, loop, pictures: Array(n).fill(0), ways: w}), idle = clip('idle', 192), hear = clip('listening', 72), happy = clip('happy', 48, {in: 0, out: 0, every: 0}, false); let bad = 0, changes = 0;
  for (let seed = 1; seed < 60; seed++) { let r = seed; const dice = () => (r = r * 16807 % 2147483647) / 2147483647, f = createFace(); let t = 0, was = null, goal = idle; f.loop(idle, 0);
    for (let k = 0; k < 900; k++) { t += 12 + dice() * 25; if (dice() < .02) { if (dice() < .35) f.play(happy, t); else goal = goal === idle ? hear : idle; } f.loop(goal, t); const s = f.next(t); if (s.part < 1 && was && s.clip !== happy) bad++;
      if (was && was.clip === s.clip && !(s.clip === happy && s.i === 0) && s.i !== was.i && s.i !== after(s.clip, was.i) && !(was.i < s.clip.pictures.length && s.i >= s.clip.pictures.length + 7 && (s.i - s.clip.pictures.length - 7) % 10 === 0 && was.i === (s.i - s.clip.pictures.length - 7) / 10 * 8)) { if (!(s.i > was.i && s.i - was.i < 3) && !(was.clip.loop && was.i >= was.clip.pictures.length + 16 && s.i === was.clip.pictures.length)) bad++; }
      if (was && was.clip !== s.clip) { changes++; const n = was.clip.pictures.length; if (was.clip.loop ? (was.i - n - 7) % 10 < 8 || was.i < n + 7 : was.i < n - 2) bad++; if (s.clip.loop ? s.i !== s.clip.pictures.length : s.i !== 0) bad++; } was = s; } }
  assert.ok(changes > 300, String(changes)); assert.equal(bad, 0);
  const b = new ArrayBuffer(16 + 32 + 4 * 16 + 16), v = new DataView(b); [...'LUMOS1'].forEach((c, i) => v.setUint8(i, c.charCodeAt(0))); v.setUint16(10, 1, true); v.setUint32(12, 4, true); v.setUint8(16, 97); v.setUint16(36, 24, true); v.setUint16(38, 1 | 1 << 1 | 1 << 5 | 2 << 9 | 1 << 14, true); v.setUint32(44, 2, true); const m = readPack(b).a; assert.equal(m.loop, true); assert.deepEqual(m.ways, {in: 1, out: 1, every: 2, moving: true}); assert.equal(m.pictures.length, 2); assert.equal(m.all.length, 4);
});
