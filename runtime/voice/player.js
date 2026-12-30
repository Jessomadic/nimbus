// Lumos Display, step 12c: the voice goes to the screen in time, in order,
// without gaps; the exact end, and silence is reported.
// One async loop walks the sentences: it waits for the next sentence (or for
// finish), waits for the sound of exactly this sentence, and sends its packets
// one after the other, each with a wait until its time. While a sentence is
// being played, the one behind it is already asked for (at most two speak
// calls at once). done is never fulfilled before finish() was called, and an
// error of encode, connection.send or connection.sound ends the player like
// stop(): no error leaves the player.
//
// createPlayer({connection, speak, encode, ahead = 8, onQuiet = () => {},
//               quietMs = 400, now = () => performance.now(),
//               later = setTimeout, cancel = clearTimeout}) returns:
//   say(text)    puts a sentence into the queue; sentences are always sent in
//                the order of say, also when a later one is ready earlier.
//   finish()     no more sentences come; `done` is fulfilled with 'played' when
//                the last sound has been heard, or with 'silent' when nothing
//                could be spoken. The player waits for a sentence as long as
//                it takes; a sentence that comes later is spoken.
//   stop()       ends at once: no further packet, the signal of the running
//                speak calls is aborted, `done` is fulfilled with 'stopped'.
//                After the end say() does nothing.
//   done         a promise that is never rejected; talking() is true from the
//                first packet until done.
//
// Sent in this order: {type:'tts', state:'start'} once before the first packet
// of all; {type:'tts', state:'sentence_start', text} before the first packet of
// each sentence; then the packets, the last one of a sentence filled with zeros
// up to 1,440 samples and two packets (120 ms) of silence between sentences.
// One number, heardAt, says until when the screen has sound: after every
// packet it is the later of itself and now, plus 60 ms. Before each packet the
// player waits until heardAt - (ahead - 1) * 60 ms when that is later than
// now(), so the first `ahead` packets go out at once, then one every 60 ms,
// also after every pause; the stop comes exactly when the last packet has been
// heard. While the model thinks between two sentences, onQuiet(true) is called
// once after quietMs of silence and onQuiet(false) before the next packet.
// A sentence that cannot be spoken is left out; a speak that throws at once
// counts as a sentence that cannot be spoken.

const PACKET_SAMPLES = 1440; // 60 ms at 24,000 per second
const PACKET_MS = 60;
const SILENCE_PACKETS = 2; // 120 ms of silence between two sentences

// The sound of a movement (2026-12-28, the hiccup) is mixed into his voice. effect(samples) begins with the next packet and returns
// how many milliseconds later that packet is heard, so the movement can wait for it. It goes on in the pauses between sentences and to
// its end when he has finished before. A second one takes the place of the first.
export function mix(chunk, samples, from) {
  const out = new Int16Array(chunk.length);
  for (let i = 0; i < out.length; i += 1) out[i] = Math.max(-32768, Math.min(32767, chunk[i] + (samples[from + i] ?? 0)));
  return out;
}

