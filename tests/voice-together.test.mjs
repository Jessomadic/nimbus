// Step 17: the voice put together, tested as a whole. The real TLS gateway, the
// real Opus codec and the real session run; models, speech service and Lumos belong to the test.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import dgram from 'node:dgram';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {createVoice} from '../runtime/voice/index.js';
import {VOICE_DEFAULTS, validateVoice} from '../runtime/voice-config.js';
import {movesNote} from '../runtime/voice/words.js'; // step 53
import {defaults, validateConfig} from '../runtime/config.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STEPS = 'F:/Nimbus/data/projects/lumos-display/steps/';
const req = createRequire(ROOT + '/package.json');
const WebSocket = req('ws');
const opus = await import(pathToFileURL(ROOT + '/node_modules/libopus-wasm/dist/index.js'));
const ca = fs.readFileSync(STEPS + 'test-cert.pem');
const wait = ms => new Promise(r => setTimeout(r, ms));

// A voice with everything the test decides: what is heard, what is said, what is asked.
const make = async (o = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumos-together-'));
  fs.mkdirSync(dir + '/voice/tls', {recursive: true});
  if (!o.noCert) {
    fs.copyFileSync(STEPS + 'test-cert.pem', dir + '/voice/tls/cert.pem');
    fs.copyFileSync(STEPS + 'test-key.pem', dir + '/voice/tls/key.pem');
  }
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE bots(id INTEGER PRIMARY KEY, model_waterfall TEXT); INSERT INTO bots VALUES(7, '" + (o.waterfall || '["sol","local"]') + "')");
  // Step 18c: Windows sometimes reserves ports (bind EACCES) and hands them out in
  // blocks of 100 or more. Choose a random port between 20000 and 48000 on which
  // TCP and UDP (0.0.0.0) can both be opened, at most 200 tries, then throw.
  const port = await (async () => {
    for (let i = 0; i < 200; i++) {
      const p = 20000 + Math.floor(Math.random() * 28001);
      const ok = await new Promise(r => {
        const s = https.createServer().listen(p, '127.0.0.1', () => {
          s.close(() => {
            const u = dgram.createSocket('udp4');
            u.once('error', () => { try { u.close(); } catch { /* not open */ } r(false); });
            u.bind(p, '0.0.0.0', () => u.close(() => r(true)));
          });
        });
        s.on('error', () => r(false));
      });
      if (ok) return p;
    }
    throw new Error('no free port between 20000 and 48000 after 200 tries');
  })();
  const log = [], heard = [], sent = [], asked = [], said = [], told = [], texts = [...(o.texts || [])]; // step 42: told = the reports
  const conf = {voice: {...VOICE_DEFAULTS, enabled: true, port, ...o.voice}, lumos: {botId: 7, ownerName: 'Jesse'}};
  const warm = {n: 0, stopped: 0, async prepare() { this.n++; if (o.slow) await new Promise(() => {}); if (o.warmFails) throw new Error('no program'); }, stop() { this.stopped++; }};
  const tone = Buffer.alloc(24 * 2 * 300);
  for (let i = 0; i < tone.length / 2; i++) tone.writeInt16LE(Math.round(9000 * Math.sin(i * .12)), i * 2);
  const turn = name => async a => { asked.push([name, a]); return o.turn ? o.turn(name, a) : 'It is Canberra.'; };
  const v = createVoice({
    db, getConfig: () => conf, dataDir: dir,
    lumos: () => ({heard: async x => { heard.push(x); return {runId: 40 + heard.length}; }, recordSent: (id, text) => sent.push([id, text]), voiceHeard: x => { told.push(x); if (o.throws) throw new Error('no'); }}),
    turns: {sol: turn('sol'), 'claude-sonnet': turn('claude-sonnet'), local: turn('local')},
    speech: {hear: async b => { log.push(b.length); return texts.shift() ?? ''; }, speak: async x => { said.push(x); if (o.mute?.(x)) throw new Error('no voice'); return tone; }, ready: async () => true},
    warm,
    wakeCheck: o.wakeCheck, // step 45: the test may give its own word check
    movesMs: o.movesMs, // step 53: the test may read the list more often
    lifeMs: o.lifeMs, sky: o.sky, character: o.character ?? {note: () => '', word: () => 'content and curious', waits: () => 'idle', heard() {}, worked() {}, alone: () => null}, // his character: the test may give its own
    log: {error: (...a) => log.push(a.join(' ')), warn: (...a) => log.push(a.join(' ')), log: (...a) => log.push(a.join(' '))},
  });
  await o.before?.(dir, port); // step 17b: the test may take a port before the start
  await v.start();
  return {v, conf, port, log, heard, sent, asked, said, told, warm, db, dir};
};

const device = {'device-id': 'aa:bb:cc:dd:ee:09', 'client-id': 'client-secret-number-nine'};
const ota = port => new Promise((ok, no) => {
  const r = https.request({host: '127.0.0.1', port, path: '/xiaozhi/ota/', method: 'POST', headers: device, ca, agent: false}, res => {
    let s = '';
    res.on('data', d => s += d).on('end', () => ok(JSON.parse(s)));
  });
  r.on('error', no);
  r.end();
});

