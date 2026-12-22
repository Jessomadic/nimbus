// Synthetic publication/serving seam. Host adapters are trusted, caller values are not.
// See handoff.md for adapter contracts and durable activation procedure.
const LIMIT = 10;
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const nat = value => Number.isSafeInteger(value) && value >= 0;
const bounded = (value, max, min = 1) => typeof value === 'string' &&
  value.length >= min && value.length <= max && value.isWellFormed() && !value.includes('\0');
const scopeText = value => bounded(value, 200) && !/[\u0000-\u001f]/.test(value);
const generationId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value);

function scopeSnapshot(value) {
  if (!value || typeof value !== 'object') throw new TypeError('scope object required');
  const {owner, audience, chat} = value;
  if (![owner, audience, chat].every(scopeText)) throw new TypeError('invalid scope');
  return Object.freeze({owner, audience, chat});
}
const keyOf = ({owner, audience, chat}) => JSON.stringify([owner, audience, chat]);

function policySnapshot(raw, scope) {
  if (raw?.active !== true || !nat(raw.epoch) ||
      keyOf(scopeSnapshot(raw.scope)) !== keyOf(scope)) return null;
  const fingerprint = raw.fingerprint === undefined ? null : raw.fingerprint;
  if (fingerprint !== null && !digest(fingerprint)) return null;
  return Object.freeze({active: true, scope, epoch: raw.epoch, fingerprint});
}
const samePolicy = (a, b) => b && a.epoch === b.epoch && a.fingerprint === b.fingerprint;

function memoryStore() {
  const rows = new Map();
  return {
    read: key => rows.get(key) ?? null,
    compareAndSet(key, previous, next) {
      if ((rows.get(key)?.revision ?? 0) !== previous) return false;
      rows.set(key, next);
      return true;
    },
  };
}

// One synchronous atomic SQLite statement per transition. Only accept a dedicated,
// trusted connection to an independent local registry DB; never a query/path input.
export function createSqlitePublicationStore(db) {
  function outsideTransaction() {
    if (db.isTransaction !== false) throw new Error('publication requires SQLite autocommit');
  }
  outsideTransaction();
  const file = db.prepare('PRAGMA database_list').all().find(row => row.name === 'main')?.file;
  const journal = db.prepare('PRAGMA main.journal_mode').get()?.journal_mode;
  if (!file || !['delete', 'truncate', 'persist', 'wal'].includes(journal)) {
    throw new Error('publication registry must use durable local SQLite journaling');
  }
  db.exec('PRAGMA main.synchronous = FULL');
  db.exec('CREATE TABLE IF NOT EXISTS main.lumos_search_publication (scope_key TEXT PRIMARY KEY, revision INTEGER NOT NULL CHECK(revision > 0), pointer TEXT NOT NULL) STRICT');
  const get = db.prepare('SELECT revision, pointer FROM main.lumos_search_publication WHERE scope_key=?');
  const insert = db.prepare('INSERT INTO main.lumos_search_publication VALUES (?, ?, ?) ON CONFLICT(scope_key) DO NOTHING');
  const update = db.prepare('UPDATE main.lumos_search_publication SET revision=?, pointer=? WHERE scope_key=? AND revision=?');
  return Object.freeze({
    read(key) {
      outsideTransaction();
      const row = get.get(key);
      if (!row) return null;
      const pointer = JSON.parse(row.pointer);
      if (pointer.revision !== row.revision) throw new Error('publication revision mismatch');
      return pointer;
    },
    compareAndSet(key, previous, next) {
      outsideTransaction();
      const payload = JSON.stringify(next);
      const result = previous === 0
        ? insert.run(key, next.revision, payload)
        : update.run(next.revision, payload, key, previous);
      return result.changes === 1;
    },
  });
}

function activePointer(store, key) {
  const value = store.read(key);
  if (value === null) return null;
  const {scopeKey, revision, generation, reconciledEpoch, policyFingerprint, indexFingerprint} = value;
  if (scopeKey !== key || !nat(revision) || revision === 0 || !generationId(generation) ||
      !nat(reconciledEpoch) || (policyFingerprint !== null && !digest(policyFingerprint)) ||
      (indexFingerprint !== true && !digest(indexFingerprint))) throw new Error('invalid publication pointer');
  return Object.freeze({scopeKey, revision, generation, reconciledEpoch, policyFingerprint, indexFingerprint});
}
const samePointer = (a, b) => b && a.revision === b.revision &&
  a.generation === b.generation && a.reconciledEpoch === b.reconciledEpoch &&
  a.policyFingerprint === b.policyFingerprint && a.indexFingerprint === b.indexFingerprint;
const matches = (pointer, policy) => policy && pointer.reconciledEpoch === policy.epoch &&
  pointer.policyFingerprint === policy.fingerprint;

