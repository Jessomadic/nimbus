// Last-answer cache for slow status reads shown in the UI (Codex, Claude, Unsloth).
// The first read of a key waits; after that the saved answer is returned at once, and once it
// is older than ttlMs one background refresh replaces it. A failed refresh keeps the old answer.
export function recentStatusCache({ ttlMs = 30000, now = () => Date.now() } = {}) {
  const entries = new Map();
  function refresh(key, read) {
    const current = entries.get(key);
    if (current?.pending) return current.pending;
    const pending = Promise.resolve().then(read).then(
      value => { entries.set(key, { value, at: now() }); return value; },
      error => { const latest = entries.get(key); if (latest?.pending === pending) entries.set(key, { ...latest, pending: null }); throw error; });
    entries.set(key, { ...current, pending });
    return pending;
  }
  return {
    get(key, read) {
      const entry = entries.get(key);
      if (!entry || !Object.hasOwn(entry, 'value')) return refresh(key, read);
      if (now() - entry.at > ttlMs) refresh(key, read).catch(() => {});
      return Promise.resolve(entry.value);
    },
    clear() { entries.clear(); },
  };
}