// The screen comes in over the OTA report and connects with the WebSocket.
const enter = async x => {
  const w = await ota(x.port);
  if (w.activation) x.v.screens.approve(w.activation.code, 'Desk');
  const {websocket} = await ota(x.port);
  const ws = new WebSocket(websocket.url.replace(/\/\/[^/]+/, '//127.0.0.1:' + x.port), {ca, headers: {authorization: 'Bearer ' + websocket.token}});
  ws.json = [];
  ws.on('message', (d, bin) => { if (!bin) ws.json.push(JSON.parse(d)); });
  await new Promise((ok, no) => { ws.on('open', ok); ws.on('error', no); });
  ws.send(JSON.stringify({type: 'hello', transport: 'websocket', audio_params: {format: 'opus', sample_rate: 16000, channels: 1, frame_duration: 60}}));
  const until = async (f, what, ms = 8000) => {
    const stop = Date.now() + ms;
    while (!f()) { assert.ok(Date.now() < stop, 'waited in vain for ' + what); await wait(15); }
  };
  await until(() => ws.json.length, 'hello');
  return {ws, until, states: () => ws.json.filter(m => m.type === 'llm').map(m => m.emotion)};
};

// A recorded sound, encoded as the screen sends it, after the wake word.
const speakTo = async (ws, file = '2-00.raw') => {
  const raw = fs.readFileSync(STEPS + 'sounds/' + file);
  const all = new Int16Array(raw.length / 2 + 16000);
  all.set(new Int16Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length)));
  const e = await opus.createEncoder({sampleRate: 16000, channels: 1, frameSize: 960});
  ws.send(JSON.stringify({type: 'listen', state: 'detect', text: 'Lumos'}));
  for (let i = 0; i + 960 <= all.length; i += 960) ws.send(Buffer.from(e.encode(all.slice(i, i + 960))));
  e.free();
};

test('settings: the defaults and every wrong field', () => {
  assert.deepEqual(VOICE_DEFAULTS, {enabled: false, port: 8798, speechUrl: 'http://127.0.0.1:17494', speechKeyFile: 'credentials/speech-jesse-server.token', connectScript: 'host-tools/speech/Connect-Speech.ps1', quickOrder: [], rights: 'all', wakePython: '', wakeModel: 'voice/wake/lumos.onnx', place: null}); // step 45
  assert.deepEqual(defaults.voice, VOICE_DEFAULTS);
  validateVoice(VOICE_DEFAULTS);
  validateVoice({...VOICE_DEFAULTS, speechUrl: 'http://localhost:17494', quickOrder: ['sol', 'local'], rights: 'answers'});
  for (const [bad, why] of [
    [{enabled: 1}, /voice\.enabled/], [{port: 80}, /voice\.port/], [{port: 70000}, /voice\.port/],
    [{speechUrl: 'http://example.com'}, /voice\.speechUrl/], [{speechUrl: 'https://127.0.0.1:1'}, /voice\.speechUrl/], [{speechUrl: 'x'}, /voice\.speechUrl/],
    [{speechKeyFile: '../x'}, /voice\.speechKeyFile/], [{speechKeyFile: ''}, /voice\.speechKeyFile/],
    [{connectScript: 'C:/x.ps1'}, /voice\.connectScript/], [{connectScript: 'a\\..\\b.ps1'}, /voice\.connectScript/],
    [{quickOrder: ['gemini']}, /voice\.quickOrder/], [{quickOrder: ['sol', 'terra', 'luna', 'astra', 'claude-haiku', 'local']}, /voice\.quickOrder/],
    [{rights: 'some'}, /voice\.rights/],
    [{wakePython: 5}, /voice\.wakePython/], [{wakeModel: ''}, /voice\.wakeModel/], [{wakeModel: '../x.onnx'}, /voice\.wakeModel/], // step 45
  ]) assert.throws(() => validateVoice({...VOICE_DEFAULTS, ...bad}), why);
  assert.throws(() => validateConfig({...structuredClone(defaults), voice: {...VOICE_DEFAULTS, port: 1}}), /voice\.port/);
});

// Step 45: the word check of the large model starts with the voice and stops with it.
test('the word check starts with the voice and stops with it', async () => {
  const calls = [];
  const fake = o => { calls.push(['made', o.python, o.model]); return {start: () => calls.push('start'), stop: () => calls.push('stop'), ready: () => true, open: () => null}; };
  const x = await make({voice: {wakePython: 'py.exe', wakeModel: 'voice/wake/lumos.onnx', place: null}, wakeCheck: fake,
    before: dir => { fs.mkdirSync(dir + '/voice/wake', {recursive: true}); fs.writeFileSync(dir + '/voice/wake/lumos.onnx', 'x'); }});
  assert.deepEqual(calls, [['made', 'py.exe', path.join(x.dir, 'voice', 'wake', 'lumos.onnx')], 'start']);
  assert.equal(x.v.status().wordCheck, true);
  await x.v.stop();
  assert.ok(calls.includes('stop'), 'the check is stopped');
  assert.equal(x.v.status().wordCheck, false);
});

test('without wakePython the word check is never made', async () => {
  const x = await make({wakeCheck: () => { throw new Error('should not be made'); }});
  assert.equal(x.v.status().wordCheck, false);
  await x.v.stop();
});

test('switched off: status, screens, events and a stop that changes nothing', async () => {
  const x = await make({voice: {enabled: false}});
  assert.deepEqual([x.v.status().enabled, x.v.status().listening, x.v.status().lastError, x.v.status().connected], [false, false, null, []]);
  assert.deepEqual(x.v.screens.list(), []);
  assert.equal(x.v.voiceReply({runId: 1, say: 'x'}), false);
  x.v.event('answer_live', {runId: 1, text: 'x'});
  x.v.event('task_event', null);
  x.v.event('task_event', {run_id: 1, type: 'task.error'});
  x.v.event('nonsense', {});
  await x.v.stop();
  assert.equal(x.warm.stopped, 1); // stop also stops the warm client, also when nothing ran
});

test('no certificate: the failure stays in lastError and nothing listens', async () => {
  const x = await make({noCert: true});
  assert.equal(x.v.status().listening, false);
  assert.match(x.v.status().lastError, /cert|ENOENT/i);
  await x.v.stop();
});

