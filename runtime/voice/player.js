// Lumos Display, step 12: the voice goes to the screen in time.
// The screen keeps only about 2 seconds of sound, so the packets of 60 ms are
// sent a little ahead: the first `ahead` packets at once, then one every 60 ms.
//
// createPlayer({connection, speak, encode, ahead = 8, now = () => performance.now(),
//               later = setTimeout, cancel = clearTimeout}) returns:
//   say(text)    puts a sentence into the queue; the next sentence is asked for
//                while the one before is being played, at most two speak calls
//                at the same time.
//   finish()     no more sentences come; `done` is fulfilled with 'played' when
//                the last sound has been heard, or with 'silent' when nothing
//                could be spoken.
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
// on the screen. A sentence that cannot be spoken is left out.

const PACKET_SAMPLES = 1440; // 60 ms at 24,000 per second
const PACKET_MS = 60;
const SILENCE_PACKETS = 2; // 120 ms of silence between two sentences

export function createPlayer({connection, speak, encode, ahead = 8, now = () => performance.now(), later = setTimeout, cancel = clearTimeout}) {
  const queue = []; // sentences that were said but not asked for yet
  const out = []; // packets that are not sent yet: {chunk, start?, sil?}
  let ended = null; // 'played' | 'stopped' | 'silent', or null
  let started = false; // the start message went out
  let talking = false;
  let firstAt = 0; // time of the first packet
  let lastSentAt = 0; // time of the last packet that went out
  let sentTotal = 0; // packets that went out
  let madeTotal = 0; // packets that were made (sound and silence)
  let burst = ahead; // packets that may go out at once in this counting
  let nextDue = 0; // time of the next paced packet, 0 when none is set
  let paused = false; // the queue ran empty while sound was still made
  let sendTimer = null;
  let stopTimer = null;
  let inflight = 0; // speak calls that are running
  let asked = 0; // sentences that were asked for
  let released = 0; // sentences whose first packet went out or that failed
  const controllers = new Set();
  let resolveDone;
  const done = new Promise(r => { resolveDone = r; });

  function generating() {
    return inflight > 0 || asked < queue.length;
  }

  function finishEnd(kind) {
    if (ended) return;
    ended = kind;
    talking = false;
    if (stopTimer) { cancel(stopTimer); stopTimer = null; }
    if (sendTimer) { cancel(sendTimer); sendTimer = null; }
    resolveDone(kind);
  }

  // The next sentence is asked for while the one before is being played (or
  // was left out), at most one ahead and at most two speak calls at once.
  function askNext() {
    while (!ended && inflight < 2 && asked < queue.length && asked <= released + 1) {
      const text = queue[asked];
      asked += 1;
      const controller = new AbortController();
      controllers.add(controller);
      inflight += 1;
      speak(text, {signal: controller.signal}).then(
        buffer => { inflight -= 1; controllers.delete(controller); made(buffer, text); },
        () => { inflight -= 1; controllers.delete(controller); made(null, text); });
    }
  }

  // The sound of a sentence becomes packets. A sentence that cannot be spoken
  // or gives no sound is left out; the one after it follows.
  function made(buffer, text) {
    if (ended) return;
    if (buffer && buffer.length >= 2) {
      const samples = new Int16Array(buffer.buffer, buffer.byteOffset, buffer.length >> 1);
      let start = text;
      for (let i = 0; i < samples.length; i += PACKET_SAMPLES) {
        const end = Math.min(samples.length, i + PACKET_SAMPLES);
        let chunk = samples.subarray(i, end);
        if (chunk.length < PACKET_SAMPLES) { // the last packet is filled with zeros
          chunk = new Int16Array(PACKET_SAMPLES);
          chunk.set(samples.subarray(i, end));
        }
        out.push({chunk, start});
        start = null;
        madeTotal += 1;
      }
      for (let i = 0; i < SILENCE_PACKETS; i += 1) { // silence before the next sentence
        out.push({chunk: new Int16Array(PACKET_SAMPLES), sil: true});
        madeTotal += 1;
      }
    } else {
      released += 1; // this sentence is left out, the next one may follow
      askNext();
    }
    if (paused) { // sound arrived after a pause
      if (!(nextDue > 0 && now() < nextDue)) { burst = ahead; nextDue = 0; } // the counting begins again
      paused = false;
    }
    pump();
    maybeFinish();
  }

  // One packet goes out, with the markers that come before it.
  function sendPacket(item) {
    if (!started) {
      started = true;
      talking = true;
      firstAt = now();
      connection.send({type: 'tts', state: 'start'});
    }
    if (item.start) connection.send({type: 'tts', state: 'sentence_start', text: item.start});
    connection.sound(encode(item.chunk));
    sentTotal += 1;
    lastSentAt = now();
    if (item.start) { released += 1; askNext(); } // the next sentence is asked for now
  }

  // Sends packets: the first `ahead` of a counting at once, then one every
  // 60 ms. When the queue ran empty and sound was late, the counting begins
  // again, so never more than `ahead` packets wait on the screen.
  function pump() {
    if (ended) return;
    while (out.length) {
      if (burst > 0) { sendPacket(out.shift()); burst -= 1; continue; }
      if (nextDue === 0) nextDue = now() + PACKET_MS; // the first paced packet
      if (nextDue > now()) { schedule(nextDue); return; }
      sendPacket(out.shift());
      nextDue = now() + PACKET_MS;
    }
    if (!out.length && burst === 0 && nextDue === 0) nextDue = now() + PACKET_MS; // the burst is spent
    if (generating()) { // a pause: the screen waits for sound that is not there
      if (sendTimer) { cancel(sendTimer); sendTimer = null; }
      paused = true;
    }
    maybeStop();
  }

  function schedule(at) {
    if (sendTimer) return;
    sendTimer = later(() => { sendTimer = null; tick(); }, Math.max(0, at - now()));
  }

  function tick() {
    if (ended) return;
    if (out.length) {
      sendPacket(out.shift());
      nextDue = now() + PACKET_MS;
      if (out.length) schedule(nextDue);
      else pump();
    } else {
      paused = true; // sound late: the counting begins again when it arrives
    }
  }

  // The stop comes when the last packet has been heard: 60 ms for every
  // packet, counted from the first one, and never before the last packet.
  function maybeStop() {
    if (ended || !started || generating() || out.length) return;
    const heardAt = Math.max(firstAt + madeTotal * PACKET_MS, lastSentAt + PACKET_MS);
    if (stopTimer) { cancel(stopTimer); stopTimer = null; }
    const wait = heardAt - now();
    if (wait <= 0) stopNow();
    else stopTimer = later(() => { stopTimer = null; stopNow(); }, wait);
  }

  function stopNow() {
    if (ended) return;
    connection.send({type: 'tts', state: 'stop'});
    finishEnd('played');
  }

  // Nothing more will be made: trailing silence is left out, and when nothing
  // at all could be spoken, done is fulfilled with 'silent'.
  function maybeFinish() {
    if (ended || inflight > 0 || asked < queue.length) return;
    while (out.length && out[out.length - 1].sil) {
      out.pop();
      madeTotal -= 1;
    }
    if (!started && sentTotal === 0 && !out.length) finishEnd('silent');
    maybeStop();
  }

  return {
    done,
    talking: () => talking,
    say(text) {
      if (ended) return;
      queue.push(text);
      askNext();
    },
    finish() {
      maybeFinish();
    },
    stop() {
      if (ended) return;
      for (const controller of controllers) controller.abort();
      controllers.clear();
      inflight = 0;
      if (started) connection.send({type: 'tts', state: 'stop'});
      finishEnd('stopped');
    },
  };
}