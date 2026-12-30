// Tests of runtime/voice/player.js (steps 12 and 12b). The clock belongs to
// the test: a fake `now`, `later` and `cancel` drive every timer, no real waiting.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createPlayer} from '../runtime/voice/player.js';

const settle = async () => { for (let i = 0; i < 30; i++) await new Promise(r => setImmediate(r)); };

// A clock the test moves by hand: timers fire in order when `go` runs.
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

// 16-bit mono sound at 24,000 per second, `ms` long, every sample `v`.
const pcm = (ms, v = 1000) => {
  const b = Buffer.alloc(ms * 24 * 2);
  for (let i = 0; i < b.length; i += 2) b.writeInt16LE(v, i);
  return b;
};

const setup = (speak, o = {}) => {
  const c = clock(), log = [], encoded = [];
  const p = createPlayer({
    connection: {send: m => log.push({at: c.now(), m}), sound: s => log.push({at: c.now(), s})},
    speak,
    encode: x => { assert.ok(x instanceof Int16Array && x.length === 1440, 'encode gets 1440 samples'); encoded.push(Int16Array.from(x)); return {n: encoded.length}; },
    now: c.now, later: c.later, cancel: c.cancel, ...o,
  });
  return {c, p, log, encoded, packets: () => log.filter(l => l.s), marks: () => log.filter(l => l.m).map(l => l.m.state)};
};

const ended = async p => { let v = null; p.done.then(x => { v = x; }); await settle(); return v; };

test('start, sentence_start, eight packets at once, then one every 60 ms, stop when heard', async () => {
  const s = setup(async () => pcm(1200)); // 20 packets of 60 ms
  s.p.say('Hello there.');
  s.p.finish();
  await settle();
  assert.deepEqual(s.log.slice(0, 2).map(l => l.m), [{type: 'tts', state: 'start'}, {type: 'tts', state: 'sentence_start', text: 'Hello there.'}]);
  assert.equal(s.packets().length, 8, 'the first eight packets go out at once');
  assert.equal(s.p.talking(), true);
  await s.c.go(59);
  assert.equal(s.packets().length, 8, 'nothing before 60 ms');
  await s.c.go(1);
  assert.equal(s.packets().length, 9, 'packet 8 at 60 ms');
  await s.c.go(660);
  assert.equal(s.packets().length, 20, 'one packet every 60 ms');
  assert.equal(await ended(s.p), null, 'the screen still plays');
  await s.c.go(400);
  assert.equal(await ended(s.p), null, 'too early: the last packet has not been heard');
  await s.c.go(200);
  assert.equal(await ended(s.p), 'played', 'stop when the last packet has been heard');
  assert.deepEqual(s.marks(), ['start', 'sentence_start', 'stop']);
  assert.equal(s.p.talking(), false);
  assert.equal(s.c.timers.size, 0, 'no timer stays');
});

test('two sentences: the next is asked for early, silence in between, the last packet is filled up', async () => {
  const asked = [], s = setup(async t => { asked.push(t); return pcm(t === 'One.' ? 90 : 600, t === 'One.' ? 1000 : 2000); }, {ahead: 4});
  s.p.say('One.');
  s.p.say('Two.');
  s.p.finish();
  await settle();
  assert.deepEqual(asked.slice(0, 2), ['One.', 'Two.'], 'the next sentence is asked for early');
  await s.c.go(4000);
  assert.equal(await ended(s.p), 'played');
  assert.deepEqual(asked, ['One.', 'Two.']);
  assert.deepEqual(s.marks(), ['start', 'sentence_start', 'sentence_start', 'stop']);
  const loud = s.encoded.map(x => [x[0], x[1439]]);
  assert.deepEqual(loud.slice(0, 5), [[1000, 1000], [1000, 0], [0, 0], [0, 0], [2000, 2000]], 'filled up, then 120 ms of silence');
  const at = s.packets().map(l => l.at);
  for (let i = 4; i < at.length; i++) assert.ok(at[i] >= (i - 3) * 60, `packet ${i} came too early: ${at[i]}`);
  assert.ok(at.at(-1) <= (at.length - 4) * 60, 'packets are not late either');
});

test('only two speak calls run at the same time', async () => {
  let open = 0, most = 0;
  const s = setup(async () => { open++; most = Math.max(most, open); await new Promise(r => setImmediate(r)); open--; return pcm(300); });
  for (let i = 0; i < 6; i++) s.p.say('S' + i + '.');
  s.p.finish();
  await s.c.go(6000);
  assert.equal(await ended(s.p), 'played');
  assert.ok(most <= 2, 'at most two speak calls at once, seen ' + most);
});

