// His voice for the small speaker: no low tones, no peak beyond the limit, louder where the speaker can play.
import test from 'node:test';
import assert from 'node:assert/strict';
import {forSmallSpeaker, SMALL} from '../runtime/voice/small-speaker.js';

const N = 24000, tone = (f, a) => { const b = Buffer.alloc(N * 2); for (let i = 0; i < N; i++) b.writeInt16LE(Math.round(a * 32767 * Math.sin(2 * Math.PI * f * i / N)), i * 2); return b; };
const level = (b, from = N / 4) => { let s = 0, p = 0, n = 0; for (let i = from; i < b.length / 2; i++) { const x = b.readInt16LE(i * 2) / 32768; s += x * x; p = Math.max(p, Math.abs(x)); n++; } return {mean: 10 * Math.log10(s / n + 1e-12), peak: 20 * Math.log10(p + 1e-9)}; };
test('tones that only push the membrane are gone, the others are louder', () => {
  assert.ok(level(forSmallSpeaker(tone(100, .5))).mean < level(tone(100, .5)).mean - 15); assert.ok(level(forSmallSpeaker(tone(1000, .05))).mean > level(tone(1000, .05)).mean + 8, 'a quiet one is lifted');
  const loud = level(forSmallSpeaker(tone(1500, .95))).mean - level(forSmallSpeaker(tone(1500, .05))).mean; assert.ok(loud < 12, 'loud and quiet come closer together: ' + loud);
});
test('never beyond the limit, also with the loudest sound; the length stays', () => {
  for (const b of [tone(440, 1), tone(3000, 1), Buffer.concat([tone(800, .01), tone(800, 1)])]) { const o = forSmallSpeaker(b); assert.equal(o.length, b.length); assert.ok(level(o, 0).peak <= SMALL.peak + .05); }
  assert.equal(forSmallSpeaker(Buffer.alloc(0)).length, 0); assert.ok(forSmallSpeaker(Buffer.alloc(4800)).every(x => x === 0), 'silence stays silence');
});