test('a spoken question through the real connection, quick', async t => {
  const x = await make({texts: ["Lumos, what's the capital of Australia?"], turn: async (n, a) => { a.live.push('It is Canberra. '); return 'It is Canberra.'; }});
  t.after(async () => { await x.v.stop(); x.db.close(); fs.rmSync(x.dir, {recursive: true, force: true}); });
  assert.equal(x.v.status().listening, true, x.v.status().lastError);
  assert.equal(x.v.status().port, x.port);
  assert.ok(x.warm.n >= 1, 'the warm client was prepared');
  const s = await enter(x);
  await wait(50);
  assert.deepEqual(x.v.status().connected, [x.v.screens.list()[0].id]);
  await speakTo(s.ws);
  await s.until(() => s.ws.json.some(m => m.type === 'tts' && m.state === 'stop'), 'the end of the voice');
  assert.deepEqual(x.said, ['It is Canberra.']);
  assert.ok(x.log[0] > 40000, 'the whole sound is heard');
  assert.equal(s.ws.json.find(m => m.type === 'stt').text, "what's the capital of Australia?");
  assert.equal(x.asked[0][0], 'sol', 'the order comes from the waterfall');
  assert.ok(x.asked[0][1].instructions.includes('the assistant of Jesse'));
  assert.equal(x.sent.length, 1, 'the note went to Lumos');
  assert.match(x.sent[0][0], /^voice-[0-9a-f-]{36}$/);
  assert.equal(x.sent[0][1], 'A quick answer by voice. Jesse asked: "what\'s the capital of Australia?" You said: "It is Canberra."');
  s.ws.close();
  await wait(100);
  assert.deepEqual(x.v.status().connected, []);
});

test('the full Lumos: live text, the reply and a failure that is said', async t => {
  const x = await make({texts: ['Lumos, pay number one.', 'Lumos, pay all.']});
  t.after(async () => { await x.v.stop(); x.db.close(); fs.rmSync(x.dir, {recursive: true, force: true}); });
  const s = await enter(x);
  assert.equal(x.v.voiceReply({runId: 41, say: 'x'}), false, 'nothing runs yet');
  await speakTo(s.ws, '2-08.raw');
  await s.until(() => x.heard.length, 'the full Lumos');
  assert.equal(x.heard[0].text, 'pay number one.');
  assert.match(x.heard[0].id, /^[0-9a-f-]{36}$/);
  assert.equal(x.asked.length, 0, 'a request never goes to a quick model');
  await wait(30);
  x.v.event('answer_live', {runId: 41, text: 'I paid Amazon. '});
  await s.until(() => x.said.includes('I paid Amazon.'), 'the live text');
  assert.equal(x.v.voiceReply({runId: 41, say: 'I paid Amazon. Done.'}), true);
  await s.until(() => x.said.includes('Done.'), 'the rest');
  assert.deepEqual(x.said, ["Sure, I'm on it.", 'I paid Amazon.', 'Done.']);
  await s.until(() => s.states().at(-1) === 'listening', 'follow-up');
  // The second request ends badly: the failure is spoken.
  await speakTo(s.ws, '2-08.raw');
  await s.until(() => x.heard.length === 2, 'the second request');
  await wait(30);
  x.v.event('task_event', {run_id: 42, type: 'task.error'});
  await s.until(() => x.said.includes('Something went wrong. Please try again.'), 'the failure is said');
});

test('rights answers: a request is not passed on', async t => {
  const x = await make({texts: ['Lumos, pay all.'], voice: {rights: 'answers', quickOrder: ['local']}});
  t.after(async () => { await x.v.stop(); x.db.close(); fs.rmSync(x.dir, {recursive: true, force: true}); });
  const s = await enter(x);
  await speakTo(s.ws, '2-08.raw');
  await s.until(() => x.said.length, 'an answer');
  assert.deepEqual([x.said, x.heard], [['I can only answer questions by voice right now.'], []]);
});

// Step 17b: the finder answers a UDP question with the port it listens on.
const find = (port, ms = 400) => new Promise(ok => {
  const u = dgram.createSocket('udp4');
  const got = [];
  u.on('message', m => got.push(m.toString()));
  u.bind(0, '127.0.0.1', () => {
    u.send('LUMOS? 1', port, '127.0.0.1');
    setTimeout(() => { u.close(); ok(got); }, ms);
  });
});

test('load late: a missing package ends nothing', () => {
  const file = f => JSON.stringify('file:///' + ROOT + '/' + f);
  const code = `import module from 'node:module'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import {DatabaseSync} from 'node:sqlite';
const missing = new Set();
module.registerHooks({resolve(s, c, n) { if (/^ws$|libopus-wasm/.test(s)) { missing.add(s); throw new Error('Cannot find package ' + s); } return n(s, c); }});
const {createVoice} = await import(${file('runtime/voice/index.js')});
const {VOICE_DEFAULTS} = await import(${file('runtime/voice-config.js')});
await new Promise(r => setTimeout(r, 100));
if (missing.size) { console.log('loaded too early: ' + [...missing]); process.exit(3); }
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumos-missing-'));
fs.mkdirSync(dir + '/voice/tls', {recursive: true});
fs.copyFileSync(${JSON.stringify(STEPS + 'test-cert.pem')}, dir + '/voice/tls/cert.pem');
fs.copyFileSync(${JSON.stringify(STEPS + 'test-key.pem')}, dir + '/voice/tls/key.pem');
const v = createVoice({db: new DatabaseSync(':memory:'), getConfig: () => ({voice: {...VOICE_DEFAULTS, enabled: true, port: 28798}, lumos: {}}), dataDir: dir, lumos: () => null, turns: {}, speech: null, warm: null, log: {error() {}, warn() {}, log() {}}});
await v.start();
await new Promise(r => setTimeout(r, 100));
console.log(JSON.stringify(v.status()));
await v.stop();
process.exit(0);`;
  const r = spawnSync(process.execPath, ['--no-warnings', '--input-type=module', '-e', code], {encoding: 'utf8', timeout: 20000});
  assert.equal(r.status, 0, (r.stdout + r.stderr).slice(-900));
  const st = JSON.parse(r.stdout.trim().split('\n').at(-1));
  assert.equal(st.listening, false);
  assert.match(st.lastError, /ws/);
});