function citedRows(rows) {
  if (!Array.isArray(rows)) return [];
  const result = [];
  for (let i = 0; i < Math.min(rows.length, LIMIT); i++) {
    const row = rows[i];
    if (!row || !bounded(row.locator, 2048) || !nat(row.revision) ||
        !bounded(row.snippet, 4096, 0)) continue;
    const out = {revision: row.revision, locator: row.locator, snippet: row.snippet};
    if (bounded(row.sourceId, 512) && bounded(row.nativeId, 512)) {
      out.sourceId = row.sourceId;
      out.nativeId = row.nativeId;
    } else if (bounded(row.id, 512)) out.id = row.id;
    else continue;
    if (bounded(row.title, 1000, 0)) out.title = row.title;
    if (bounded(row.kind, 64)) out.kind = row.kind;
    result.push(Object.freeze(out));
  }
  return result;
}

export function createSearchStage({authorize, readPolicy, openIndex, verify, query, publicationStore}) {
  const store = publicationStore ?? memoryStore();
  if (![authorize, readPolicy, openIndex, verify, query, store.read, store.compareAndSet]
    .every(fn => typeof fn === 'function')) throw new TypeError('missing search stage adapter');
  const durable = publicationStore != null;
  async function current(originalScope, scope, action) {
    // Original object lets host require provenance/branding; matching strings
    // alone never grant authority. Every call also checks the ledger's scope.
    if ((await authorize(originalScope, action)) !== true ||
        keyOf(scopeSnapshot(originalScope)) !== keyOf(scope)) return null;
    return policySnapshot(await readPolicy(scope, action), scope);
  }
  async function checkedIndex(scope, policy, generation, reconciledEpoch) {
    const binding = Object.freeze({scope, policy, generation, reconciledEpoch});
    const index = await openIndex(binding);
    if (!index) return null;
    const input = Object.freeze({...binding, index});
    const fingerprint = await verify(input);
    if (!digest(fingerprint) && !(fingerprint === true && !durable && policy.fingerprint === null)) return null;
    return {input, fingerprint};
  }

  return Object.freeze({
    async publish(originalScope, candidate) {
      try {
        const scope = scopeSnapshot(originalScope);
        const key = keyOf(scope);
        const {generation, reconciledEpoch, expectedPublicationRevision} = candidate;
        if (!generationId(generation) || !nat(reconciledEpoch) ||
            (expectedPublicationRevision !== undefined && !nat(expectedPublicationRevision))) return false;
        const policy = await current(originalScope, scope, 'publish');
        if (!policy || policy.epoch !== reconciledEpoch || (durable && !policy.fingerprint)) return false;
        const previous = activePointer(store, key);
        const revision = previous?.revision ?? 0;
        if ((expectedPublicationRevision !== undefined && expectedPublicationRevision !== revision) ||
            revision === Number.MAX_SAFE_INTEGER || previous?.reconciledEpoch > reconciledEpoch) return false;
        if (previous?.reconciledEpoch === reconciledEpoch &&
            (previous.policyFingerprint !== policy.fingerprint ||
              (previous.generation !== generation && expectedPublicationRevision !== revision))) return false;

        const opened = await checkedIndex(scope, policy, generation, reconciledEpoch);
        if (!opened || (previous?.generation === generation &&
            previous.indexFingerprint !== opened.fingerprint)) return false;
        if (!samePolicy(policy, await current(originalScope, scope, 'publish'))) return false;
        return store.compareAndSet(key, revision, Object.freeze({
          scopeKey: key, revision: revision + 1, generation, reconciledEpoch,
          policyFingerprint: policy.fingerprint, indexFingerprint: opened.fingerprint,
        })) === true;
      } catch { return false; }
    },
    async search(originalScope, userQuery) {
      try {
        if (!bounded(userQuery, 4096) || !userQuery.trim()) return [];
        const scope = scopeSnapshot(originalScope);
        const key = keyOf(scope);
        const policy = await current(originalScope, scope, 'search');
        if (!policy) return [];
        const active = activePointer(store, key);
        if (!active || !matches(active, policy) || (durable && !policy.fingerprint)) return [];
        const opened = await checkedIndex(scope, policy, active.generation, active.reconciledEpoch);
        if (!opened || opened.fingerprint !== active.indexFingerprint) return [];
        const rows = citedRows(await query(Object.freeze({...opened.input, query: userQuery, limit: LIMIT})));
        if ((await verify(opened.input)) !== active.indexFingerprint ||
            !samePolicy(policy, await current(originalScope, scope, 'search')) ||
            !samePointer(active, activePointer(store, key))) return [];
        return rows;
      } catch { return []; }
    },
  });
}