test('sound that comes late never piles up on the screen', async () => {
  let give;
  const s = setup(t => t === 'A.' ? Promise.resolve(pcm(240)) : new Promise(r => { give = () => r(pcm(1200)); }));
  s.p.say('A.');
  s.p.say('B.');
  s.p.finish();
  await s.c.go(3000);
  const before = s.packets().length;
  give();
  await settle();
  assert.ok(s.packets().length - before <= 8 + 2, `after a pause ${s.packets().length - before} packets came at once`);
  await s.c.go(300);
  assert.ok(s.packets().length - before <= 8 + 2 + 5);
  await s.c.go(4000);
  assert.equal(await ended(s.p), 'played');
});

test('stop ends at once', async () => {
  let signal;
  const s = setup((t, o) => { signal = o.signal; return t === 'A.' ? Promise.resolve(pcm(3000)) : new Promise((r, no) => o.signal.addEventListener('abort', () => no(o.signal.reason))); });
  s.p.say('A.');
  s.p.say('B.');
  await s.c.go(200);
  const n = s.packets().length;
  s.p.stop();
  assert.equal(await ended(s.p), 'stopped');
  assert.equal(signal.aborted, true);
  assert.deepEqual(s.marks().at(-1), 'stop');
  s.p.say('C.');
  s.p.stop();
  await s.c.go(3000);
  assert.equal(s.packets().length, n, 'no further packet');
  assert.equal(s.marks().filter(x => x === 'stop').length, 1);
  assert.equal(s.c.timers.size, 0);

  const quiet = setup(() => new Promise(() => {}));
  quiet.p.say('A.');
  await settle();
  quiet.p.stop();
  assert.equal(await ended(quiet.p), 'stopped');
  assert.deepEqual(quiet.log, [], 'nothing was started, so nothing is stopped');
});

test('the order of the sentences stays, also when a later one is ready first', async () => {
  const ms = {'One.': 900, 'Two.': 10, 'Three.': 400, 'Four.': 0};
  const s = setup(t => new Promise(r => s.c.later(() => r(pcm(180, {'One.': 1, 'Two.': 2, 'Three.': 3, 'Four.': 4}[t])), ms[t])));
  for (const t of Object.keys(ms)) s.p.say(t);
  s.p.finish();
  await s.c.go(8000);
  assert.equal(await ended(s.p), 'played');
  assert.deepEqual(s.log.filter(l => l.m?.text).map(l => l.m.text), Object.keys(ms), 'the sentences stay in the order of say');
  assert.deepEqual(s.encoded.map(x => x[0]).filter(v => v), [1, 1, 1, 2, 2, 2, 3, 3, 3, 4, 4, 4], 'the sound of the sentences is in the wrong order');
});

test('he waits for the next sentence as long as it takes', async () => {
  const s = setup(async () => pcm(300));
  s.p.say('One.');
  await s.c.go(20000);
  assert.equal(await ended(s.p), null, 'done before finish()');
  assert.deepEqual(s.marks(), ['start', 'sentence_start'], 'stop before finish()');
  const n = s.packets().length;
  s.p.say('Two.');
  await settle();
  assert.ok(s.packets().length > n && s.packets().length <= n + 10, 'the next sentence is spoken at once');
  await s.c.go(20000);
  assert.equal(await ended(s.p), null);
  s.p.finish();
  await s.c.go(1000);
  assert.equal(await ended(s.p), 'played');
  assert.deepEqual(s.marks(), ['start', 'sentence_start', 'sentence_start', 'stop']);
  assert.equal(s.c.timers.size, 0);

  const b = setup(async t => { if (t === 'Bad.') throw new Error('no voice'); return pcm(120); });
  b.p.say('Bad.');
  await b.c.go(3000);
  assert.equal(await ended(b.p), null, 'a first sentence that cannot be spoken is not the end');
  b.p.say('Good.');
  await b.c.go(500);
  assert.deepEqual(b.log.filter(l => l.m?.text).map(l => l.m.text), ['Good.']);
  b.p.finish();
  await b.c.go(500);
  assert.equal(await ended(b.p), 'played');
});