test('rights answers: a hand-over of the quick model is refused too', async t => {
  const x = await make({texts: ['Lumos, switch on the light.', 'Lumos, tell me a joke.'], voice: {rights: 'answers'},
    turn: async (n, a) => /joke/.test(a.messages.at(-1).content) ? 'A short one.' : '<<full>>'});
  t.after(async () => { await x.v.stop(); x.db.close(); fs.rmSync(x.dir, {recursive: true, force: true}); });
  const s = await enter(x);
  await speakTo(s.ws, '2-08.raw');
  await s.until(() => s.ws.json.filter(m => m.type === 'tts' && m.state === 'stop').length === 1, 'the refusal');
  await speakTo(s.ws, '2-08.raw');
  await s.until(() => s.ws.json.filter(m => m.type === 'tts' && m.state === 'stop').length === 2, 'the quick answer');
  assert.deepEqual(x.said, ['I can only answer questions by voice right now.', 'A short one.']);
  assert.deepEqual(x.heard, []);
});

test('start does not wait, twice is once, listening prepares', async t => {
  const at = Date.now();
  const x = await make({slow: true, texts: ['Lumos, hello.']});
  t.after(async () => { await x.v.stop(); x.db.close(); fs.rmSync(x.dir, {recursive: true, force: true}); });
  assert.ok(Date.now() - at < 4000, 'start does not wait for the warm client');
  assert.equal(x.v.status().listening, true);
  await x.v.start();
  assert.equal(x.v.status().lastError, null);
  assert.equal(x.v.status().listening, true);
  const s = await enter(x);
  const n = x.warm.n;
  await speakTo(s.ws);
  await s.until(() => x.warm.n > n, 'the quick model is prepared while he listens');
});

test('a warm client that fails stays quiet', async t => {
  const lost = [];
  const on = e => lost.push(e);
  process.on('unhandledRejection', on);
  const y = await make({warmFails: true, texts: ['Lumos, hello.']});
  t.after(async () => { process.off('unhandledRejection', on); await y.v.stop(); y.db.close(); fs.rmSync(y.dir, {recursive: true, force: true}); });
  const z = await enter(y);
  await speakTo(z.ws);
  await z.until(() => z.ws.json.some(m => m.type === 'tts' && m.state === 'stop'), 'an answer');
  assert.deepEqual(lost.map(e => e.message), []);
});

test('the finder answers the UDP question and the files go out', async t => {
  const PACK = Buffer.concat([Buffer.from('LUMOS1\0\0', 'latin1'), Buffer.alloc(5000, 3)]);
  const x = await make({before: dir => fs.writeFileSync(dir + '/voice/lumos.pack', PACK)});
  t.after(async () => { await x.v.stop(); x.db.close(); fs.rmSync(x.dir, {recursive: true, force: true}); });
  assert.deepEqual(await find(x.port), ['LUMOS! 1 ' + x.port + '\n']);
  const w = await ota(x.port);
  x.v.screens.approve(w.activation.code, 'Desk');
  const k = await ota(x.port);
  assert.equal(k.lumos.size, PACK.length);
  assert.equal(k.lumos.sha256, createHash('sha256').update(PACK).digest('hex'));
  await x.v.stop();
  assert.deepEqual(await find(x.port), [], 'the finder stops with the voice');
  await x.v.start();
  assert.equal((await find(x.port)).length, 1, 'after a new start');
});

test('a taken port: the finder failure stays in lastError and the gateway goes on', async t => {
  let taken;
  const y = await make({before: async (dir, port) => {
    taken = dgram.createSocket('udp4');
    taken.on('error', () => {}); // a later error never becomes unhandled
    // Step 17b: dgram bind is not a promise; wait for its real result so the port is
    // truly held before the voice starts. Windows excludes some ports from binding;
    // there the bind fails and the finder fails on that port too, so the test still
    // sees a finder failure either way.
    try {
      await new Promise((res, rej) => { taken.once('error', rej); taken.bind(port, '0.0.0.0', res); });
    } catch { /* an excluded port: the finder fails on it anyway */ }
  }});
  t.after(async () => { try { taken.close(); } catch { /* not open */ } await y.v.stop(); y.db.close(); fs.rmSync(y.dir, {recursive: true, force: true}); });
  try { taken.close(); } catch { /* not open */ }
  assert.equal(y.v.status().listening, true);
  assert.match(y.v.status().lastError || '', /^finder: /);
});

// Step 18b: the settings reach the screen, and a removed or re-paired screen is
// out at once, also in the middle of an answer.
test('settings: the screen gets them at the start, after an update, and never for a name', async t => {
  const x = await make({texts: ['Lumos, hello.'], turn: async () => { await new Promise(() => {}); }});
  t.after(async () => { await x.v.stop(); x.db.close(); fs.rmSync(x.dir, {recursive: true, force: true}); });
  const s = await enter(x);
  await s.until(() => s.ws.json.some(m => m.type === 'lumos'), 'the settings');
  const settings = () => s.ws.json.filter(m => m.type === 'lumos');
  assert.deepEqual([settings()[0].volume, settings()[0].brightness, settings()[0].dim_minutes], [70, 80, 5]);
  const id = x.v.screens.list()[0].id;
  x.v.updateScreen(id, {settings: {volume: 55, dimMinutes: 9}});
  await s.until(() => settings().length === 2, 'the changed settings');
  assert.deepEqual([settings()[1].volume, settings()[1].brightness, settings()[1].dim_minutes], [55, 80, 9]);
  x.v.updateScreen(id, {name: 'Kitchen'});
  await wait(100);
  assert.equal(settings().length, 2, 'a new name is no setting');
  assert.equal(x.v.screens.get(id).name, 'Kitchen');
});

