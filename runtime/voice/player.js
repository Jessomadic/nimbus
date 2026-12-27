// Lumos Display, step 12b: the voice goes to the screen in time, in order.
// One async loop walks the sentences: it waits for the next sentence (or for
// finish), waits for the sound of exactly this sentence, and sends its packets
// one after the other, each with a wait until its time. While a sentence is
// being played, the one behind it is already asked for (at most two speak
// calls at once). done is never fulfilled before finish() was called, and an
// error of encode, connection.send or connection.sound ends the player like
// stop(): no error leaves the player.
//
// createPlayer({connection, speak, encode, ahead = 8, now = () => performance.now(),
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
// When the last packet has been sent, the player waits until it has been heard
// (60 ms for every packet, counted from the first one), then sends
// {type:'tts', state:'stop'} and fulfills done. When sound was late (a pause in
// between) the counting begins again, so never more than `ahead` packets wait
// on the screen. A sentence that cannot be spoken is left out; a speak that
// throws at once counts as a sentence that cannot be spoken.

const PACKET_SAMPLES = 1440; // 60 ms at 24,000 per second
const PACKET_MS = 60;
const SILENCE_PACKETS = 2; // 120 ms of silence between two sentences

export function createPlayer({connection, speak, encode, ahead = 8, now = () => performance.now(), later = setTimeout, cancel = clearTimeout}) {
  const queue = []; // sentences that were said but not taken yet
  const controllers = new Set(); // signals of the speak calls that run
  let ended = null; // 'played' | 'stopped' | 'silent', or null
  let finished = false; // finish() was called
  let started = false; // the start message went out
  let talking = false;
  let firstAt = 0; // time of the first packet
  let lastSentAt = 0; // time of the last packet that went out
  let madeTotal = 0; // packets that went out (sound and silence)
  let burst = ahead; // packets that may go out at once in this counting
  let nextDue = 0; // time of the next paced packet, 0 when none is set
  let sendTimer = null; // timer of the next paced packet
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
    if (started) connection.send({type: 'tts', state: 'stop'});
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

  // One packet goes out, with the markers that come before it.
  function sendPacket(packet) {
    if (!started) {
      started = true;
      talking = true;
      firstAt = now();
      connection.send({type: 'tts', state: 'start'});
    }
    if (packet.start) connection.send({type: 'tts', state: 'sentence_start', text: packet.start});
    connection.sound(encode(packet.chunk));
    madeTotal += 1;
    lastSentAt = now();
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
      let asked = null; // {text, promise, controller} asked for, not taken yet
      for (;;) {
        // Before finish() was called the player waits as long as it takes.
        if (!queue.length && !asked) {
          if (finished) break;
          await waitEnd();
          if (ended) break;
          continue;
        }
        let item;
        if (asked && asked.text === queue[0]) { item = asked; asked = null; queue.shift(); }
        else item = startSpeak(queue.shift());
        if (!asked && queue.length) asked = startSpeak(queue[0]); // early
        const buffer = await item.promise; // never throws: a failed speak is null
        if (ended) break;
        const packets = packetsOf(buffer, item.text);
        if (!packets.length) continue; // the sentence is left out
        // Sound that comes late (a pause): the counting begins again, so never
        // more than `ahead` packets wait on the screen.
        if (nextDue > 0 && now() >= nextDue) { burst = ahead; nextDue = 0; }
        for (const packet of packets) {
          if (ended) break;
          if (burst > 0) { sendPacket(packet); burst -= 1; continue; }
          if (nextDue === 0) nextDue = now() + PACKET_MS;
          if (nextDue > now()) { await sleepUntil(nextDue); if (ended) break; }
          sendPacket(packet);
          nextDue = now() + PACKET_MS;
        }
      }
      if (ended) return;
      if (!started) { finishEnd('silent'); return; } // nothing could be spoken
      // The stop comes when the last packet has been heard: 60 ms for every
      // packet, counted from the first one, and never before the last packet.
      const heardAt = Math.max(firstAt + madeTotal * PACKET_MS, lastSentAt + PACKET_MS);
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
    say(text) {
      if (ended) return;
      queue.push(text);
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
