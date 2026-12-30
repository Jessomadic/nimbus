export class Slots {
  // sticky: { graceMs, maxStreak, maxHoldMs } keeps a slot with the agent that just used it.
  // A model's prompt cache holds one conversation; when two agents alternate on one local
  // slot every step re-reads its whole prompt (about 45 s for 50K tokens, against 3 s
  // cached). After a step the slot is held for that agent for graceMs, so its next step
  // (after a tool call) reuses the cache. Another agent gets it when the grace period
  // passes, the agent finishes, or it has had maxStreak steps (or maxHoldMs) in a row.
  constructor(limit = 1, { sticky = null } = {}) {
    this.limit = limit; this.active = 0; this.queue = [];
    this.resting = null; // an agent with priority that had a full turn and lets others go once
    this.sticky = sticky; this.reserved = null; this.reserveTimer = null; this.lastKey = null; this.streak = 0; this.heldSince = 0;
  }
  // priority: a coordinator goes first and is never held up by the slot being kept for a worker.
  // It waits only for the step that is running. The server keeps the other prompts in its memory:
  // measured after a switch, 92% of the prompt still came from the cache (2026-12-24).
  acquire(signal, key = null, priority = false) {
    signal?.throwIfAborted();
    return new Promise((resolve, reject) => {
      const item = { signal, key, priority, resolve, reject, abort: null };
      item.abort = () => { this.queue = this.queue.filter(x => x !== item); reject(signal.reason || new Error('Cancelled')); this.drain(); };
      signal?.addEventListener('abort', item.abort, { once: true });
      this.queue.push(item); this.drain();
    });
  }
  clearReservation() { clearTimeout(this.reserveTimer); this.reserveTimer = null; this.reserved = null; }
  drain() {
    while (this.active < this.limit && this.queue.length) {
      let index = this.queue.findIndex(x => x.priority && (x.key === null || x.key !== this.resting));
      if (index < 0) {
        index = 0;
        if (this.sticky && this.reserved !== null) {
          index = this.queue.findIndex(x => x.key === this.reserved);
          if (index < 0) return; // held for an agent that is between steps; the grace timer drains
        }
      }
      const [item] = this.queue.splice(index, 1);
      item.signal?.removeEventListener('abort', item.abort);
      if (item.signal?.aborted) { item.reject(item.signal.reason); continue; }
      this.clearReservation();
      if (this.resting !== null && item.key !== this.resting) this.resting = null;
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
    if (others && tooLong) { this.lastKey = null; this.streak = 0; this.resting = key; return; }
    this.reserved = key;
    this.reserveTimer = setTimeout(() => { this.reserved = null; this.reserveTimer = null; this.drain(); }, this.sticky.graceMs ?? 30000);
    this.reserveTimer.unref?.();
  }
  // The next turn belongs to this agent, although another one used the slot last: a coordinator
  // that has to correct a stuck worker must not wait until that worker is done with the model.
  yieldTo(key, ms = 15000) {
    if (!this.sticky || key === null) return;
    this.clearReservation();
    this.reserved = key;
    this.reserveTimer = setTimeout(() => { this.reserved = null; this.reserveTimer = null; this.drain(); }, ms);
    this.reserveTimer.unref?.();
  }
  // The agent has finished its task: stop holding the slot for it.
  finish(key) {
    if (!this.sticky || key === null) return;
    if (this.reserved === key) { this.clearReservation(); this.drain(); }
    if (this.lastKey === key) { this.lastKey = null; this.streak = 0; }
  }
  async use(signal, fn, key = null, priority = false) { const release = await this.acquire(signal, key, priority); try { return await fn(); } finally { release(); } }
  // Whether an agent other than this one works here, waits here, or has the slot kept for its next step.
  usedByOther(key) { return this.active > 0 && this.lastKey !== key || this.queue.some(x => x.key !== key) || this.reserved !== null && this.reserved !== key; }
  snapshot() { return { active: this.active, queued: this.queue.length, limit: this.limit }; }
}
export const LOCAL_HOLD = { graceMs: 30000, maxStreak: 60, maxHoldMs: 20 * 60000 };
export const localSlots = new Slots(1, { sticky: LOCAL_HOLD });
export const cloudSlots = new Slots(3);
export const workerSlots = new Slots(4);
