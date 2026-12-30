// Own tests of runtime/voice/warm.js (step 16).
import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
const {createWarm} = await import('../runtime/voice/warm.js');
const wait = ms => new Promise(r => setTimeout(r, ms));

// A stand-in program client: records what was asked of it.
const client = log => {
  const c = new EventEmitter();
  c.n = log.length + 1; c.closed = false; c.seen = [];
  c.initialize = async () => { c.seen.push('initialize'); await wait(5); return c; };
  c.request = async (m, p) => { c.seen.push(m); await wait(5); if (c.fail === m) throw new Error('broke'); return {m, n: c.n, p}; };
  c.close = () => { c.closed = true; };
  log.push(c);
  return c;
};

test('a client is ready in advance and is used once', async () => {
  const made = [], w = createWarm({create: () => client(made)});
  await Promise.all([w.prepare(), w.prepare()]); // two at the same time
  await w.prepare();                             // and one more after
  assert.equal(made.length, 1, 'only one client');
  assert.deepEqual(made[0].seen, ['initialize', 'account/read'], 'step 41: the limits are not asked in advance');
  const c = w.take();
  await c.initialize(); // does nothing more
  assert.equal((await c.request('account/read', {refreshToken: false})).n, 1, 'the kept result');
  assert.equal((await c.request('account/rateLimits/read', {}, 10000)).m, 'account/rateLimits/read');
  assert.deepEqual(made[0].seen, ['initialize', 'account/read', 'account/rateLimits/read'], 'step 41: the limits go to the program, the account is kept');
  await c.request('account/rateLimits/read', {}, 10000);
  assert.equal(made[0].seen.length, 4, 'the limits are asked anew each time');
  await c.request('thread/start', {a: 1});
  await c.request('account/read', {});
  assert.deepEqual(made[0].seen.slice(4), ['thread/start', 'account/read'], 'the rest goes to the program');
  let gone = 0;
  c.on('disconnect', () => gone++);
  made[0].emit('disconnect');
  assert.equal(gone, 1, 'events of the program arrive');
  const d = w.take();
  assert.equal(made.length, 2, 'a client is given only once');
  await d.initialize();
  assert.deepEqual(made[1].seen, ['initialize'], 'a new one starts on its own');
});

test('an old or closed client is not used', async () => {
  let at = 0;
  const made = [], w = createWarm({create: () => client(made), now: () => at});
  await w.prepare();
  at = 600001; // older than maxAgeMs
  w.take();
  assert.equal(made.length, 2);
  assert.equal(made[0].closed, true, 'the old one is closed');

  const m2 = [], v = createWarm({create: () => client(m2)});
  await v.prepare();
  m2[0].closed = true;
  v.take();
  assert.equal(m2.length, 2);
  assert.equal(m2[0].closed, true);
});

test('a client whose preparation broke is closed and not kept', async () => {
  const m3 = [], bad = createWarm({create: () => { const c = client(m3); c.fail = 'account/read'; return c; }}); // step 41: it breaks at account/read now
  await bad.prepare(); // the error is not thrown
  assert.equal(m3.length, 1);
  assert.equal(m3[0].closed, true, 'the broken one is closed');
  bad.take();
  assert.equal(m3.length, 2, 'a new one is made instead');

  const m5 = [], bad2 = createWarm({create: () => { const c = client(m5); c.fail = 'account/read'; return c; }});
  await bad2.prepare();
  assert.equal(m5[0].closed, true);
});

test('stop closes the waiting client and one being prepared', async () => {
  const m4 = [], s = createWarm({create: () => client(m4)});
  const p = s.prepare();
  s.stop(); // while it is still being prepared
  await p;  // does not throw
  await wait(20);
  assert.equal(m4.length, 1);
  assert.equal(m4.every(c => c.closed), true);

  const m6 = [], t = createWarm({create: () => client(m6)});
  await t.prepare();
  t.stop();
  assert.equal(m6[0].closed, true, 'the waiting one is closed');
});

test('step 16b: after stop() a prepare() prepares again, and an old round is closed', async () => {
  const made = [], w = createWarm({create: () => client(made)});
  await w.prepare();
  w.stop();
  assert.equal(made[0].closed, true);
  await w.prepare();
  assert.equal(made.length, 2, 'after stop() a prepare prepares again');
  const c = w.take();
  assert.equal(made.length, 2, 'the new one was waiting');
  await c.initialize();
  assert.deepEqual(made[1].seen, ['initialize', 'account/read']);

  const m2 = [], v = createWarm({create: () => client(m2)});
  const p = v.prepare();
  v.stop();
  const q = v.prepare(); // its own client; it does not wait for the one before
  await Promise.all([p, q]);
  await wait(30);
  assert.equal(m2.length, 2);
  assert.equal(m2[0].closed, true, 'the one from before the stop is closed');
  assert.equal(m2[1].closed, false);
  v.take();
  assert.equal(m2.length, 2, 'the new one was waiting');
});

test('step 16b: an old or closed waiting client is replaced in advance', async () => {
  let at = 0;
  const m3 = [], o = createWarm({create: () => client(m3), now: () => at});
  await o.prepare();
  at = 600001; // older than maxAgeMs
  await o.prepare();
  assert.equal(m3.length, 2, 'an old one is replaced in advance');
  assert.equal(m3[0].closed, true);
  o.take();
  assert.equal(m3.length, 2, 'the new one is used, no third is made');

  const m4 = [], g = createWarm({create: () => client(m4)});
  await g.prepare();
  m4[0].closed = true;
  await g.prepare();
  assert.equal(m4.length, 2, 'a closed one is replaced in advance');
});

test('take without a prepared client makes a new one; a throwing create is reported', async () => {
  const made = [], w = createWarm({create: () => client(made)});
  const c = w.take();
  assert.equal(made.length, 1);
  await c.initialize();
  assert.deepEqual(made[0].seen, ['initialize']);

  const thrown = createWarm({create: () => { throw new Error('no program'); }});
  await thrown.prepare(); // not thrown
  assert.throws(() => thrown.take(), /no program/);
});
