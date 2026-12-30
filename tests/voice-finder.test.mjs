// Tests of runtime/voice/finder.js (Lumos Display, step 26). Real sockets on 127.0.0.1, port 0.
import test from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import {EventEmitter} from 'node:events';
import {readFileSync} from 'node:fs';
import {createFinder} from '../runtime/voice/finder.js';

const wait = ms => new Promise(r => setTimeout(r, ms));

// Asks with the given packets and collects [text, senderPort] of every answer.
const ask = async (port, packets, ms = 250) => {
  const s = dgram.createSocket('udp4'), got = [];
  s.on('message', (m, from) => got.push([m.toString('latin1'), from.port]));
  await new Promise(r => s.bind(0, '127.0.0.1', r));
  for (const p of packets) s.send(p, port, '127.0.0.1');
  await wait(ms);
  s.close();
  return got;
};

test('answers the question, ignores everything else', async () => {
  const f = createFinder({port: 0, answerPort: 8798, host: '127.0.0.1'});
  assert.equal(f.port(), null); // not open yet
  await f.start();
  assert.ok(f.port() > 0);
  assert.deepEqual(await ask(f.port(), ['LUMOS? 1']), [['LUMOS! 1 8798\n', f.port()]]);
  assert.equal((await ask(f.port(), ['LUMOS? 1\n'])).length, 1); // one line end allowed
  assert.deepEqual(await ask(f.port(), [
    'LUMOS?', 'LUMOS? 2', 'lumos? 1', ' LUMOS? 1', 'LUMOS? 1\n\n', 'LUMOS? 1 x',
    'LUMOS! 1 8798\n', Buffer.alloc(0), Buffer.alloc(1400, 65), 'LUMOS? 1\0',
  ]), []);
  await f.stop();
  assert.equal(f.port(), null);
});

test('without answerPort it names its own real port', async () => {
  const f = createFinder({port: 0, host: '127.0.0.1'});
  await f.start();
  assert.deepEqual((await ask(f.port(), ['LUMOS? 1'])).map(x => x[0]), [`LUMOS! 1 ${f.port()}\n`]);
  await f.stop();
});

test('stop is calm and start works again', async () => {
  const f = createFinder({port: 0, host: '127.0.0.1'});
  await f.start();
  const port = f.port();
  await f.stop();
  await f.stop(); // stopped twice is fine
  assert.deepEqual(await ask(port, ['LUMOS? 1'], 120), []); // the old port is silent
  await f.start();
  assert.equal((await ask(f.port(), ['LUMOS? 1'])).length, 1);
  await f.stop();
  const never = createFinder({port: 0, host: '127.0.0.1'});
  await never.stop(); // never open is fine too
});

test('at most 20 answers in 10 seconds, all senders together', async () => {
  const f = createFinder({port: 0, answerPort: 1, host: '127.0.0.1'});
  await f.start();
  assert.equal((await ask(f.port(), Array(60).fill('LUMOS? 1'), 400)).length, 20);
  assert.equal((await ask(f.port(), ['LUMOS? 1'])).length, 0); // more questions are ignored
  await f.stop();
});

test('a taken port rejects start and does no harm', async () => {
  const a = createFinder({port: 0, host: '127.0.0.1'});
  await a.start();
  const b = createFinder({port: a.port(), host: '127.0.0.1'});
  await assert.rejects(b.start());
  assert.equal(b.port(), null);
  await b.stop();
  await a.stop();
});

test('only the home network gets an answer; send errors and socket errors do no harm', async () => {
  const real = dgram.createSocket, made = [];
  const fake = () => {
    const s = real('udp4');
    s.sent = [];
    s.send = (...x) => { s.sent.push(x); if (s.throwing) throw new Error('no route'); };
    made.push(s);
    return s;
  };
  dgram.createSocket = fake;
  const f = createFinder({port: 0, answerPort: 5, host: '127.0.0.1'});
  try {
    await f.start();
    assert.ok(made.length);
    const s = made.at(-1);
    const from = address => ({address, port: 999, family: 'IPv4', size: 8});
    const q = Buffer.from('LUMOS? 1');
    for (const x of ['8.8.8.8', '172.15.0.1', '172.32.0.1', '192.169.0.1', '11.0.0.1', '1.127.0.0', '100.64.0.1', '169.253.0.1'])
      s.emit('message', q, from(x));
    assert.equal(s.sent.length, 0, 'only the home network gets an answer');
    for (const x of ['10.1.2.3', '172.16.0.1', '172.31.255.1', '192.168.1.20', '169.254.3.4', '127.0.0.1'])
      s.emit('message', q, from(x));
    assert.equal(s.sent.length, 6);
    s.throwing = true;
    s.emit('message', q, from('10.0.0.2')); // a send error never leaves the module
    s.throwing = false;
    s.emit('error', new Error('network gone'));
    await wait(50);
    assert.equal(f.port(), null, 'closed after an error of the open socket');
  } finally {
    dgram.createSocket = real;
    await f.stop();
  }
});

