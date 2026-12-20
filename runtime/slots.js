export class Slots {
  // sticky: { graceMs, maxStreak, maxHoldMs } keeps a slot with the agent that just used it.
  // A model's prompt cache holds one conversation; when two agents alternate on one local
  // slot every step re-reads its whole prompt (about 45 s for 50K tokens, against 3 s
  // cached). After a step the slot is held for that agent for graceMs, so its next step
  // (after a tool call) reuses the cache. Another agent gets it when the grace period
  // passes, the agent finishes, or it has had maxStreak steps (or maxHoldMs) in a row.
  constructor(limit = 1, { sticky = null } = {}) {
    this.limit = limit; this.active = 0; this.queue = [];
    this.sticky = sticky; this.reserved = null; this.reserveTimer = null; this.lastKey = null; this.streak = 0; this.heldSince = 0;
  }
  acquire(signal, key = null) {
    signal?.throwIfAborted();
    return new Promise((resolve, reject) => {
      const item = { signal, key, resolve, reject, abort: null };
      item.abort = () => { this.queue = this.queue.filter(x => x !== item); reject(signal.reason || new Error('Cancelled')); this.drain(); };
      signal?.addEventListener('abort', item.abort, { once: true });
      this.queue.push(item); this.drain();
    });
  }
  clearReservation() { clearTimeout(this.reserveTimer); this.reserveTimer = null; this.reserved = null; }
  drain() {
    while (this.active < this.limit && this.queue.length) {
      let index = 0;
      if (this.sticky && this.reserved !== null) {
        index = this.queue.findIndex(x => x.key === this.reserved);
        if (index < 0) return; // held for an agent that is between steps; the grace timer drains
      }
      const [item] = this.queue.splice(index, 1);
      item.signal?.removeEventListener('abort', item.abort);
      if (item.signal?.aborted) { item.reject(item.signal.reason); continue; }
      this.clearReservation();
      this.active++;
      if (this.sticky && item.key !== null && item.key === this.lastKey) this.streak++;
      else { this.lastKey = item.key; this.streak = 1; this.heldSince = Date.now(); }
      let released = false;
      item.resolve(() => { if (!released) { released = true; this.active--; this.afterRelease(item.key); this.drain(); } });
    }
  }
  afterRelease(key) {
    if (!this.sticky || key === null) return;
    const others = this.queue.some(x => x.key !== key);
    const tooLong = this.streak >= (this.sticky.maxStreak ?? 50) || Date.now() - this.heldSince >= (this.sticky.maxHoldMs ?? 1200000);
    if (others && tooLong) { this.lastKey = null; this.streak = 0; return; }
    this.reserved = key;
    this.reserveTimer = setTimeout(() => { this.reserved = null; this.reserveTimer = null; this.drain(); }, this.sticky.graceMs ?? 30000);
    this.reserveTimer.unref?.();
  }
  // The agent has finished its task: stop holding the slot for it.
  finish(key) {
    if (!this.sticky || key === null) return;
    if (this.reserved === key) { this.clearReservation(); this.drain(); }
    if (this.lastKey === key) { this.lastKey = null; this.streak = 0; }
  }
  async use(signal, fn, key = null) { const release = await this.acquire(signal, key); try { return await fn(); } finally { release(); } }
  snapshot() { return { active: this.active, queued: this.queue.length, limit: this.limit }; }
}
export const localSlots = new Slots(1, { sticky: { graceMs: 30000, maxStreak: 60, maxHoldMs: 20 * 60000 } });
export const cloudSlots = new Slots(3);
export const workerSlots = new Slots(4);
