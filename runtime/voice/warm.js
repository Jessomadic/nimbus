// Step 16: warm client. One ChatGPT program client is prepared ahead and handed out once.
export function createWarm({create, maxAgeMs = 600000, now = Date.now}) {
  let waiting = null;   // {client, account, limits, at}
  let preparing = null; // promise of the prepare that is running
  let stopped = false;

  const closeClient = c => { try { c?.close?.(); } catch {} };

  async function prepare() {
    if (stopped || waiting) return;
    if (preparing) return preparing;
    preparing = (async () => {
      let c;
      try { c = create(); } catch { return; }
      try {
        await c.initialize();
        if (stopped) { closeClient(c); return; }
        const account = await c.request('account/read', {refreshToken: false});
        if (stopped) { closeClient(c); return; }
        const limits = await c.request('account/rateLimits/read', {}, 10000);
        if (stopped) { closeClient(c); return; }
        waiting = {client: c, account, limits, at: now()};
      } catch { closeClient(c); } // an error is not thrown; then none is waiting
    })();
    try { await preparing; } finally { preparing = null; }
  }

  function take() {
    const w = waiting; waiting = null; // a client is given only once
    if (w && !w.client.closed && now() - w.at <= maxAgeMs) return wrap(w.client, w.account, w.limits);
    closeClient(w?.client); // an old or closed one is closed
    return create(); // a new one starts on its own
  }

  function stop() {
    stopped = true;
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