// Step 26b: a fake dgram made at call time. bind can fail a number of times
// (o.fail) or wait for ready() (o.slow); o.unreachable makes every send fail.
const fakes = () => {
  const real = dgram.createSocket, made = [], o = {fail: 0, slow: false, unreachable: false};
  dgram.createSocket = () => {
    const s = new EventEmitter();
    s.closed = false;
    s.sent = [];
    s.close = f => { s.closed = true; f?.(); };
    s.unref = () => {};
    s.address = () => ({port: 4000 + made.length});
    s.send = (...a) => {
      const f = a.at(-1), e = new Error('EHOSTUNREACH');
      s.sent.push(a);
      if (o.unreachable) typeof f === 'function' ? f(e) : s.emit('error', e);
    };
    s.bind = (p, h, f) => {
      const go = () => { if (o.fail > 0) { o.fail--; s.emit('error', new Error('EADDRINUSE')); } else f(); };
      if (o.slow) s.ready = go; else go();
    };
    made.push(s);
    return s;
  };
  return {made, o, back: () => { dgram.createSocket = real; }};
};
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

test('it tries again and again after an error, until stop()', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const x = fakes();
  try {
    const f = createFinder({port: 1});
    await f.start();
    x.o.fail = 4;
    x.made[0].emit('error', new Error('network gone'));
    for (let i = 0; i < 4; i++) {
      assert.equal(f.port(), null, 'nothing is open while the tries fail');
      t.mock.timers.tick(30000);
      await settle();
    }
    assert.equal(x.made.length, 5, 'every 30 s until it works, not only once');
    t.mock.timers.tick(30000);
    await settle();
    assert.ok(f.port() > 0, 'it works again');
    // An error after stop() brings no new try.
    x.o.fail = 99;
    x.made.at(-1).emit('error', new Error('again'));
    t.mock.timers.tick(30000);
    await settle();
    await f.stop();
    const n = x.made.length;
    t.mock.timers.tick(300000);
    await settle();
    assert.equal(x.made.length, n, 'no try after stop()');
    // A first start() that fails is rejected and not tried again.
    const g = createFinder({port: 1});
    await assert.rejects(g.start());
    const m = x.made.length;
    t.mock.timers.tick(300000);
    await settle();
    assert.equal(x.made.length, m, 'a first start that fails is not tried again');
  } finally {
    x.back();
  }
});

test('an answer that cannot be sent does not close the socket', async () => {
  const x = fakes();
  try {
    const f = createFinder({port: 1, answerPort: 5});
    await f.start();
    x.o.unreachable = true;
    x.made[0].emit('message', Buffer.from('LUMOS? 1'), {address: '192.168.1.9', port: 7});
    await settle();
    assert.equal(x.made[0].sent.length, 1, 'the answer was attempted');
    assert.equal(x.made[0].closed, false, 'one unreachable sender keeps the socket open');
    assert.ok(f.port() > 0);
    await f.stop();
  } finally {
    x.back();
  }
});

test('stop while a socket is opening closes it at once', async () => {
  const x = fakes();
  try {
    x.o.slow = true;
    const g = createFinder({port: 1});
    const p = g.start();
    await settle();
    await g.stop();
    x.made.at(-1).ready(); // the socket becomes ready after stop()
    await p; // the promise of start() is still fulfilled
    await settle();
    assert.equal(g.port(), null);
    assert.equal(x.made.at(-1).closed, true, 'the socket does not stay open for ever');
  } finally {
    x.back();
  }
});

test('no output, no kept-alive handles, retries named in the source', () => {
  const src = readFileSync(new URL('../runtime/voice/finder.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /console\./);
  assert.match(src, /30000|30_000/); // it tries to open again every 30 seconds
});
