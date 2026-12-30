// Tests for runtime/voice/speech.js (Lumos Display, step 08).
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {createSpeech} from '../runtime/voice/speech.js';

// A small speech service of its own on 127.0.0.1.
const service = async (t, handler) => {
  const seen = [];
  const s = http.createServer(async (req, res) => {
    const parts = [];
    for await (const p of req) parts.push(p);
    const body = Buffer.concat(parts);
    seen.push({path: req.url, method: req.method, key: req.headers.authorization, type: req.headers['content-type'], body});
    handler(req, res, body, seen);
  });
  await new Promise(r => s.listen(0, '127.0.0.1', r));
  t.after(() => { s.closeAllConnections(); s.close(); });
  return {seen, url: 'http://127.0.0.1:' + s.address().port};
};

// A healthy service: /health ok, /speak raw sound, everything else a text answer.
const good = (req, res) => {
  if (req.url === '/health') return res.end('{"ok":true}');
  if (req.url === '/speak') return res.end(Buffer.from([1, 2, 3, 4]));
  res.end(JSON.stringify({text: ' Hello Lumos ', seconds: 1}));
};

test('speak returns the sound, hear the text, ready the health', async t => {
  const s = await service(t, good);
  const sp = createSpeech({url: s.url, key: async () => 'secret-key', connect: async () => assert.fail('connect is not needed')});
  const sound = await sp.speak('Good "morning".');
  assert.ok(Buffer.isBuffer(sound));
  assert.deepEqual([...sound], [1, 2, 3, 4]);
  assert.equal(await sp.hear(Buffer.from([9, 8, 7, 6])), 'Hello Lumos');
  assert.equal(await sp.ready(), true);
  const [a, b, c] = s.seen;
  assert.deepEqual([a.path, a.method, a.key], ['/speak', 'POST', 'Bearer secret-key']);
  assert.deepEqual(JSON.parse(a.body), {text: 'Good "morning".'});
  assert.deepEqual([b.path, b.type, [...b.body]], ['/hear', 'application/octet-stream', [9, 8, 7, 6]]);
  assert.equal(c.key, undefined, 'health needs no key');
});

test('the key is asked for once and kept', async t => {
  const s = await service(t, good);
  let asked = 0;
  const sp = createSpeech({url: s.url, key: async () => { asked++; return 'k'; }, connect: async () => assert.fail('connect is not needed')});
  await sp.speak('a');
  await sp.hear(Buffer.alloc(2));
  await sp.ready();
  assert.equal(asked, 1);
});

test('an unreachable service connects once for several requests, then each is sent again', async t => {
  const s = await service(t, good);
  let up = false, connects = 0;
  const calls = [];
  const sp = createSpeech({
    url: s.url,
    key: async () => 'k',
    connect: async () => { connects++; await new Promise(r => setTimeout(r, 60)); up = true; },
    fetchImpl: (...a) => { calls.push(String(a[0])); if (!up) return Promise.reject(new TypeError('fetch failed')); return fetch(...a); },
  });
  const r = await Promise.all([sp.speak('a'), sp.speak('b'), sp.hear(Buffer.alloc(4))]);
  assert.equal(connects, 1, 'one connect for all');
  assert.equal(r[2], 'Hello Lumos');
  assert.equal(calls.length, 6);
});

test('a service that stays unreachable gives speech_unreachable without the text', async t => {
  const s = await service(t, good);
  let connects = 0;
  const sp = createSpeech({url: s.url, key: async () => 'k', connect: async () => { connects++; }, fetchImpl: () => Promise.reject(new TypeError('fetch failed'))});
  await assert.rejects(sp.speak('Tulip text'), e => e.code === 'speech_unreachable' && !/Tulip/.test(e.message));
  assert.equal(connects, 1);
  assert.equal(await sp.ready(), false);
});

test('a failed connect does not stay forever', async t => {
  const s = await service(t, good);
  const sp = createSpeech({url: s.url, key: async () => 'k', connect: async () => { throw new Error('no ssh'); }, fetchImpl: () => Promise.reject(new TypeError('fetch failed'))});
  await assert.rejects(sp.speak('x'), e => e.code === 'speech_unreachable');
  await assert.rejects(sp.speak('x'), e => e.code === 'speech_unreachable');
});

test('a refused request: no second try, no connect, no body in the message', async t => {
  const s = await service(t, (req, res) => { res.writeHead(500); res.end('{"detail":"Tulip key-1"}'); });
  const sp = createSpeech({url: s.url, key: async () => 'key-1', connect: async () => assert.fail('connect must not be called')});
  await assert.rejects(sp.speak('Tulip'), e => e.code === 'speech_failed' && /500/.test(e.message) && !/Tulip|key-/.test(e.message));
  assert.equal(s.seen.length, 1, 'no second try');
});

test('after 401 the key is asked for again', async t => {
  let status = 401;
  const s = await service(t, (req, res) => { res.writeHead(status); res.end('{"detail":"Tulip key-1"}'); });
  let asked = 0;
  const sp = createSpeech({url: s.url, key: async () => 'key-' + ++asked, connect: async () => assert.fail('connect must not be called')});
  await assert.rejects(sp.speak('x'), e => e.code === 'speech_failed');
  await assert.rejects(sp.speak('x'), e => e.code === 'speech_failed');
  assert.deepEqual(s.seen.map(x => x.key), ['Bearer key-1', 'Bearer key-2']);
  assert.equal(await sp.ready(), false);
});

test('an aborted request ends at once with the reason of the signal', async t => {
  const s = await service(t, () => {}), // never answers
    sp = createSpeech({url: s.url, key: async () => 'k', connect: async () => assert.fail('connect must not be called')});
  const c = new AbortController();
  const began = Date.now();
  setTimeout(() => c.abort(new Error('interrupted')), 80);
  await assert.rejects(sp.speak('x', {signal: c.signal}), /interrupted/);
  assert.ok(Date.now() - began < 1500);
  await assert.rejects(sp.hear(Buffer.alloc(2), {signal: c.signal}), /interrupted/);
});

test('ready is false when health is not ok and never throws', async t => {
  const s = await service(t, (req, res) => { res.writeHead(503); res.end('no json'); });
  const sp = createSpeech({url: s.url, key: async () => 'k', connect: async () => assert.fail('connect must not be called')});
  assert.equal(await sp.ready(), false);
  const dead = createSpeech({url: s.url + '-nothing', key: async () => 'k', connect: async () => {}});
  assert.equal(await dead.ready(), false);
});