test('an error of the connection or the encoder ends only this answer', async () => {
  const lost = [];
  process.on('unhandledRejection', e => lost.push(e));
  process.on('uncaughtException', e => lost.push(e));
  try {
    for (const [name, at] of [['encode', 1], ['encode', 12], ['sound', 1], ['sound', 11], ['send', 1], ['send', 2], ['send', 3]]) {
      let n = 0, signal;
      const c = clock(), sent = [];
      const hit = k => { if (k === name && ++n >= at) throw new Error('gone'); };
      const p = createPlayer({
        connection: {send: m => { hit('send'); sent.push(m); }, sound: s => { hit('sound'); sent.push(s); }},
        speak: (t, o) => { signal = o.signal; return t === 'Slow.' ? new Promise(() => {}) : Promise.resolve(pcm(1500)); },
        encode: () => { hit('encode'); return {}; },
        now: c.now, later: c.later, cancel: c.cancel,
      });
      p.say('One.');
      p.say(name === 'send' && at === 3 ? 'Two.' : 'Slow.');
      await c.go(5000);
      let v = null;
      p.done.then(x => { v = x; });
      await settle();
      assert.equal(v, 'stopped', name + ' ' + at);
      assert.equal(signal.aborted, true, 'speak goes on after an error in ' + name);
      assert.equal(p.talking(), false);
      const k = sent.length;
      p.say('More.');
      p.finish();
      p.stop();
      await c.go(3000);
      assert.equal(sent.filter(x => x.type !== 'tts').length, sent.slice(0, k).filter(x => x.type !== 'tts').length);
      assert.equal(c.timers.size, 0, 'a timer stays after an error in ' + name);
    }
    const s = setup(t => { if (t === 'Bad.') throw new Error('at once'); return Promise.resolve(pcm(60)); });
    s.p.say('Bad.');
    s.p.say('Good.');
    s.p.finish();
    await s.c.go(1000);
    assert.equal(await ended(s.p), 'played');
    assert.deepEqual(s.log.filter(l => l.m?.text).map(l => l.m.text), ['Good.']);
    await settle();
    assert.deepEqual(lost.map(e => e.message), [], 'errors left the player');
  } finally {
    process.removeAllListeners('unhandledRejection');
    process.removeAllListeners('uncaughtException');
  }
});

test('a sentence that cannot be spoken is left out', async () => {
  const s = setup(async t => { if (t === 'Bad.') throw new Error('no voice'); return t === 'Empty.' ? Buffer.alloc(0) : pcm(120); });
  for (const t of ['Bad.', 'Good.', 'Empty.', 'Fine.']) s.p.say(t);
  s.p.finish();
  await s.c.go(3000);
  assert.equal(await ended(s.p), 'played');
  assert.deepEqual(s.log.filter(l => l.m?.text).map(l => l.m.text), ['Good.', 'Fine.']);
  const none = setup(async () => { throw new Error('no voice'); });
  none.p.say('X.');
  none.p.finish();
  await none.c.go(100);
  assert.equal(await ended(none.p), 'silent');
  assert.deepEqual(none.log, []);
  const nothing = setup(async () => pcm(60));
  nothing.p.finish();
  assert.equal(await ended(nothing.p), 'silent');
});

// Step 12c: a sentence that comes while he talks is asked for at once.
test('a sentence that comes while he talks is asked for at once', async () => {
  const asked = [];
  let open = 0, most = 0;
  let s;
  s = setup(t => {
    asked.push(t);
    open++;
    most = Math.max(most, open);
    return new Promise(r => s.c.later(() => { open--; r(pcm(3000)); }, 1000));
  });
  s.p.say('One.');
  await s.c.go(1200);
  s.p.say('Two.');
  await settle();
  assert.deepEqual(asked, ['One.', 'Two.'], 'speak for the next sentence does not wait until the current one is sent');
  s.p.say('Three.');
  await settle();
  assert.equal(asked.length, 2, 'only one sentence is made ahead');
  await s.c.go(12000);
  assert.deepEqual(asked, ['One.', 'Two.', 'Three.']);
  assert.ok(most <= 2, 'at most two speak calls at once, seen ' + most);
  s.p.finish();
  await s.c.go(6000);
  assert.equal(await ended(s.p), 'played');
  const at = s.packets().map(l => l.at);
  const gaps = at.slice(1).map((x, i) => x - at[i]);
  assert.ok(Math.max(...gaps) <= 60, 'a gap of ' + Math.max(...gaps) + ' ms between two packets');
});

// Step 12c: one number says until when the screen has sound; the stop is exact.
test('after a pause the stop comes exactly when the last packet has been heard', async () => {
  const s = setup(async t => pcm(t === 'A.' ? 300 : 1200));
  s.p.say('A.');
  await s.c.go(5000);
  const n = s.packets().length; // five packets of A.
  s.p.say('B.');
  s.p.finish();
  await settle();
  assert.equal(s.packets().length - n, 8, 'eight packets at once after a pause');
  const left = 1200 / 60 + 2; // twenty-two packets of B.
  await s.c.go(left * 60 - 1);
  assert.equal(await ended(s.p), null, 'stop came too early while the screen still plays');
  await s.c.go(1);
  assert.equal(await ended(s.p), 'played', 'stop came too late');
});

