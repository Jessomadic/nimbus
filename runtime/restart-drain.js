// Parked tasks only wait for the owner's answer. The question is durable and startup puts the
// task back on it, so an unanswered question must not hold a restart for days.
export function restartDrainStatus({ q, queues, terminals, parked = () => [] }) {
  const ids = parked();
  if (!Array.isArray(ids) || ids.some(id => !Number.isSafeInteger(id) || id < 1)) throw new Error('Invalid parked tasks');
  const waiting = ids.join(',');
  const tasks = Number(q("SELECT count(*) AS n FROM runs WHERE status IN ('queued','routing','running','waiting_local','waiting_cloud','waiting_approval','waiting_input')" + (waiting ? " AND NOT (status='waiting_input' AND id IN (" + waiting + "))" : '')).get().n);
  // Uncertainty is a replay/recovery HOLD, not evidence of executing work.
  // Live owners remain covered independently by runs, worker queues and terminals.
  // Do not settle or otherwise mutate retained journal outcomes here.
  const effects = Number(q("SELECT count(*) AS n FROM tool_calls WHERE state = 'running'" + (waiting ? " AND NOT (name='request_user_input' AND run_id IN (" + waiting + "))" : '')).get().n);
  const workers = queues().workers;
  const counts = { tasks, effects, activeWorkers: Number(workers.active), queuedWorkers: Number(workers.queued), activeTerminals: terminals.active().length };
  if (Object.values(counts).some(n => !Number.isSafeInteger(n) || n < 0)) throw new Error('Invalid drain counts');
  return { ready: Object.values(counts).every(n => n === 0), counts };
}
export function restartDrainTick({ read, assertSource, restart, hold }) {
  const first = read();
  if (!first.ready) { hold(first.counts); return false; }
  assertSource();
  const final = read();
  if (!final.ready) { hold(final.counts); return false; }
  restart();
  return true;
}
