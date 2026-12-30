// Tests of runtime/voice/endpoint.js (Lumos Display, step 11).
// Sound is made here: 16,000 per second, pieces of 960 samples (60 ms).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createEndpoint} from '../runtime/voice/endpoint.js';

const SOUNDS = 'F:/Nimbus/data/projects/lumos-display/steps/sounds/';
// A quiet room: little noise, so the loudness of a piece is easy to reason about.
const quietPiece = (amp = 8) => { const p = new Int16Array(960); for (let i = 0; i < 960; i++) p[i] = amp * Math.sin(i * 0.7); return p; };
// A loud voice: a tone of about -12 dB, far above the room.
const loudPiece = (phase = 0) => { const p = new Int16Array(960); for (let i = 0; i < 960; i++) p[i] = Math.round(8000 * Math.sin((i + phase) * 0.05)); return p; };
// Feeds pieces until the endpoint gives a final answer; returns ms and answers.
function untilDone(ep, pieces) {
  const seen = [];
  for (let k = 0; k < pieces.length; k++) {
    const r = ep.feed(pieces[k]);
    seen.push(r);
    if (r === 'end' || r === 'nothing') return {r, ms: (k + 1) * 60, seen};
  }
  return {r: seen.at(-1), ms: null, seen};
}

test('nobody speaks: nothing after startMs, and it keeps its answer', () => {
  const ep = createEndpoint();
  const x = untilDone(ep, Array.from({length: 130}, () => quietPiece()));
  assert.equal(x.r, 'nothing');
  assert.ok(Math.abs(x.ms - 6000) <= 60, `nothing at ${x.ms} ms`);
  assert.equal(ep.feed(loudPiece()), 'nothing'); // keeps its answer
});

test('speech then a pause: end soon after the last loud piece', () => {
  const ep = createEndpoint();
  const pieces = [...Array.from({length: 20}, () => quietPiece()), // 1200 ms room
    ...Array.from({length: 30}, (_, i) => loudPiece(i * 960)),      // 1800 ms voice
    ...Array.from({length: 40}, () => quietPiece())];                // room again
  const seen = [];
  let endAt = null;
  for (let k = 0; k < pieces.length && endAt === null; k++) {
    const r = ep.feed(pieces[k]);
    seen.push(r);
    if (r === 'end') endAt = (k + 1) * 60;
  }
  assert.ok(seen.includes('speech'), 'speech was seen');
  assert.ok(seen.includes('waiting'), 'waiting was seen');
  const voiceEnd = 20 * 60 + 30 * 60; // ms when the voice stopped
  assert.ok(endAt !== null, 'it ended');
  assert.ok(endAt >= voiceEnd + 700 - 60 && endAt <= voiceEnd + 700 + 120, `end at ${endAt}, voice ended at ${voiceEnd}`);
});

test('one short click is not speech', () => {
  const ep = createEndpoint();
  const pieces = [...Array.from({length: 10}, () => quietPiece()), loudPiece(),
    ...Array.from({length: 120}, () => quietPiece())];
  const x = untilDone(ep, pieces);
  assert.equal(x.r, 'nothing'); // a single loud piece does not start speech
  assert.ok(!x.seen.includes('speech'));
});

test('mostMs ends a request that never stops', () => {
  const ep = createEndpoint({mostMs: 3000});
  const x = untilDone(ep, Array.from({length: 80}, (_, i) => loudPiece(i * 960)));
  assert.equal(x.r, 'end');
  assert.ok(x.ms <= 3060, `end at ${x.ms} ms`);
  assert.equal(ep.feed(loudPiece()), 'end'); // keeps its answer
});

test('quietMs can be shorter', () => {
  const ep = createEndpoint({quietMs: 300});
  const pieces = [...Array.from({length: 20}, () => quietPiece()),
    ...Array.from({length: 20}, (_, i) => loudPiece(i * 960)),
    ...Array.from({length: 30}, () => quietPiece())];
  const x = untilDone(ep, pieces);
  assert.equal(x.r, 'end');
  const voiceEnd = 40 * 60;
  assert.ok(x.ms >= voiceEnd + 300 - 60 && x.ms <= voiceEnd + 300 + 120, `end at ${x.ms}`);
});

test('step 20: a pause is told once, and again after more speech', () => {
  const QUIET = new Int16Array(960), LOUD = new Int16Array(960).map((_, i) => (i % 2 ? 6000 : -6000));
  const ep = createEndpoint(), feed = (x, n) => Array.from({length: n}, () => ep.feed(x));
  feed(QUIET, 5); feed(LOUD, 10);
  const first = feed(QUIET, 6);
  assert.equal(first.filter(r => r === 'pause').length, 1);
  assert.ok(first.indexOf('pause') >= 4 && first.indexOf('pause') <= 5, 'after about 300 ms: ' + first);
  assert.ok(!feed(LOUD, 5).includes('pause'));
  const second = feed(QUIET, 14);
  assert.equal(second.filter(r => r === 'pause').length, 1);
  assert.ok(second.includes('end'));
  assert.ok(second.indexOf('end') >= 10 && second.indexOf('end') <= 11, 'the end after 660 ms: ' + second);
  assert.equal(ep.feed(LOUD), 'end');
});