test('removed in the middle of an answer; paired anew ends the old connection', async t => {
  let live;
  const x = await make({texts: ['Lumos, tell me a story.'], turn: async (n, a) => { live = a; await new Promise(() => {}); }});
  t.after(async () => { await x.v.stop(); x.db.close(); fs.rmSync(x.dir, {recursive: true, force: true}); });
  const s = await enter(x);
  await s.until(() => s.ws.json.some(m => m.type === 'lumos'), 'the settings');
  const id = x.v.screens.list()[0].id;
  await speakTo(s.ws);
  await s.until(() => live, 'the answer starts');
  let gone = 0;
  s.ws.on('close', () => gone++);
  assert.equal(x.v.removeScreen(id), true);
  await wait(250);
  assert.equal(gone, 1, 'the removed screen is out at once');
  assert.equal(live.signal.aborted, true, 'the answer stops with it');
  assert.deepEqual(x.v.status().connected, []);
  assert.equal(x.v.removeScreen(id), false);
  assert.throws(() => x.v.updateScreen(id, {name: 'x'}), e => e.code === 'not_found');
  assert.throws(() => x.v.approveScreen('000000', 'x'), e => e.code === 'unknown_code');
  // The same device paired anew keeps its id and ends its old connection.
  const y = await make({texts: ['Lumos, hello.'], turn: async () => { await new Promise(() => {}); }});
  t.after(async () => { await y.v.stop(); y.db.close(); fs.rmSync(y.dir, {recursive: true, force: true}); });
  const q = await enter(y);
  const old = y.v.screens.list()[0];
  let out = 0;
  q.ws.on('close', () => out++);
  const {code} = y.v.screens.contact({deviceId: device['device-id'], clientId: 'another-client-secret-number'});
  const now = y.v.approveScreen(code, 'New');
  assert.equal(now.id, old.id);
  assert.equal(now.name, 'New');
  await wait(250);
  assert.equal(out, 1, 'the old connection of a newly paired device is closed');
});

// Step 18c: stop() is final — after it no message, sound or timer does anything.
test('a stopped session stays out for good', async () => {
  const {createSession} = await import('../runtime/voice/session.js');
  const {EventEmitter} = await import('node:events');
  const conn = new EventEmitter(), sent = [], timers = new Set();
  let answers = 0;
  conn.screen = {settings: {}};
  conn.send = m => sent.push(m);
  conn.sound = () => {};
  const s = createSession({connection: conn, hear: async () => 'Lumos, pay all', speak: async () => Buffer.alloc(100),
    answer: async () => { answers++; return 'x'; }, codec: {decode: () => new Int16Array(960).fill(5000)},
    now: () => 0, later: () => { const k = {}; timers.add(k); return k; }, cancel: k => timers.delete(k)});
  conn.emit('message', {type: 'listen', state: 'detect'});
  s.stop();
  const k = sent.length;
  for (const m of [{type: 'listen', state: 'detect'}, {type: 'listen', state: 'start'}, {type: 'listen', state: 'stop'}, {type: 'abort'}]) {
    conn.emit('message', m);
    conn.emit('sound', Buffer.from([1]));
  }
  conn.emit('close');
  await wait(20);
  assert.equal(s.state(), 'idle');
  assert.equal(sent.length, k, 'a stopped session sends nothing');
  assert.equal(answers, 0, 'a stopped session answers nothing');
  assert.equal(timers.size, 0, 'no timer is set after stop');
});

// Step 18c: a removed screen that ignores the goodbye is cut by force after 1 s.
test('a removed screen that ignores the goodbye is terminated', async t => {
  const x = await make({texts: ['Lumos, pay all.', 'Lumos, pay all.'], turn: async () => 'It is Canberra.'});
  t.after(async () => { await x.v.stop(); x.db.close(); fs.rmSync(x.dir, {recursive: true, force: true}); });
  const s = await enter(x);
  await s.until(() => s.ws.json.some(m => m.type === 'lumos'), 'the settings');
  const id = x.v.screens.list()[0].id;
  await wait(300);
  const at = Date.now();
  let gone = 0;
  s.ws.on('close', () => { gone ||= Date.now() - at; });
  s.ws.close = () => {}; // the device ignores the request to leave
  assert.equal(x.v.removeScreen(id), true);
  assert.deepEqual(x.v.status().connected, []);
  await wait(60);
  try { await speakTo(s.ws, '2-08.raw'); } catch { /* the socket may already be gone */ }
  await wait(700);
  assert.deepEqual([x.heard, x.said], [[], []], 'the removed screen still gives orders');
  for (let i = 0; i < 30 && !gone; i++) await wait(100);
  assert.ok(gone > 0 && gone < 3000, 'the connection stays open: ' + gone);
});

// Step 41: with the rights 'answers' the quick answer is not noted for the full Lumos;
// with 'all' it still is, and remember keeps the exchange for the quick model.
test('with the rights "answers" nothing is noted for the full Lumos', async t => {
  for (const [rights, n] of [['answers', 0], ['all', 1]]) {
    const x = await make({texts: ["Lumos, what's the capital of Australia?"], voice: {rights, quickOrder: ['local']}});
    t.after(async () => { await x.v.stop(); x.db.close(); fs.rmSync(x.dir, {recursive: true, force: true}); });
    const s = await enter(x);
    await speakTo(s.ws);
    await s.until(() => x.said.length, 'an answer');
    await wait(200);
    assert.deepEqual(x.said, ['It is Canberra.']);
    assert.equal(x.sent.length, n, rights + ': ' + JSON.stringify(x.sent));
    assert.deepEqual(x.heard, []);
  }
});

