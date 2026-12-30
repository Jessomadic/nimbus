// One task at a time per worker, in order, except that a task started by the owner goes
// ahead of tasks other agents delegated earlier and are still waiting. A running task is
// never interrupted. Different workers run independently.
export class BotQueue {
  constructor(execute) { this.execute = execute; this.bots = new Map(); this.seq = 0; this.idle = []; }
  add(botId, item) {
    const bot = this.bots.get(botId) || this.bots.set(botId, { running: null, items: [] }).get(botId);
    bot.items.push({ ...item, seq: ++this.seq });
    // Pick after everything added in this tick is queued, so tasks added together (a restart
    // re-queues them all in one loop) are ordered by priority, not by who was added first.
    if (!bot.scheduled) { bot.scheduled = true; queueMicrotask(() => { bot.scheduled = false; this.pump(botId); }); }
  }
  pump(botId) {
    const bot = this.bots.get(botId);
    if (!bot || bot.running) return;
    if (!bot.items.length) { this.bots.delete(botId); this.notify(); return; }
    let best = 0;
    bot.items.forEach((item, i) => { const b = bot.items[best]; if ((item.priority ?? 0) > (b.priority ?? 0) || ((item.priority ?? 0) === (b.priority ?? 0) && item.seq < b.seq)) best = i; });
    const [item] = bot.items.splice(best, 1);
    bot.running = Promise.resolve().then(() => this.execute(item)).catch(() => {}).finally(() => { bot.running = null; this.pump(botId); });
  }
  notify() { if (!this.bots.size) for (const resolve of this.idle.splice(0)) resolve(); }
  // Resolves once every worker has finished everything queued so far.
  settled() { return this.bots.size ? new Promise(resolve => this.idle.push(resolve)) : Promise.resolve(); }
}
