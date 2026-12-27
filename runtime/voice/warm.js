// Step 16: warm client. One ChatGPT program client is prepared ahead and handed out once.
// Step 16b: stop() is not the end — rounds let a prepare() after it start over, and an
// old or closed waiting client is replaced in advance instead of at the next question.
export function createWarm({create, maxAgeMs = 600000, now = Date.now}) {
  let waiting = null;   // {client, account, limits, at}
  let preparing = null; // {promise, round} of the prepare that is running
  let round = 0;        // step 16b: stop() counts the rounds

  const closeClient = c => { try { c?.close?.(); } catch {} };

  async function prepare() {
    if (waiting) { // step 16b: an old or closed one is replaced in advance
      if (!waiting.client.closed && now() - waiting.at <= maxAgeMs) return;
      closeClient(waiting.client); waiting = null;
    }
    if (preparing && preparing.round === round) return preparing.promise;
    const mine = round; // step 16b: a prepare of an old round closes its client
    const promise = (async () => {
      let c;
      try { c = create(); } catch { return; }
      try {
        await c.initialize();
        if (mine !== round) { closeClient(c); return; }
        const account = await c.request('account/read', {refreshToken: false});
        if (mine !== round) { closeClient(c); return; }
        const limits = await c.request('account/rateLimits/read', {}, 10000);
        if (mine !== round) { closeClient(c); return; }
        waiting = {client: c, account, limits, at: now()};
      } catch { closeClient(c); } // an error is not thrown; then none is waiting
    })();
    preparing = {promise, round: mine};
    try { await promise; } finally { if (preparing?.promise === promise) preparing = null; }
  }

  function take() {
    const w = waiting; waiting = null; // a client is given only once
    if (w && !w.client.closed && now() - w.at <= maxAgeMs) return wrap(w.client, w.account, w.limits);
    closeClient(w?.client); // an old or closed one is closed
    return create(); // a new one starts on its own
  }

  function stop() {
    round += 1; // step 16b: a prepare still running closes its client; a new one may start
    closeClient(waiting?.client); waiting = null;
  }

  return {prepare, take, stop};
}

// The client given to codexTurn: initialize does nothing, the first account/read and
// account/rateLimits/read give the kept results, every other request goes to the program.
function wrap(client, account, limits) {
  const kept = {'account/read': account, 'account/rateLimits/read': limits};
  return new Proxy(client, {
    get(target, prop, receiver) {
      if (prop === 'initialize') return async () => {};
      if (prop === 'request') return async (method, params, timeout) => {
        if (method in kept) { const r = kept[method]; delete kept[method]; return r; }
        return target.request(method, params, timeout);
      };
      const v = Reflect.get(target, prop, receiver);
      return typeof v === 'function' ? v.bind(target) : v;
    }
  });
}