test('with "answers" he still remembers what was said before', async t => {
  const x = await make({texts: ['Lumos, how big is it?', 'Lumos, and how old?'], voice: {rights: 'answers', quickOrder: ['local']}});
  t.after(async () => { await x.v.stop(); x.db.close(); fs.rmSync(x.dir, {recursive: true, force: true}); });
  const s = await enter(x);
  await speakTo(s.ws);
  await s.until(() => x.said.length, 'an answer');
  await wait(900);
  await speakTo(s.ws);
  await s.until(() => x.asked.length > 1, 'the second question');
  assert.equal(x.sent.length, 0, 'nothing was noted for the full Lumos');
  assert.ok(JSON.stringify(x.asked[1][1].messages).includes('how big is it'), 'the short memory is gone');
});

// Step 42: the voice reports, exactly once for each handed-over reply, whether
// it was played completely. One test for each line of the table.
const FINAL = 'I paid Amazon. Nike has failed. You can try again tomorrow.';
const pay = async (t, o = {}) => {
  const x = await make({texts: ['Lumos, pay all.'], ...o});
  t.after(async () => { await x.v.stop(); x.db.close(); fs.rmSync(x.dir, {recursive: true, force: true}); });
  const s = await enter(x);
  await speakTo(s.ws, '2-08.raw');
  await s.until(() => x.heard.length, 'the full Lumos');
  await wait(80);
  assert.equal(x.v.voiceReply({runId: 41, say: FINAL}), true);
  return {x, s};
};

test('step 42: everything was played is heard: true', async t => {
  const {x, s} = await pay(t);
  await s.until(() => x.told.length, 'the report');
  assert.deepEqual(x.told, [{runId: 41, heard: true}]);
  await wait(300);
  assert.equal(x.told.length, 1, 'exactly one report');
});

test('step 42: the speech service fails for all or for one sentence', async t => {
  let {x, s} = await pay(t, {mute: () => true});
  await s.until(() => x.told.length, 'the report');
  assert.deepEqual(x.told, [{runId: 41, heard: false}]);
  ({x, s} = await pay(t, {mute: q => q.includes('Nike')}));
  await s.until(() => x.told.length, 'the report');
  assert.deepEqual(x.told, [{runId: 41, heard: false}], 'one sentence was left out');
});

test('step 42: a tap, a new Lumos, the connection, the screen or Nimbus ends', async t => {
  for (const [what, f] of [['a tap', (x, s) => s.ws.send(JSON.stringify({type: 'abort'}))],
    ['a new request', (x, s) => s.ws.send(JSON.stringify({type: 'listen', state: 'detect', text: 'Lumos'}))],
    ['the connection', (x, s) => s.ws.terminate()],
    ['removed', x => x.v.removeScreen(x.v.screens.list()[0].id)],
    ['Nimbus ends', x => x.v.stop()]]) {
    const {x, s} = await pay(t);
    await s.until(() => x.said.some(q => q.includes('Amazon')), 'the reply');
    await wait(100);
    assert.deepEqual(x.told, [], what + ': too early');
    f(x, s);
    for (let i = 0; i < 40 && !x.told.length; i++) await wait(25);
    assert.deepEqual(x.told, [{runId: 41, heard: false}], what);
  }
});

test('step 42: nobody waits any more, so there is no report', async t => {
  const x = await make({texts: ['Lumos, pay all.']});
  t.after(async () => { await x.v.stop(); x.db.close(); fs.rmSync(x.dir, {recursive: true, force: true}); });
  const s = await enter(x);
  await speakTo(s.ws, '2-08.raw');
  await s.until(() => x.heard.length, 'the full Lumos');
  s.ws.send(JSON.stringify({type: 'abort'}));
  await wait(150);
  assert.equal(x.v.voiceReply({runId: 41, say: FINAL}), false);
  await wait(100);
  assert.deepEqual(x.told, []);
});

test('step 42: an error of the report stays inside', async t => {
  const lost = [];
  const on = e => lost.push(e);
  process.on('unhandledRejection', on);
  try {
    const {x, s} = await pay(t, {throws: true});
    await s.until(() => x.told.length, 'the report');
    await wait(100);
    assert.deepEqual(lost, [], 'no unhandled rejection');
    assert.ok(x.log.some(l => typeof l === 'string' && l.includes('report failed')), 'the error is logged');
  } finally {
    process.off('unhandledRejection', on);
  }
});

// Step 53: the memory card of the screen, seen from Nimbus. A movement file in
// the shape of step 50: LUMOS1 + two zero bytes, one picture, the inner name.
const film = (name, seed = 1) => {
  const pic = Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(300, seed), Buffer.from([0xff, 0xd9])]);
  const head = Buffer.alloc(48 + 16);
  head.write('LUMOS1', 0, 'latin1'); head.writeUInt16LE(466, 8); head.writeUInt16LE(1, 10);
  head.writeUInt32LE(1, 12); head.write(name, 16, 19, 'latin1'); head.writeUInt16LE(15, 36); head.writeUInt32LE(1, 44);
  head.writeUInt32LE(head.length, 48); head.writeUInt32LE(pic.length, 52);
  return Buffer.concat([head, pic]);
};
const putMoves = (dir, all, notes) => {
  const d = path.join(dir, 'voice', 'moves');
  fs.mkdirSync(d, {recursive: true});
  if (notes) fs.writeFileSync(path.join(d, 'moves.json'), JSON.stringify(notes));
  for (const [n, seed] of Object.entries(all)) fs.writeFileSync(path.join(d, n + '.pack'), film(n, seed));
};