// Step 12c: the player says when nothing is heard although more will come.
test('silence is reported, short gaps are not', async () => {
  const q = [];
  let s;
  s = setup(async t => pcm(t === 'Long.' ? 1200 : 600), {onQuiet: v => q.push([v, s.c.now(), s.packets().length])});
  await s.c.go(3000);
  assert.deepEqual(q, [], 'nothing was said yet');
  s.p.say('One.');
  await s.c.go(990);
  assert.deepEqual(q, [], 'too early');
  await s.c.go(20);
  assert.deepEqual(q.map(x => x[0]), [true], '400 ms after the last sound');
  await s.c.go(5000);
  assert.equal(q.length, 1, 'reported once');
  const n = s.packets().length;
  s.p.say('Two.');
  await settle();
  assert.deepEqual(q.map(x => x[0]), [true, false]);
  assert.equal(q[1][2], n, 'reported before the next packet');
  await s.c.go(300);
  s.p.say('Long.');
  await s.c.go(600 + 120 + 1200 - 300 + 300);
  s.p.say('Two.');
  await s.c.go(100);
  assert.equal(q.length, 2, 'a gap below 400 ms is not reported');
  s.p.finish();
  await s.c.go(5000);
  assert.equal(await ended(s.p), 'played');
  assert.equal(q.length, 2, 'the end is no silence');
  assert.equal(s.c.timers.size, 0, 'no timer stays');
});

// Step 12c: an error of onQuiet is ignored; stop leaves no timer and no report.
test('an error of onQuiet is ignored and stop leaves nothing behind', async () => {
  let give;
  const w = [];
  const a = setup(t => t === 'A.' ? Promise.resolve(pcm(300)) : new Promise(r => { give = () => r(pcm(300)); }),
    {onQuiet: v => { w.push(v); throw new Error('ignored'); }});
  a.p.say('A.');
  a.p.say('B.');
  await a.c.go(2000);
  assert.deepEqual(w, [true], 'also while the sound of a sentence is being made');
  give();
  await settle();
  assert.deepEqual(w, [true, false]);
  await a.c.go(500);
  a.p.stop();
  await a.c.go(3000);
  assert.deepEqual(w, [true, false], 'nothing is reported after stop');
  assert.equal(a.c.timers.size, 0, 'no timer stays after stop');
});

// 2026-12-28: a movement can have a sound of its own, the hiccup was the first.
const effectSetup = speech => {
  const c = clock(), out = [], sent = [];
  const p = createPlayer({connection: {send: m => sent.push([c.now(), m.state ?? m.type]), sound: b => out.push([c.now(), b])}, speak: async t => speech(t, c), encode: a => Int16Array.from(a), ...c, onQuiet: q => sent.push([c.now(), 'quiet ' + q])});
  return {c, out, sent, p, all: () => out.flatMap(([, b]) => [...b])};
};
test('the sound of a movement is mixed in from the next packet, together with his voice', async () => {
  const x = effectSetup(() => pcm(600, 1000)); const fx = new Int16Array(2880).fill(500); assert.equal(x.p.effect(fx), 0);
  x.p.say('Hello.'); x.p.finish(); await x.c.go(2000); const a = x.all();
  assert.equal(a[0], 1500); assert.equal(a[2879], 1500); assert.equal(a[2880], 1000); assert.equal(await x.p.done, 'played'); assert.equal(a.length, 14400);
});
test('it goes on to its end when he said less, and in a pause between two sentences', async () => {
  const x = effectSetup(() => pcm(120, 1000)); x.p.effect(new Int16Array(24000).fill(500)); x.p.say('Hi.'); x.p.finish(); await x.c.go(3000);
  const a = x.all(); assert.equal(a.length, 24480); assert.equal(a[2880], 500); assert.equal(a[23999], 500); assert.equal(await x.p.done, 'played');
  const y = effectSetup((t, c) => t === 'One.' ? pcm(120, 1000) : new Promise(r => c.later(() => r(pcm(120, 1000)), 900))); y.p.effect(new Int16Array(24000 * 2).fill(500)); y.p.say('One.'); await y.c.go(100); y.p.say('Two.'); y.p.finish(); await y.c.go(4000);
  const b = y.all(), holes = b.slice(0, 48000).filter(v => v < 500).length; assert.equal(holes, 0, 'no hole in the sound'); assert.ok(b.includes(1500)); assert.ok(!y.sent.some(([, s]) => s === 'quiet true'), 'no thoughtful face in the middle of the movement'); assert.equal(await y.p.done, 'played');
});
test('while he talks it says how much later it is heard, it never gets too loud, and stop ends it', async () => {
  const x = effectSetup(() => pcm(3000, 30000)); x.p.say('Long.'); await x.c.go(300); const wait = x.p.effect(new Int16Array(24000).fill(9000)); assert.ok(wait > 0 && wait <= 480, String(wait));
  await x.c.go(600); assert.ok(x.all().includes(32767) && !x.all().some(v => v < 0)); x.p.stop(); const n = x.out.length; await x.c.go(3000); assert.equal(x.out.length, n); assert.equal(await x.p.done, 'stopped'); assert.equal(x.p.effect(new Int16Array(9)), 0);
});
