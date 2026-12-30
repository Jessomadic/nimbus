// Lumos Display, step 45: the second check of the word "Lumos". A small Python
// program runs the large model (wake-check.py); this file talks to it over
// stdin/stdout, one JSON object per line. No sound is kept, written to a file
// or to the log.
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const script = fileURLToPath(new URL('./wake-check.py', import.meta.url));

export function createWakeCheck({python, model, threshold = 0.4, mostMs = 2800, waitMs = 1500, againMs = 30000,
  spawnImpl = spawn, now = Date.now, later = setTimeout, cancel = clearTimeout, log = console}) {
  let child = null; // the running program, null when none runs
  let ready = false; // the program said {"ready": true} and has not ended
  let stopped = false; // stop() was called: open() answers null for ever
  let lastStart = null; // when the program was last really started
  let idSeq = 0;
  const checks = new Set(); // the open checks {id, ...}

  const warn = (...a) => { try { log.warn?.(...a); } catch { /* the log is gone */ } };

  // One line to the program; an error of the stream never comes out.
  const send = obj => {
    try { child?.stdin?.write(JSON.stringify(obj) + '\n'); } catch { /* the program is gone */ }
  };

  // The program ended: every open check gives null, nothing is ready any more.
  const ended = () => {
    child = null; // first: a check that ends sends no close to a dead program
    ready = false;
    for (const k of [...checks]) k.finish(null);
  };

  function start() {
    if (stopped || child) return; // already stopped or already running
    if (lastStart != null && now() - lastStart < againMs) return; // not again and again
    lastStart = now();
    let c;
    try {
      c = spawnImpl(python, ['-I', script, model], {windowsHide: true, stdio: ['pipe', 'pipe', 'ignore']});
    } catch (err) {
      warn('wake-check: program failed:', String(err?.message ?? err));
      return;
    }
    child = c;
    // An error of the program or of its streams only gives a warning.
    c.on('error', err => {
      warn('wake-check: program failed:', String(err?.message ?? err));
      if (child === c && !ready) ended(); // it never started, so no exit comes: later it is tried again
    });
    c.stdin?.on('error', () => { /* the program is gone */ });
    c.stdout?.on('error', () => { /* the program is gone */ });
    c.on('exit', ended);
    let rest = '';
    c.stdout?.on('data', d => {
      rest += d;
      for (let i; (i = rest.indexOf('\n')) >= 0;) {
        const line = rest.slice(0, i);
        rest = rest.slice(i + 1);
        let m;
        try { m = JSON.parse(line); } catch { continue; } // not JSON: ignored
        if (m?.ready === true) { ready = true; continue; }
        const k = [...checks].find(x => x.id === m?.id);
        if (k) k.answer(Number(m?.best));
      }
    });
  }

  function stop() {
    stopped = true;
    for (const k of [...checks]) k.finish(null); // while the program still runs
    try { child?.kill(); } catch { /* the program is gone */ }
    child = null;
    ready = false;
  }

  // One check of one piece of sound. Its result never rejects: true = his name,
  // false = not his name, null = nobody can say.
  // endless: listens until his name comes, for the time in which he talks himself; the result is true, or null when nobody can say.
  const makeCheck = ({endless = false, least = threshold} = {}) => {
    const id = ++idSeq;
    let done = false, endedCalled = false, fedMs = 0, missing = 0, timer = null;
    let resolve;
    const result = new Promise(r => { resolve = r; });
    const arm = () => { // one timer while answers are missing, set anew with every answer
      if (timer != null) { cancel(timer); timer = null; }
      if (done || missing <= 0) return; // no timer when none is missing
      timer = later(() => { timer = null; finish(null); }, waitMs);
    };
    const finish = v => {
      if (done) return;
      done = true;
      if (timer != null) { cancel(timer); timer = null; }
      checks.delete(k);
      if (child) send({id, close: true}); // once after its result, nothing more
      resolve(v);
    };
    const k = {
      id,
      result,
      finish,
      feed(samples) {
        if (done) return;
        const bytes = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength); // a part of a larger buffer
        fedMs += samples.length / 16; // 16 samples = 1 ms
        missing++;
        send({id, pcm: bytes.toString('base64')});
        if (timer == null) arm(); // more sound does not put off the limit
      },
      end() {
        if (done) return;
        endedCalled = true;
        if (missing <= 0) finish(false);
      },
      stop() { finish(null); },
      answer(best) {
        if (done) return;
        missing = Math.max(0, missing - 1);
        if (Number.isFinite(best) && best >= least) { finish(true); return; }
        if (!endless && missing <= 0 && (endedCalled || fedMs >= mostMs)) { finish(false); return; }
        arm(); // the answer came: the timer waits anew for the rest
      },
    };
    checks.add(k);
    return k;
  };

  return {
    start,
    stop,
    ready: () => ready,
    open(how) {
      if (stopped) return null;
      if (!child) start(); // no program runs: one is started, but not again and again
      if (!ready) return null;
      return makeCheck(how);
    },
  };
}
