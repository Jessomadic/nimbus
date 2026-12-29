// Lumos Display, step 08: the connection to the speech service.
// A service on Jesse-server turns text into Lumos's voice and speech into
// text. Nimbus reaches it at an address on this PC, through an SSH connection
// that a script opens (the `connect` function).
//
// createSpeech({url, key, connect, fetchImpl = fetch}) returns:
//   speak(text, {signal})  POST url/speak with JSON {"text": text}; result a
//                          Buffer with 16-bit mono sound, 24,000 per second.
//   hear(sound, {signal})  POST url/hear with the Buffer as body
//                          (content-type application/octet-stream, 16-bit
//                          mono, 16,000 per second); result the `text` field
//                          of the JSON answer, trimmed.
//   ready()                GET url/health without a key, at most 3 seconds;
//                          true when the answer has ok: true, else false.
//                          It never throws.
//
// Rules: every request has `authorization: Bearer <key>`; the key is asked
// for once and kept, and forgotten after an answer 401. When the service
// cannot be reached (fetch throws and the signal is not aborted) connect() is
// called and the same request sent once more; several requests at the same
// time share one connect(). An answer that is not ok gives an Error with
// code 'speech_failed' and the status in its message, without a second try.
// An aborted signal ends the request at once with its reason, without
// connect(). Text, sound and the key never appear in an error message.

function fail(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

export function createSpeech({url, key, connect, fetchImpl = fetch}) {
  let cachedKey = null;
  let connecting = null;

  // The key is asked for once and then kept (rule 1).
  async function getKey() {
    if (cachedKey === null) cachedKey = await key();
    return cachedKey;
  }

  // One connect at a time; several requests share it (rule 2). When it has
  // settled the promise is forgotten, so a failed connect does not stay
  // forever and a later failure can open the connection again.
  function ensureConnected() {
    if (!connecting) {
      const p = Promise.resolve().then(() => connect());
      connecting = p;
      const clear = () => { if (connecting === p) connecting = null; };
      p.then(clear, clear);
    }
    return connecting;
  }

  // One POST with the key. On a network error: connect once, send again;
  // when that fails too, speech_unreachable (rule 2). On an aborted signal
  // the reason of the signal, at once and without connect (rule 4).
  async function post(path, headers, body, signal) {
    if (signal?.aborted) throw signal.reason;
    const k = await getKey();
    const init = () => ({method: 'POST', headers: {authorization: `Bearer ${k}`, ...headers}, body, signal});
    let res;
    try {
      res = await fetchImpl(url + path, init());
    } catch (err) {
      if (signal?.aborted) throw signal.reason ?? err;
      try {
        await ensureConnected();
        res = await fetchImpl(url + path, init());
      } catch (err2) {
        if (signal?.aborted) throw signal.reason ?? err2;
        throw fail('speech_unreachable', 'speech service is unreachable');
      }
    }
    if (res.status === 401) cachedKey = null; // the key is asked for again next time
    if (!res.ok) throw fail('speech_failed', `speech service failed: ${res.status}`);
    return res;
  }

  // After a rest the graphics card needs up to two seconds more for its first sentence. So it is woken when somebody calls him; what is made then
  // is thrown away. Short words are kept ready there and do not wake it.
  let busyAt = -Infinity;
  function wakeUp() {
    if (performance.now() - busyAt < 12000) return; busyAt = performance.now();
    speak('I am clearing my throat for a moment, so that my next words come quickly.').catch(() => {});
  }

  async function speak(text, {signal} = {}) {
    if (String(text).length > 60) busyAt = performance.now();
    const res = await post('/speak', {'content-type': 'application/json'}, JSON.stringify({text}), signal);
    return Buffer.from(await res.arrayBuffer());
  }

  async function hear(sound, {signal} = {}) {
    const res = await post('/hear', {'content-type': 'application/octet-stream'}, sound, signal);
    const data = await res.json();
    return String(data?.text ?? '').trim();
  }

  // Health without a key, at most 3 seconds; never throws (rule: ready).
  async function ready() {
    try {
      const res = await fetchImpl(url + '/health', {method: 'GET', signal: AbortSignal.timeout(3000)});
      if (!res.ok) return false;
      const data = await res.json();
      return data?.ok === true;
    } catch {
      return false;
    }
  }

  return {speak, hear, ready, wakeUp};
}
