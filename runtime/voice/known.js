// Something that is slow to ask and rarely changes, like which models the ChatGPT plan has: what is known is used at once, and asked anew
// in the background when it is older than freshMs (2026-12-29: nearly every spoken question waited 1.6 seconds for it). What must be true in
// this moment, the usage of the plan, is not kept here: every question reads it itself. A failed answer is never kept.
export function createKnown(load, {freshMs = 30000, mostMs = 30 * 60e3, good = x => x?.ok === true, now = Date.now} = {}) {
  let known = null, at = 0, asking = null;
  const ask = () => asking ??= Promise.resolve().then(load).then(x => { if (good(x)) { known = x; at = now(); } return x; }).finally(() => { asking = null; });
  return {
    async get() { const age = now() - at; if (!known || age > mostMs) return ask(); if (age > freshMs) ask().catch(() => {}); return known; },
    prepare() { if (!known || now() - at > freshMs) ask().catch(() => {}); },
  };
}