test('step 53: new movements tell the screen once; status shows list and cards', async t => {
  const x = await make({movesMs: 150});
  t.after(async () => { await x.v.stop(); x.db.close(); fs.rmSync(x.dir, {recursive: true, force: true}); });
  assert.deepEqual([x.v.status().moves, x.v.status().cards], [[], []]);
  const s = await enter(x);
  const id = x.v.status().connected[0];
  const told = () => s.ws.json.filter(m => m.type === 'lumos' && m.moves === 'changed').length;
  await wait(400);
  assert.equal(told(), 0, 'nothing changed yet');
  putMoves(x.dir, {wave: 1, good_night: 2}, {wave: 'he says hello', good_night: 'he says good night'});
  await s.until(() => told() === 1, 'the word that there are new movements');
  await wait(500);
  assert.equal(told(), 1, 'only once per change');
  assert.deepEqual(x.v.status().moves, ['good_night', 'wave']);
  fs.writeFileSync(path.join(x.dir, 'voice', 'moves', 'wave.pack'), film('wave', 7));
  await s.until(() => told() === 2, 'the word that a movement has changed');
  fs.rmSync(path.join(x.dir, 'voice', 'moves', 'wave.pack'));
  await s.until(() => told() === 3, 'the word that a movement is gone');
  s.ws.send(JSON.stringify({type: 'lumos', card: {state: 'ok', total: 8e9, free: 7.5e9, moves: ['wave', 'strange', '../x', 5]}}));
  await s.until(() => x.v.status().cards.length === 1, 'the card report');
  assert.deepEqual(x.v.status().cards, [{id, state: 'ok', total: 8e9, free: 7.5e9, moves: 2, files: 2}]);
  for (const card of [5, 'x', null, [], {}, {state: 'great'}, {state: ['ok']}]) s.ws.send(JSON.stringify({type: 'lumos', card}));
  s.ws.send(JSON.stringify({type: 'lumos'}));
  await wait(150);
  assert.deepEqual(x.v.status().cards, [{id, state: 'ok', total: 8e9, free: 7.5e9, moves: 2, files: 2}], 'strange reports do no harm');
  // Very many names come in parts; only the whole report counts, and one with a gap is not taken.
  const names = Array.from({length: 1100}, (_, i) => 'm' + i), part = (from, more) => s.ws.send(JSON.stringify({type: 'lumos', card: {state: 'ok', total: 8e9, free: 7e9, from, more, moves: names.slice(from, from + 500)}}));
  part(0, true); part(1000, false);
  await wait(150);
  assert.equal(x.v.status().cards[0].moves, 2, 'a report with a gap is not taken');
  part(0, true); part(500, true);
  await wait(150);
  assert.equal(x.v.status().cards[0].moves, 2, 'half a report is not taken');
  part(1000, false);
  await s.until(() => x.v.status().cards[0].moves === 1100, 'the report in three parts');
  s.ws.send(JSON.stringify({type: 'lumos', card: {state: 'none', total: -5, free: 'x', moves: 'y'}}));
  await s.until(() => x.v.status().cards[0]?.state === 'none', 'a card report without numbers');
  assert.deepEqual(x.v.status().cards[0], {id, state: 'none', total: 0, free: 0, moves: 0, files: 0});
  s.ws.terminate();
  await s.until(() => x.v.status().cards.length === 0, 'the card is gone with the screen');
});

test('step 53: Lumos is told only what is on the card, and the screen shows it', async t => {
  const x = await make({movesMs: 150, texts: ['Lumos, how do you feel?'], turn: () => '[good_night] Sleep well.'});
  t.after(async () => { await x.v.stop(); x.db.close(); fs.rmSync(x.dir, {recursive: true, force: true}); });
  putMoves(x.dir, {good_night: 2, wave: 1}, {good_night: 'he says good night'});
  const s = await enter(x);
  await s.until(() => x.v.status().moves.length === 2, 'the movements');
  assert.equal(movesNote(), '', 'nothing is on the card yet');
  s.ws.send(JSON.stringify({type: 'lumos', card: {state: 'ok', total: 8e9, free: 7.5e9, moves: ['good_night']}}));
  await s.until(() => movesNote() !== '', 'the offer of the movement on the card');
  assert.match(movesNote(), /: \[good_night\] \(he says good night\)\.$/);
  await speakTo(s.ws);
  await s.until(() => s.ws.json.some(m => m.type === 'llm' && m.emotion === 'good_night'), 'the movement on the screen');
  assert.ok(x.asked[0][1].instructions.includes('[good_night] (he says good night)'), 'the quick model is told');
  assert.ok(!x.said.join(' ').includes('night]'), 'the word is never spoken');
  s.ws.close();
  await s.until(() => movesNote() === '', 'a gone connection offers nothing');
});