test('step 38: cut tells whether the end came from mostMs while he spoke', () => {
  // Cut off: mostMs ends the listening while the last piece is still loud.
  const ep = createEndpoint({mostMs: 3000});
  assert.equal(ep.cut(), false, 'before any end');
  for (let i = 0; i < 5; i++) ep.feed(quietPiece());
  let r;
  for (let i = 0; i < 60; i++) r = ep.feed(loudPiece(i * 960));
  assert.equal(r, 'end');
  assert.equal(ep.cut(), true, 'he was still speaking');
  // Not cut off: the end came from the quiet after his voice.
  const y = createEndpoint();
  for (let i = 0; i < 5; i++) y.feed(quietPiece());
  for (let i = 0; i < 20; i++) y.feed(loudPiece(i * 960));
  let r2;
  for (let i = 0; i < 20; i++) r2 = y.feed(quietPiece());
  assert.equal(r2, 'end');
  assert.equal(y.cut(), false);
  // 'nothing' is no end of speech, so nothing is cut.
  const z = createEndpoint();
  for (let i = 0; i < 130; i++) z.feed(quietPiece());
  assert.equal(z.cut(), false);
});

test('step 38b: cut off in a pause between two words', () => {
  // The limit comes while there is a quiet pause: he was still cut off.
  const QUIET = new Int16Array(960);
  const LOUD = Int16Array.from({length: 960}, (_, i) => 9000 * Math.sin(i / 3));
  const run = quiet => {
    const e = createEndpoint({mostMs: 6000});
    let r;
    for (let i = 0; i < 5; i++) e.feed(QUIET);
    for (let i = 5; i < 100 - quiet; i++) r = e.feed(LOUD);
    for (let i = 0; i < quiet; i++) r = e.feed(QUIET);
    assert.equal(r, 'end');
    assert.equal(e.cut(), true, quiet * 60 + ' ms of quiet at the limit');
  };
  for (const n of [1, 2, 5, 10]) run(n); // 60, 120, 300 and 600 ms of quiet
});

test('step 38b: cut off while he speaks', () => {
  const ep = createEndpoint({mostMs: 3000});
  for (let i = 0; i < 5; i++) ep.feed(quietPiece());
  let r;
  for (let i = 0; i < 60; i++) r = ep.feed(loudPiece(i * 960));
  assert.equal(r, 'end');
  assert.equal(ep.cut(), true, 'he was still speaking');
});

test('step 38b: finished exactly at the limit is not a cut', () => {
  // quiet for quietMs (11 pieces of 60 ms = 660 ms) exactly when mostMs ends.
  const QUIET = new Int16Array(960);
  const LOUD = Int16Array.from({length: 960}, (_, i) => 9000 * Math.sin(i / 3));
  const e = createEndpoint({mostMs: 6000});
  let r;
  for (let i = 0; i < 5; i++) e.feed(QUIET);
  for (let i = 5; i < 89; i++) r = e.feed(LOUD);
  for (let i = 0; i < 11; i++) r = e.feed(QUIET);
  assert.equal(r, 'end');
  assert.equal(e.cut(), false, 'he had finished for quietMs');
});

test('a real spoken request ends soon after the voice', () => {
  const b = fs.readFileSync(SOUNDS + '2-00.raw');
  const sound = new Int16Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
  let last = 0;
  for (let i = 0; i < sound.length; i++) if (Math.abs(sound[i]) > 700) last = i;
  const ep = createEndpoint();
  const seen = [];
  let endAt = null;
  const total = Math.ceil((sound.length + 16000) / 960); // the request, then room
  for (let k = 0; k < total && endAt === null; k++) {
    const p = new Int16Array(960);
    for (let i = 0; i < 960; i++) {
      const n = k * 960 + i;
      p[i] = n < sound.length ? sound[n] : Math.round(8 * Math.sin(n * 0.7));
    }
    const r = ep.feed(p);
    seen.push(r);
    if (r === 'end') endAt = (k + 1) * 60;
  }
  assert.ok(seen.includes('speech'), 'speech was seen');
  assert.ok(endAt !== null, 'it ended');
  const voiceEnd = last / 16;
  assert.ok(endAt > voiceEnd + 350, 'not too early');
  assert.ok(endAt < voiceEnd + 1250, `not too late: ${endAt} vs ${voiceEnd}`);
});
