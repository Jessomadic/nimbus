// His voice for the small speaker of the round screen (the owner, 2026-12-29: "it's crackling and just low quality"). A speaker of 20 x 30 mm plays
// nothing below about 350 Hz: such tones only push its membrane to the end, and that is the crackling. So they are taken out, the quiet parts of a
// word are lifted, and no peak goes beyond what the amplifier can do. He is louder and cleaner with the same speaker. 24,000 per second, 16 bit, mono.
const RATE = 24000, dB = x => 10 ** (x / 20);
// The well-known formulas of Robert Bristow-Johnson.
function filter(kind, f, q, gain = 0) {
  const w = 2 * Math.PI * f / RATE, c = Math.cos(w), a = Math.sin(w) / (2 * q), A = 10 ** (gain / 40);
  const [b0, b1, b2, a0, a1, a2] = kind === 'high' ? [(1 + c) / 2, -(1 + c), (1 + c) / 2, 1 + a, -2 * c, 1 - a] : kind === 'low' ? [(1 - c) / 2, 1 - c, (1 - c) / 2, 1 + a, -2 * c, 1 - a] : [1 + a * A, -2 * c, 1 - a * A, 1 + a / A, -2 * c, 1 - a / A];
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0; return x => { const y = (b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0; x2 = x1; x1 = x; y2 = y1; y1 = y; return y; };
}
export const SMALL = {from: 330, clear: 3, threshold: -26, ratio: 3.2, lift: 15, peak: -4};
export function forSmallSpeaker(sound, {from, clear, threshold, ratio, lift, peak} = SMALL) {
  const n = Math.floor(sound.length / 2); if (!n) return sound;
  const chain = [filter('high', from, .541), filter('high', from, 1.307), filter('peak', 2700, .8, clear), filter('low', 9500, .707)], x = new Float32Array(n), up = Math.exp(-1 / (RATE * .004)), down = Math.exp(-1 / (RATE * .11)); let env = 0;
  for (let i = 0; i < n; i++) {
    let v = sound.readInt16LE(i * 2) / 32768; for (const f of chain) v = f(v); const a = Math.abs(v); env = a > env ? up * env + (1 - up) * a : down * env + (1 - down) * a;
    const over = 20 * Math.log10(env + 1e-6) - threshold; x[i] = v * dB(lift - (over > 0 ? over * (1 - 1 / ratio) : 0));
  }
  // The limiter looks 3 ms ahead, so a peak is turned down before it comes and never cut off.
  const top = dB(peak), ahead = Math.round(RATE * .003), back = Math.exp(-1 / (RATE * .06)), out = Buffer.allocUnsafe(n * 2), hold = new Float32Array(n + ahead).fill(1); for (let i = 0; i < n; i++) { const a = Math.abs(x[i]); if (a > top) { const g = top / a; for (let k = Math.max(0, i - ahead); k <= i; k++) if (hold[k] > g) hold[k] = g; } }
  let g = 1; for (let i = 0; i < n; i++) { g = Math.min(hold[i], 1 - (1 - g) * back); const v = Math.max(-top, Math.min(top, x[i] * g)); out.writeInt16LE(Math.round(v * 32767), i * 2); }
  return out;
}