test('character: the models hear how he is, and by himself he does only what the screen can show', async t => {
  const did = [], character = {note: o => ` CHARACTER of ${o}.`, word: () => 'content and curious', heard: x => did.push(['heard', x]), worked: g => did.push(['worked', g]),
    alone: moves => { did.push(['alone', moves.map(m => m.name).join()]); return next; }};
  let next = null;
  const x = await make({movesMs: 100, lifeMs: 100, character, texts: ['Lumos, how do you feel?'], turn: () => 'Fine.'});
  t.after(async () => { await x.v.stop(); x.db.close(); fs.rmSync(x.dir, {recursive: true, force: true}); });
  putMoves(x.dir, {ball: 1, party: 2, far: 3}, {ball: {when: 'a game', alone: ['bored', 'nonsense']}, party: 'a birthday', far: {when: 'x', alone: ['any']}});
  const s = await enter(x);
  s.ws.send(JSON.stringify({type: 'lumos', card: {state: 'ok', total: 8e9, free: 7e9, moves: ['ball', 'party']}}));
  await s.until(() => did.some(d => d[0] === 'alone' && d[1] === 'happy,hello,ball'), 'only what is on the card and has a moment is offered');
  next = 'ball';
  await s.until(() => s.ws.json.some(m => m.type === 'llm' && m.emotion === 'ball'), 'the ball on the screen');
  const on = x.v.showing(); assert.equal(on.name, 'ball', 'what is on his screen now'); assert.equal(on.ran.name, 'ball'); assert.ok(Date.now() - on.ran.at < 5000);
  next = null;
  assert.equal(x.v.status().mood, 'content and curious');
  await speakTo(s.ws);
  await s.until(() => x.asked.length > 0, 'the question');
  assert.match(x.asked[0][1].instructions, / CHARACTER of /);
  assert.ok(did.some(d => d[0] === 'heard' && /how do you feel/i.test(d[1])));
  const id = x.v.status().connected[0];
  x.v.updateScreen(id, {settings: {alone: false}});
  await wait(150); did.length = 0; await wait(350);
  assert.ok(!did.some(d => d[0] === 'alone'), 'switched off');
});

test('the sky: the screen hears of the scene and how he waits, and only what is there in this light is offered', async t => {
  let scene = 'da', word = 'content and curious';
  const sky = {scene: () => scene, start() {}, stop() {}}, character = {note: () => '', word: () => word, waits: () => word === 'sleepy' ? 'idle_sleepy' : 'idle', heard() {}, worked() {}, alone: () => null};
  const x = await make({movesMs: 100, lifeMs: 80, sky, character, texts: ['Lumos, hello?'], turn: () => '[ball] Catch!'});
  t.after(async () => { await x.v.stop(); x.db.close(); fs.rmSync(x.dir, {recursive: true, force: true}); });
  putMoves(x.dir, {ball: 1, ball_da: 2, ball_n4: 3, wave_n4: 4, idle_da: 5}, {ball: 'a game', wave: 'hello'});
  const s = await enter(x), told = () => s.ws.json.filter(m => m.type === 'lumos' && 'scene' in m).map(m => [m.scene, m.idle].join());
  await s.until(() => told().length === 1, 'the sky at the beginning'); assert.deepEqual(told(), ['da,idle']);
  s.ws.send(JSON.stringify({type: 'lumos', card: {state: 'ok', total: 8e9, free: 7e9, moves: ['ball', 'ball_da', 'ball_n4', 'wave_n4', 'idle_da']}}));
  await s.until(() => movesNote() !== '', 'the offer'); assert.match(movesNote(), /\[ball\] \(a game\)\.$/); assert.doesNotMatch(movesNote(), /wave|idle|_da/);
  assert.equal(x.v.status().sky, 'da'); assert.deepEqual([x.v.status().cards[0].moves, x.v.status().cards[0].files], [3, 5], 'three movements in five files');
  scene = 'n4'; word = 'sleepy';
  await s.until(() => told().length === 2, 'the change'); assert.deepEqual(told(), ['da,idle', 'n4,idle_sleepy']); assert.match(movesNote(), /\[wave\]/);
  await wait(300); assert.equal(told().length, 2, 'only when something changes');
  await speakTo(s.ws); await s.until(() => s.ws.json.some(m => m.type === 'llm' && m.emotion === 'ball'), 'the name without the scene');
  scene = 'td'; await s.until(() => told().length === 3, 'a thunderstorm'); assert.equal(movesNote(), '', 'no ball in a thunderstorm');
  scene = null; await s.until(() => told().length === 4, 'no sky'); assert.equal(told().at(-1), ',idle_sleepy'); assert.match(movesNote(), /\[ball\]/, 'the plain one again');
});

test('the alarm clock comes only when the screen has really fallen asleep, and only it may be heard', async t => {
  let quiet = 0; const told = [], character = {note: () => '', word: () => 'quiet', waits: () => 'idle', heard() {}, worked() {}, quiet: () => quiet, alone: (moves, o) => { told.push([o.asleep, moves.find(m => m.name === 'alarm')?.aloud, moves.find(m => m.name === 'ball')?.aloud]); return null; }};
  const x = await make({movesMs: 100, lifeMs: 100, character}); t.after(async () => { await x.v.stop(); x.db.close(); fs.rmSync(x.dir, {recursive: true, force: true}); });
  putMoves(x.dir, {alarm: 1, ball: 2}, {alarm: {when: 'time to get up', alone: ['asleep'], aloud: true}, ball: {when: 'a game', alone: ['bored'], aloud: 'yes'}});
  const s = await enter(x); s.ws.send(JSON.stringify({type: 'lumos', card: {state: 'ok', total: 8e9, free: 7e9, moves: ['alarm', 'ball']}}));
  await s.until(() => told.some(o => o[1] === true), 'the clock is offered'); assert.ok(told.every(o => o[0] === false), 'he is awake'); assert.ok(told.every(o => o[2] !== true), 'only a real true counts');
  const real = Date.now; t.after(() => { Date.now = real; }); quiet = 6 * 60000; await wait(250); assert.ok(told.every(o => o[0] === false), 'the last movement was just now'); Date.now = () => real() + 6 * 60000;
  await s.until(() => told.at(-1)[0] === true, 'asleep after his five minutes'); assert.equal(x.v.showing().name, 'asleep'); s.ws.close(); await s.until(() => x.v.showing() === null, 'no screen, nothing to watch');
});
