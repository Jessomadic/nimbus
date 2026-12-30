// Lumos Display, step 11 and 20: when he has finished talking.
// createEndpoint({quietMs = 660, startMs = 6000, mostMs = 15000,
//                 pauseMs = 300}) returns
// {feed(samples)}; samples is an Int16Array of 960 values, 60 ms at 16,000
// per second. feed answers 'waiting' while nobody has spoken, 'nothing' when
// that lasts startMs, 'speech' while somebody speaks or has just paused, and
// 'end' when it has been quiet for quietMs after speech or after mostMs
// altogether. After 'end' or 'nothing' it keeps this answer. Step 20 (B):
// after speech has begun, feed answers 'pause' once as soon as it has been
// quiet for pauseMs, then 'speech' again until 'end'; a loud piece after a
// pause lets the next pause be told again.
//
// How it decides (rule B): the loudness of a piece is 20*log10(rms/32768) in
// dB; the last 50 pieces are kept. The noise of the room is their 10 percent
// value, at least -65 and at most -30 dB; the voice is the 95 percent value
// of the last 40. A piece is loud when it is more than 9 dB above the noise,
// above -50 dB and not more than 24 dB below the voice. This is decided anew
// for all kept pieces each time, because the noise is only known after a
// moment. Speech has begun when among the last 12 pieces two loud ones lie
// at most 4 apart; the quiet time counts from the last loud piece.
// Step 38/38b: the object also has cut(): true when the end came because of
// mostMs while it had NOT been quiet for quietMs, so he was cut off — mid-speech
// or in a pause between two words.
// Step 39: lastLoud() gives lastLoudMs, when the last loud piece ended.

const PIECE_MS = 60; // 960 samples at 16,000 per second

// The p percent value of the numbers: sort them and take one below.
function pct(values, p) {
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
}

export function createEndpoint({quietMs = 660, startMs = 6000, mostMs = 15000, pauseMs = 300} = {}) {
  const win = []; // the loudness in dB of the last 50 pieces
  let state = 'waiting';
  let pieces = 0; // pieces fed so far
  let lastLoudMs = -1; // when the last loud piece ended
  let paused = false; // the pause has already been told
  let cutOff = false; // step 38b: the end came from mostMs before quietMs of quiet

  function feed(samples) {
    if (state === 'end' || state === 'nothing') return state; // keeps its answer
    let sum = 0;
    for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
    const rms = Math.sqrt(sum / samples.length);
    win.push(rms > 0 ? Math.max(-100, 20 * Math.log10(rms / 32768)) : -100);
    if (win.length > 50) win.shift();
    pieces++;
    const elapsed = pieces * PIECE_MS;

    // The noise of the room and the voice, and the loud pieces (rule B).
    const noise = Math.min(-30, Math.max(-65, pct(win, 10)));
    const voice = pct(win.slice(-40), 95);
    const loud = win.map(d => d > noise + 9 && d > -50 && d >= voice - 24);
    // The quiet time counts from the last loud piece; its end in ms.
    for (let i = loud.length - 1; i >= 0; i--) {
      if (loud[i]) { lastLoudMs = (pieces - loud.length + i + 1) * PIECE_MS; break; }
    }

    if (state === 'waiting') {
      // Speech has begun: two loud pieces among the last 12, at most 4 apart.
      let started = false;
      for (let i = Math.max(0, loud.length - 12); i < loud.length && !started; i++) {
        if (!loud[i]) continue;
        for (let j = i + 1; j <= Math.min(i + 4, loud.length - 1); j++) {
          if (loud[j]) { started = true; break; }
        }
      }
      if (started) state = 'speech';
      else if (elapsed >= startMs) { state = 'nothing'; return state; }
      else if (elapsed >= mostMs) { state = 'end'; return state; }
    }
    if (state === 'speech') {
      // Step 20 (B): the pause is told once; a loud piece arms it again.
      // Step 38b: quietMs is looked at first, mostMs after it. He has finished
      // only when it was quiet for quietMs; an end from mostMs that is not that
      // quiet means he was cut off, even in a pause between two words.
      if (elapsed >= mostMs) {
        state = 'end';
        cutOff = elapsed - lastLoudMs < quietMs;
      } else if (elapsed - lastLoudMs >= quietMs) state = 'end';
      else if (loud[loud.length - 1]) paused = false;
      else if (!paused && elapsed - lastLoudMs >= pauseMs) { paused = true; return 'pause'; }
    }
    return state;
  }

  return {feed, cut: () => cutOff, lastLoud: () => lastLoudMs}; // step 38/39
}
