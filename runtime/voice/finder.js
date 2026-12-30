// Step 26: the screen finds Nimbus in the home network with a small UDP question.
// The answer carries no secret; a false answerer has no valid certificate and gets nothing.
import dgram from 'node:dgram';

const QUESTION = 'LUMOS? 1'; // the exact question, 8 bytes, one line end after it allowed
const RETRY_MS = 30000; // try to open again every 30 s after an error, until stop()
const RATE_MAX = 20, RATE_WINDOW_MS = 10000; // at most 20 answers in any 10 s, all senders together

// Only senders in the home network get an answer: 127.x, 10.x, 172.16-172.31, 192.168.x, 169.254.x
function isHome(address) {
  const m = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(address || '');
  if (!m) return false;
  const a = +m[1], b = +m[2];
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) || (a === 169 && b === 254);
}

export function createFinder({port, answerPort = port, host = '0.0.0.0'} = {}) {
  let socket = null, realPort = null, retryTimer = null, stopped = true, openSeq = 0;
  const answerTimes = []; // times of the last answers, for the rate limit

  const clearRetry = () => { if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; } };

  function scheduleRetry() {
    if (stopped || retryTimer) return;
    // Step 26b: a try that fails again is tried again, every 30 s, until it
    // works or stop() is called.
    retryTimer = setTimeout(() => { retryTimer = null; open().catch(() => scheduleRetry()); }, RETRY_MS);
    retryTimer.unref?.(); // the timer never keeps the program alive
  }

  function open() {
    return new Promise((resolve, reject) => {
      stopped = false;
      const mine = ++openSeq; // a stop() or a newer start() while we open wins
      let settled = false;
      const s = dgram.createSocket('udp4'); // looked up at call time, so tests can swap it
      s.on('error', err => {
        try { s.close(); } catch { /* already closed */ }
        if (socket === s) { socket = null; realPort = null; } // an error of the open socket closes it
        if (!settled) { settled = true; reject(err); } // a taken port rejects start()
        else scheduleRetry(); // later errors try again in 30 s
      });
      s.on('message', (msg, rinfo) => {
        try {
          const text = msg.toString('latin1');
          if (text !== QUESTION && text !== QUESTION + '\n') return; // every other packet is ignored
          if (!isHome(rinfo?.address)) return;
          const now = Date.now();
          while (answerTimes.length && now - answerTimes[0] >= RATE_WINDOW_MS) answerTimes.shift();
          if (answerTimes.length >= RATE_MAX) return; // more questions are ignored
          answerTimes.push(now);
          const reply = Buffer.from(`LUMOS! 1 ${answerPort || realPort}\n`);
          // The empty callback keeps a failed answer (EHOSTUNREACH) out of the
          // socket's error event: the socket stays open (step 26b).
          s.send(reply, rinfo.port, rinfo.address, () => {});
        } catch { /* no route, closed socket: nothing to do */ }
      });
      s.bind(port ?? 0, host, () => {
        settled = true;
        if (stopped || openSeq !== mine) {
          // stop() (or a newer start) came while we were opening: the socket is
          // closed at once and the promise of start() is still fulfilled.
          try { s.close(); } catch { /* nothing */ }
          resolve();
          return;
        }
        realPort = s.address().port;
        s.unref(); // the socket never keeps the program alive
        socket = s;
        resolve();
      });
    });
  }

  return {
    start() { return socket ? Promise.resolve() : open(); },
    stop() {
      return new Promise(resolve => {
        stopped = true;
        clearRetry();
        const s = socket;
        socket = null; realPort = null;
        if (!s) return resolve(); // also when it was never open or is stopped twice
        let done = false;
        const fin = () => { if (!done) { done = true; resolve(); } };
        try { s.close(fin); } catch { fin(); }
      });
    },
    port: () => realPort,
  };
}
