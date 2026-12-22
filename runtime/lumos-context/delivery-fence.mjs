// In-process final-delivery fence (synthetic; not wired into runtime). Stores no payload.
const SCOPE = ['owner', 'account', 'chat', 'audience', 'requestId'];
const isStr = (v) => typeof v === 'string' && v.length > 0 && v.length <= 512;
const isThenable = (v) => v !== null && (typeof v === 'object' || typeof v === 'function') && typeof v.then === 'function';

function canon(v, withPolicy) {
  try {
    if (v === null || typeof v !== 'object' || Array.isArray(v) || isThenable(v)) return null;
    const out = {};
    for (const k of SCOPE) { const x = v[k]; if (!isStr(x)) return null; out[k] = x; }
    if (withPolicy) {
      const { policyEpoch: e, generation: g } = v;
      if (!Number.isSafeInteger(e) || e < 0 || !isStr(g)) return null;
      out.policyEpoch = e; out.generation = g;
    }
    return Object.freeze(out);
  } catch { return null; }
}
const same = (a, b, keys) => keys.every((k) => a[k] === b[k]);
const ALL = [...SCOPE, 'policyEpoch', 'generation'];

export function createContextDeliveryFence({ readCurrent } = {}) {
  if (typeof readCurrent !== 'function') throw new TypeError('readCurrent must be a function');
  const tickets = new WeakMap(); // ticket -> {pinned, used}; instance-bound by closure

  // Synchronous authoritative read; any failure, async result or bad shape => null.
  function current() {
    try { return canon(readCurrent(), true); } catch { return null; }
  }

  function prepare(stamp) {
    const pinned = canon(stamp, true);
    if (!pinned) return null;
    const now = current();
    if (!now || !same(pinned, now, ALL)) return null;
    const ticket = Object.freeze(Object.create(null));
    tickets.set(ticket, { pinned, used: false });
    return ticket;
  }

  async function handoff(ticket, destination, callback) {
    const refuse = { admitted: false };
    if (ticket === null || typeof ticket !== 'object' || typeof callback !== 'function') return { ...refuse };
    const rec = tickets.get(ticket);
    if (!rec || rec.used) return { ...refuse };
    const dest = canon(destination, false);
    if (!dest || !same(rec.pinned, dest, SCOPE)) return { ...refuse };
    // No await from here to the callback invocation.
    const now = current();
    if (!now || !same(rec.pinned, now, ALL)) { rec.used = true; return { ...refuse }; }
    rec.used = true; // consumed on admission, before callback, regardless of outcome
    const value = await callback(); // throw/reject propagates; never retried
    return { admitted: true, value };
  }

  return Object.freeze({ prepare, handoff });
}
