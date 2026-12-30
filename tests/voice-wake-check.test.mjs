// Step 45: wake-check.js, tested against a program that belongs to the test.
// The fake program takes JSON lines on stdin and answers with JSON lines; the
// clock is the test's, so timers fire only when the test says so.
import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {createWakeCheck} from '../runtime/voice/wake-check.js';

const settle = async () => { for (let i = 0; i < 40; i++) await new Promise(r => setImmediate(r)); };
const clock = () => {
  let at = 0, id = 0;
  const timers = new Map();
  return {
    now: () => at,
    later: (f, ms) => { timers.set(++id, {f, at: at + Math.max(0, ms || 0)}); return id; },
    cancel: n => timers.delete(n),
    timers,
    async go(ms) {
      const end = at + ms;
      for (;;) {
        await settle();
        const n = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
        if (!n) break;
        at = Math.max(at, n[1].at);
        timers.delete(n[0]);
        n[1].f();
      }
      at = end;
      await settle();
    },
  };
};
// A program that belongs to the test: one instance per spawn, JSON lines in, JSON lines out.
const program = () => {
  const all = [], spawnImpl = (cmd, args, opt) => {
    const c = new EventEmitter();
    Object.assign(c, {cmd, args, opt, stdin: new PassThrough(), stdout: new PassThrough(), got: [], killed: 0});
    c.kill = () => { c.killed++; c.emit('exit', 0); };
    let t = '';
    c.stdin.on('data', d => { t += d; for (let i; (i = t.indexOf('\n')) >= 0;) { c.got.push(JSON.parse(t.slice(0, i))); t = t.slice(i + 1); } });
    c.say = m => c.stdout.write(JSON.stringify(m) + '\n');
    all.push(c);
    return c;
  };
  return {all, spawnImpl};
};
const wc = async (o = {}) => {
  const p = program(), c = clock(), log = [];
  const w = createWakeCheck({python: 'py.exe', model: 'm.onnx', spawnImpl: p.spawnImpl, now: c.now, later: c.later, cancel: c.cancel, log: {warn: (...a) => log.push(a.join(' '))}});
  w.start();
  await settle();
  if (!o.notReady) { p.all[0].say({ready: true}); await settle(); }
  return {w, p, c, log, py: p.all[0]};
};
const watch = r => { const x = {v: 'open'}; r.then(v => { x.v = v; }); return x; };
const piece = (n = 960, v = 5) => new Int16Array(n).fill(v);

test('the program is started once, hidden and isolated; without it there is no check', async () => {
  const x = await wc({notReady: true}), c = x.py;
  assert.equal(x.w.ready(), false);
  assert.equal(x.w.open(), null); // not ready: no check
  assert.equal(x.p.all.length, 1);
  assert.equal(c.cmd, 'py.exe');
  assert.equal(c.args[0], '-I');
  assert.match(c.args[1], /wake-check\.py$/);
  assert.equal(c.args[2], 'm.onnx');
  assert.equal(c.opt.windowsHide, true);
  assert.deepEqual(c.opt.stdio, ['pipe', 'pipe', 'ignore']);
  c.say({ready: true});
  await settle();
  assert.equal(x.w.ready(), true);
  assert.ok(x.w.open());
});

test('yes as soon as one score reaches the threshold; close once, nothing more', async () => {
  const x = await wc(), k = x.w.open(), r = watch(k.result), a = piece(960, -300);
  k.feed(a); k.feed(a);
  await settle();
  assert.equal(x.py.got.length, 2); // one pcm line per feed, same id
  const id = x.py.got[0].id;
  assert.equal(x.py.got[1].id, id);
  const back = Buffer.from(x.py.got[0].pcm, 'base64');
  assert.equal(back.length, 1920);
  assert.equal(back.readInt16LE(100), -300);
  x.py.say({id, best: .39});
  await settle();
  assert.equal(r.v, 'open'); // below the threshold
  x.py.say({id, best: .4});
  await settle();
  assert.equal(r.v, true);
  assert.deepEqual(x.py.got.at(-1), {id, close: true}); // close once after the result
  k.feed(a);
  await settle();
  assert.equal(x.py.got.length, 3, 'nothing is sent after the answer');
});

test('a part of a larger buffer is sent right', async () => {
  const x = await wc(), k = x.w.open(), big = new Int16Array(3000);
  big.fill(7, 1000, 1960);
  k.feed(big.subarray(1000, 1960));
  await settle();
  const b = Buffer.from(x.py.got[0].pcm, 'base64');
  assert.equal(b.length, 1920);
  assert.equal(b.readInt16LE(0), 7);
});

