// The microphone in pieces of 60 ms, 16,000 samples a second, as the board sends them.
class Pieces extends AudioWorkletProcessor {
  constructor() { super(); this.piece = new Int16Array(960); this.n = 0; }
  process(inputs) {
    const x = inputs[0]?.[0]; if (!x) return true;
    for (const v of x) { this.piece[this.n++] = Math.max(-32768, Math.min(32767, Math.round(v * 32767))); if (this.n === 960) { this.port.postMessage(this.piece.buffer.slice(0)); this.n = 0; } }
    return true;
  }
}
registerProcessor('pieces', Pieces);