export function createPlayer({connection, speak, encode, ahead = 8, onQuiet = () => {}, quietMs = 400, now = () => performance.now(), later = setTimeout, cancel = clearTimeout}) {
  const queue = []; // sentences that were said but not taken yet
  const controllers = new Set(); // signals of the speak calls that run
  let ended = null; // 'played' | 'stopped' | 'silent', or null
  let finished = false; // finish() was called
  let started = false; // the start message went out
  let talking = false;
  let asked = null; // {text, promise, controller} asked for, not taken yet
  let madeTotal = 0; // packets that went out (sound and silence)
  let missedSentence = false; // step 42: a sentence could not be spoken and was left out
  let heardAt = 0; // time when the last packet that went out has been heard
  let sendTimer = null; // timer of the next paced packet
  let quietTimer = null; // timer that reports the silence
  let fx = null; // {samples, at}: the sound of a movement that is being mixed in
  let quietOn = false; // onQuiet(true) was called, onQuiet(false) is due
  let stopTimer = null; // timer of the stop message
  let resolveDone;
  let wake = null; // set while the loop waits for a sentence: say, finish, stop
  let sleepResolve = null; // resolves a pacing wait early when the end comes
  const done = new Promise(r => { resolveDone = r; });

  function finishEnd(kind) {
    if (ended) return;
    ended = kind;
    talking = false;
    if (stopTimer) { cancel(stopTimer); stopTimer = null; }
    if (sendTimer) { cancel(sendTimer); sendTimer = null; }
    if (quietTimer) { cancel(quietTimer); quietTimer = null; } // step 12c: no timer stays, nothing more is reported
    if (sleepResolve) { const s = sleepResolve; sleepResolve = null; s(); }
    if (wake) { const w = wake; wake = null; w(); } // the loop wakes and sees ended
    resolveDone(kind);
  }

  // Ends at once like stop(): the running speak calls are aborted, no timer
  // stays, done is fulfilled with 'stopped'.
  function abortAll() {
    for (const controller of controllers) controller.abort();
    controllers.clear();
  }

  function stopNow() {
    if (ended) return;
    abortAll();
    if (started) connection.send({type: 'tts', state: 'stop', now: true}); // now: what the screen still has is not played
    finishEnd('stopped');
  }

  // Case 3: an error of encode, send or sound ends only this answer. The error
  // never leaves the player.
  function failStop() {
    if (ended) return;
    try { stopNow(); } catch { finishEnd('stopped'); }
  }

  // Waits until something to do arrives: a new sentence, finish() or stop().
  function waitEnd() {
    return new Promise(resolve => { wake = () => { wake = null; resolve(); }; });
  }

  // The speak call of one sentence, with its abort signal. A speak that throws
  // at once (without a promise) counts as a sentence that cannot be spoken.
  function startSpeak(text) {
    const controller = new AbortController();
    controllers.add(controller);
    let promise;
    try { promise = Promise.resolve(speak(text, {signal: controller.signal})); }
    catch { promise = Promise.reject(new Error('speak failed')); }
    promise.catch(() => {}); // a rejection of a call no longer used stays quiet
    return {text, promise: promise.catch(() => null), controller};
  }

  // Waits until `at`, then resolves. finishEnd resolves the wait early, so the
  // loop always wakes and checks `ended`. No timer stays after the end.
  function sleepUntil(at) {
    return new Promise(resolve => {
      const wait = at - now();
      if (wait <= 0) { resolve(); return; }
      sleepResolve = () => resolve();
      sendTimer = later(() => { sendTimer = null; sleepResolve = null; resolve(); }, wait);
    });
  }

  // Step 12c: the sentence behind the current one is asked for at once, so a
  // sentence that comes while he talks does not wait for the current one.
  function prepare() { if (!ended && !asked && queue.length) asked = startSpeak(queue[0]); }

  // Step 12c: the screen looks thoughtful while nothing is heard. The timer is
  // set before the player begins to wait (for the next sentence or for the
  // sound of a sentence); it fires once at heardAt + quietMs, never twice.
  function armQuiet(at) {
    if (quietTimer || ended || finished || !started) return;
    quietTimer = later(() => {
      quietTimer = null;
      if (ended || finished || !started || quietOn) return;
      quietOn = true;
      try { onQuiet(true); } catch { /* an error in onQuiet is ignored */ }
    }, Math.max(0, at - now()));
  }

  // The first packet of a sentence cancels a timer that is still running, so
  // short gaps are not reported; onQuiet(false) comes once, before that packet.
  function quietOff() {
    if (quietTimer) { cancel(quietTimer); quietTimer = null; }
    if (quietOn) { quietOn = false; try { onQuiet(false); } catch { /* ignored */ } }
  }

  // Waits for `promise` (it never rejects). While the sound of a movement runs, silent packets carry it on; the silence is
  // reported only after it.
  async function during(promise) {
    let over = false; promise.then(() => { over = true; });
    await null; await null;
    while (fx && started && !ended && !over) {
      const due = heardAt - (ahead - 1) * PACKET_MS;
      if (due > now()) {
        await Promise.race([promise, sleepUntil(due)]);
        if (over || ended) { if (sendTimer) { cancel(sendTimer); sendTimer = null; sleepResolve = null; } break; }
      }
      quietOff(); sendPacket({chunk: new Int16Array(PACKET_SAMPLES)});
    }
    if (!over && !ended) armQuiet(heardAt + quietMs);
    return promise;
  }

  // One packet goes out, with the markers that come before it.
  function sendPacket(packet) {
    if (!started) {
      started = true;
      talking = true;
      connection.send({type: 'tts', state: 'start'});
    }
    if (packet.start) connection.send({type: 'tts', state: 'sentence_start', text: packet.start});
    let chunk = packet.chunk;
    if (fx) { chunk = mix(chunk, fx.samples, fx.at); fx.at += chunk.length; if (fx.at >= fx.samples.length) fx = null; }
    connection.sound(encode(chunk));
    madeTotal += 1;
    heardAt = Math.max(heardAt, now()) + PACKET_MS; // step 12c: until when the screen has sound
  }

  // The sound of one sentence becomes packets: the last one filled with zeros
  // up to 1,440 samples, two packets of silence before the sentence when one
  // was sent before (so no silence stays at the end).
  function packetsOf(buffer, text) {
    const packets = [];
    if (!buffer || buffer.length < 2) return packets; // the sentence is left out
    const samples = new Int16Array(buffer.buffer, buffer.byteOffset, buffer.length >> 1);
    if (madeTotal > 0) for (let i = 0; i < SILENCE_PACKETS; i += 1) packets.push({chunk: new Int16Array(PACKET_SAMPLES)});
    let start = text;
    for (let i = 0; i < samples.length; i += PACKET_SAMPLES) {
      const end = Math.min(samples.length, i + PACKET_SAMPLES);
      let chunk = samples.subarray(i, end);
      if (chunk.length < PACKET_SAMPLES) {
        chunk = new Int16Array(PACKET_SAMPLES);
        chunk.set(samples.subarray(i, end));
      }
      packets.push({chunk, start});
      start = null;
    }
    return packets;
  }

  // The one loop over the sentences: it waits for the next sentence (or for
  // finish), waits for the sound of exactly this sentence, and sends its
  // packets one after the other. The one behind it is asked for while this
  // sentence is played, so at most two speak calls run at once. One try/catch
  // around the whole loop ends the player like stop() when encode, send or
  // sound throws; no error leaves the player.
  async function run() {
    try {
      for (;;) {
        // Before finish() was called the player waits as long as it takes.
        if (!queue.length && !asked) {
          if (finished) break;
          await during(waitEnd()); // step 12c: while it waits for a sentence
          if (ended) break;
          continue;
        }
        let item;
        if (asked && asked.text === queue[0]) { item = asked; asked = null; queue.shift(); }
        else item = startSpeak(queue.shift());
        prepare(); // step 12c: the sentence behind is asked for at once
        const buffer = await during(item.promise); // never throws: a failed speak is null; step 12c: the silence is reported
        if (ended) break;
        const packets = packetsOf(buffer, item.text);
        if (!packets.length) { missedSentence = true; continue; } // step 42: the sentence is left out
        quietOff(); // step 12c: the sound is here, the silence is over
        // Step 12c: one number says until when the screen has sound. Before
        // each packet the player waits until heardAt - (ahead - 1) * PACKET_MS
        // when that is later than now(): the first `ahead` packets go out at
        // once, then one every 60 ms, also after every pause.
        for (const packet of packets) {
          if (ended) break;
          const due = heardAt - (ahead - 1) * PACKET_MS;
          if (due > now()) { await sleepUntil(due); if (ended) break; }
          sendPacket(packet);
        }
      }
      if (ended) return;
      if (!started && !fx) { finishEnd('silent'); return; } // nothing could be spoken; the sound of a movement alone is played
      while (fx && !ended) { // the sound of the movement is longer than what he said
        const due = heardAt - (ahead - 1) * PACKET_MS; if (due > now()) { await sleepUntil(due); if (ended) return; }
        sendPacket({chunk: new Int16Array(PACKET_SAMPLES)});
      }
      // The stop comes when the last packet has been heard.
      await sleepUntil(heardAt);
      if (ended) return;
      connection.send({type: 'tts', state: 'stop'});
      finishEnd('played');
    } catch {
      failStop(); // case 3: an error ends only this answer, never Nimbus
    }
  }
  run();

  return {
    done,
    talking: () => talking,
    // Step 42: true when at least one sentence could not be spoken and was
    // left out; otherwise false.
    missed: () => missedSentence,
    effect(samples) { if (ended || !samples?.length) return 0; fx = {samples, at: 0}; return Math.max(0, heardAt - now()); },
    say(text) {
      if (ended) return;
      queue.push(text);
      prepare(); // step 12c: asked for at once, also while he talks
      if (wake) wake();
    },
    finish() {
      if (ended) return;
      finished = true;
      if (wake) wake();
    },
    stop() {
      stopNow();
    },
  };
}