test('no after 2.8 s of sound, or when it ends; only when every answer is there', async () => {
  const x = await wc(), k = x.w.open(), r = watch(k.result);
  for (let i = 0; i < 47; i++) k.feed(piece()); // 47 * 60 ms = 2820 ms >= mostMs
  await settle();
  const id = x.py.got[0].id;
  for (let i = 0; i < 46; i++) x.py.say({id, best: .1});
  await settle();
  assert.equal(r.v, 'open'); // one answer still missing
  x.py.say({id, best: .1});
  await settle();
  assert.equal(r.v, false);
  const q = x.w.open(), s = watch(q.result);
  q.feed(piece()); q.end();
  await settle();
  assert.equal(s.v, 'open'); // the answer of the fed piece is still missing
  x.py.say({id: x.py.got.at(-1).id, best: .2});
  await settle();
  assert.equal(s.v, false); // ended and every answer is there
  const e = x.w.open(), t = watch(e.result);
  e.end();
  await settle();
  assert.equal(t.v, false); // end() without a missing answer: false at once
});

test('no answer within 1.5 s, or the program ends: nobody can say', async () => {
  const x = await wc(), k = x.w.open(), r = watch(k.result);
  k.feed(piece());
  await x.c.go(1400);
  assert.equal(r.v, 'open');
  await x.c.go(200);
  assert.equal(r.v, null); // the waitMs timer fired
  const q = x.w.open(), s = watch(q.result);
  q.feed(piece());
  x.py.emit('exit', 1); // the program ends
  await settle();
  assert.equal(s.v, null);
  assert.equal(x.w.ready(), false);
  await x.c.go(1000);
  assert.equal(x.w.open(), null);
  assert.equal(x.p.all.length, 1, 'not started again and again'); // less than againMs
  await x.c.go(31000);
  assert.equal(x.w.open(), null); // a new program, but not ready yet
  assert.equal(x.p.all.length, 2);
  x.p.all[1].say({ready: true});
  await settle();
  assert.ok(x.w.open());
  assert.equal(x.c.timers.size, 0, 'no timer is left');
});

test('two checks at a time do not mix; stop ends all', async () => {
  const x = await wc(), a = x.w.open(), b = x.w.open(), ra = watch(a.result), rb = watch(b.result);
  a.feed(piece()); b.feed(piece());
  await settle();
  const [ia, ib] = x.py.got.map(m => m.id);
  assert.notEqual(ia, ib); // its own id
  x.py.say({id: ib, best: .9});
  await settle();
  assert.deepEqual([ra.v, rb.v], ['open', true]); // the other waits on
  x.w.stop();
  await settle();
  assert.equal(ra.v, null);
  assert.ok(x.py.killed, 'the program is ended with kill()');
  assert.equal(x.w.open(), null); // for ever after stop()
  assert.equal(x.p.all.length, 1);
});

test('a program that does not exist breaks nothing', async () => {
  const lost = [], on = e => lost.push(e);
  process.on('unhandledRejection', on);
  process.on('uncaughtException', on);
  try {
    const w = createWakeCheck({python: 'F:/not/there.exe', model: 'x.onnx', log: {warn() {}}});
    w.start();
    await new Promise(r => setTimeout(r, 300));
    assert.equal(w.open(), null);
    w.stop();
    assert.deepEqual(lost, []);
  } finally {
    process.off('unhandledRejection', on);
    process.off('uncaughtException', on);
  }
});

// Two faults found while reading step 45.
{
  const {EventEmitter: Emitter} = await import('node:events'), {PassThrough: Pipe} = await import('node:stream');
  const made = [], quiet = {warn() {}};
  const spawnImpl = () => { const c = new Emitter(); c.stdin = new Pipe(); c.stdout = new Pipe(); c.kill = () => {}; made.push(c); return c; };
  const turn = () => new Promise(r => setTimeout(r, 5));
  test('a frozen program is noticed although more sound comes', async () => {
    let at = 0, id = 0; const timers = new Map();
    const w = createWakeCheck({python: 'p', model: 'm', spawnImpl, log: quiet, now: () => at, later: (f, ms) => { timers.set(++id, {f, at: at + ms}); return id; }, cancel: n => timers.delete(n)});
    w.start(); made.at(-1).stdout.write('{"ready":true}\n'); await turn();
    const k = w.open(); let v = 'open'; k.result.then(x => { v = x; });
    for (let i = 0; i < 30; i++) { k.feed(new Int16Array(960)); at += 60; for (const [n, t] of [...timers]) if (t.at <= at) { timers.delete(n); t.f(); } }
    await turn(); assert.equal(v, null, '1.8 s without a single answer');
  });
  test('a program that could not start is tried again later', async () => {
    let at = 0; const w = createWakeCheck({python: 'p', model: 'm', spawnImpl, log: quiet, now: () => at}), before = made.length;
    w.start(); made.at(-1).emit('error', new Error('ENOENT')); await turn();
    assert.equal(w.open(), null); assert.equal(made.length, before + 1); at = 31000; assert.equal(w.open(), null); assert.equal(made.length, before + 2);
    w.stop();
  });
}
