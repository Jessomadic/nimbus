// Lumos context v2: private composition service (readiness candidate, not wired
// into live boot configuration). Composes the staged, byte-identical modules:
//   context-index.mjs  real SQLite FTS5 index generations
//   context-policy.mjs independent durable policy ledger (authoritative admission)
//   search-stage.mjs   publication/serving seam with durable generation pointer
//   topic-graph.mjs    project IDs, aliases and reviewed evidence links
// Default-off: unless options.enabled === true, no other option is read and no
// callback, database or file operation happens.
import {createHash} from 'node:crypto';
import {closeSync, fstatSync, lstatSync, openSync, readFileSync, readSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {openContextIndex} from './context-index.mjs';
import {openContextPolicy} from './context-policy.mjs';
import {createSearchStage, createSqlitePublicationStore} from './search-stage.mjs';

export const QUERY_MAX_CHARS = 256;
const RESULT_FIELDS = ['sourceId', 'nativeId', 'revision', 'locator', 'title', 'kind', 'snippet'];

const text = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max &&
  value.isWellFormed() && !/[\p{Cc}\p{Cf}]/u.test(value);

function scopeOf(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const {owner, audience, chat} = raw;
  if (![owner, audience, chat].every(v => text(v, 200) && v === v.trim())) return null;
  return Object.freeze({owner, audience, chat});
}

// Query is a bounded string, or {text, project} where project is an exact
// project ID, title or alias selection. No other caller field is consulted.
function parseQuery(query) {
  let body, project;
  if (typeof query === 'string') body = query;
  else if (query && typeof query === 'object' && !Array.isArray(query)) {
    body = query.text;
    project = query.project;
  } else return null;
  const ok = v => text(v, QUERY_MAX_CHARS) && v.trim().length > 0;
  if (!ok(body) || (project !== undefined && !ok(project))) return null;
  return {text: body.trim(), project: project === undefined ? undefined : project.trim()};
}

function existingFile(path) {
  if (typeof path !== 'string' || !path) return null;
  try { return lstatSync(path).isFile() ? path : null; } catch { return null; }
}
const sha256 = (...parts) => {
  const hash = createHash('sha256');
  for (const part of parts) hash.update(part);
  return hash.digest('hex');
};
const evidenceKey = e => JSON.stringify([e.sourceId, e.nativeId, e.revision, e.locator]);
const scopeKey = s => JSON.stringify([s.owner, s.audience, s.chat]);

function outcome(status, extra = {}) {
  const {results = [], ...rest} = extra;
  return Object.freeze({status, ...rest, results: Object.freeze(results)});
}

function citation(row, link) {
  const out = {};
  for (const field of RESULT_FIELDS) if (row[field] !== undefined) out[field] = row[field];
  if (link) {
    out.projectId = link.projectId;
    out.relation = link.relation;
  }
  return Object.freeze(out);
}

// Real FTS5 behavior probe on the executing runtime. No lexical fallback exists.
export function probeFts5() {
  const db = new DatabaseSync(':memory:', {allowExtension: false});
  try {
    const info = db.prepare(
      "SELECT sqlite_compileoption_used('ENABLE_FTS5') AS fts5, sqlite_version() AS version").get();
    db.exec('CREATE VIRTUAL TABLE probe USING fts5(body)');
    db.prepare('INSERT INTO probe(rowid, body) VALUES (1, ?)').run('lumos context probe');
    const hit = db.prepare('SELECT rowid FROM probe WHERE probe MATCH ?').all('"context"');
    db.prepare('DELETE FROM probe WHERE rowid = 1').run();
    const after = db.prepare('SELECT count(*) AS n FROM probe WHERE probe MATCH ?').get('"context"').n;
    if (info.fts5 !== 1 || hit.length !== 1 || hit[0].rowid !== 1 || after !== 0) {
      throw new Error('FTS5 behavior probe failed');
    }
    return Object.freeze({mode: 'fts5', sqliteVersion: info.version, node: process.version});
  } finally { db.close(); }
}

const disabledService = Object.freeze({
  enabled: false,
  async initialize() { return {status: 'disabled'}; },
  async lookup() { return {status: 'disabled', results: []}; },
  async publish() { return false; },
  close() {},
});


const stat = path => {
  try { return lstatSync(path, {bigint: true}); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
};
function withoutSidecars(path) {
  for (const suffix of ['-journal', '-wal', '-shm']) {
    if (stat(path + suffix)) throw new Error('SQLite sidecar requires offline reconciliation');
  }
}
const sameFile = (a, b) => !!(a && b && a.dev === b.dev && a.ino === b.ino);
const stamp = s => [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':');
function standalone(path) {
  const before = stat(path);
  if (!before?.isFile() || before.nlink !== 1n) throw new Error('not an independent SQLite file');
  withoutSidecars(path);
  const fd = openSync(path, 'r');
  try {
    const header = Buffer.alloc(20);
    if (readSync(fd, header) !== 20 || header.toString('ascii', 0, 16) !== 'SQLite format 3\0' ||
        header[18] !== 1 || header[19] !== 1 || !sameFile(before, fstatSync(fd, {bigint: true}))) {
      throw new Error('SQLite file must be in standalone rollback mode');
    }
  } finally { closeSync(fd); }
  withoutSidecars(path);
  if (!sameFile(before, stat(path))) throw new Error('SQLite file replaced');
  return before;
}
function sampleImage(path, prefix = '') {
  const before = standalone(path);
  if (before.size > 128n * 1024n * 1024n) throw new Error('SQLite file exceeds fixture limit');
  const digest = sha256(prefix, readFileSync(path));
  if (stamp(before) !== stamp(standalone(path))) throw new Error('SQLite file changed while sampled');
  return {digest, stamp: stamp(before)};
}
const sameImage = (a, b) => a.digest === b.digest && a.stamp === b.stamp;
const samePolicy = (a, b) => !!(a && b && a.epoch === b.epoch &&
  a.fingerprint === b.fingerprint && a.stamp === b.stamp);
const samePointer = (a, b) => a === b || !!(a && b &&
  ['scopeKey', 'revision', 'generation', 'reconciledEpoch', 'policyFingerprint', 'indexFingerprint']
    .every(key => a[key] === b[key]));
function readOnly(file) {
  const db = new DatabaseSync(file, {readOnly: true, allowExtension: false});
  try { db.exec('PRAGMA trusted_schema = OFF; PRAGMA busy_timeout = 1000'); return db; }
  catch (error) { db.close(); throw error; }
}

// Resolve only within the subset with a current, approved link to an exact live,
// ledger-admitted endpoint. This is independent of FTS ranking and result limits.
// Precedence and caps are applied after visibility, so hidden IDs/titles cannot
// shadow visible aliases and hidden choices cannot consume visible slots.
function selectProjects(call, graph, entry, q, rows, fallback) {
  const opened = [];
  function snapshot(path) {
    const db = readOnly(path);
    opened.push(db);
    db.exec('BEGIN');
    return db;
  }
  try {
    const g = snapshot(graph.path);
    if (g.prepare('PRAGMA application_id').get().application_id !== 0x54475231 ||
        g.prepare('PRAGMA user_version').get().user_version !== 1) throw new Error('graph identity');
    const bound = g.prepare('SELECT owner, audience FROM graph_scope WHERE singleton = 1').get();
    if (bound?.owner !== call.scope.owner || bound.audience !== call.scope.audience) throw new Error('graph scope');
    const policy = snapshot(call.policyPath);
    const index = snapshot(entry.file);
    const permitted = policy.prepare(`SELECT 1 AS ok FROM source_policy WHERE source_id=? AND revoked=0
      AND NOT EXISTS (SELECT 1 FROM deletions WHERE source_id=source_policy.source_id AND native_id=? AND revision>=?)`);
    const live = index.prepare(`SELECT 1 AS ok FROM docs d
      WHERE d.source_id=? AND d.native_id=? AND d.revision=? AND d.locator=? AND d.deleted=0
        AND NOT EXISTS (SELECT 1 FROM sources s WHERE s.source_id=d.source_id AND s.revoked=1)`);
    const links = g.prepare(`SELECT source_id, native_id, evidence_revision, locator, relation FROM links
      WHERE project_id=? AND project_revision=? AND state='approved' ORDER BY id`);
    const value = q.project ?? q.text;
    const key = value.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim().normalize('NFKC');
    const candidates = g.prepare(`SELECT id, title, revision,
        CASE WHEN id=? THEN 0 WHEN title_key=? THEN 1 ELSE 2 END AS priority
      FROM projects WHERE id=? OR title_key=? OR id IN (SELECT project_id FROM aliases WHERE name_key=?)
      ORDER BY priority, id`);
    const choices = [];
    let priority, selectedLinks;
    for (const project of candidates.iterate(value, key, value, key, key)) {
      if (priority !== undefined && project.priority !== priority) break;
      if (!text(project.id, QUERY_MAX_CHARS) || !text(project.title, QUERY_MAX_CHARS)) continue;
      const visible = new Map();
      for (const link of links.iterate(project.id, project.revision)) {
        const {source_id: sourceId, native_id: nativeId, evidence_revision: revision, locator, relation} = link;
        if (!/^[a-z][a-z0-9_-]{0,63}$/u.test(relation) ||
            !permitted.get(sourceId, nativeId, revision) ||
            !live.get(sourceId, nativeId, revision, locator)) continue;
        visible.set(evidenceKey({sourceId, nativeId, revision, locator}), {projectId: project.id, relation});
      }
      if (!visible.size) continue;
      priority = project.priority;
      choices.push(Object.freeze({projectId: project.id, title: project.title}));
      selectedLinks = visible;
      if (choices.length === 50) break;
    }
    if (!choices.length) return fallback;
    if (choices.length > 1) return outcome('ambiguous', {choices: Object.freeze(choices)});
    return outcome('ok', {project: choices[0], results: rows.filter(r => selectedLinks.has(evidenceKey(r)))
      .map(r => citation(r, selectedLinks.get(evidenceKey(r))))});
  } finally {
    for (const db of opened.reverse()) db.close();
  }
}

/**
 * createContextService({enabled, resolveScope, readPolicyState, storage})
 *  enabled            must be exactly true; anything else is default-off.
 *  resolveScope(req)  trusted host: verified {owner, audience, chat} for the
 *                     transport-verified request, or null. Message text/fields
 *                     are never used as scope by this service.
 *  readPolicyState(s) trusted host durable state {active, scope, epoch, fingerprint};
 *                     fingerprint must equal sha256 of the current standalone ledger file.
 *  storage            trusted host layout: {publicationFile, policyFile(scope),
 *                     indexFile(scope, generation), graphFile?(scope)}.
 */
export function createContextService(options) {
  if (options?.enabled !== true) return disabledService;
  const {resolveScope, readPolicyState, storage} = options;
  if (typeof resolveScope !== 'function' || typeof readPolicyState !== 'function' || !storage ||
      typeof storage.policyFile !== 'function' || typeof storage.indexFile !== 'function' ||
      typeof storage.publicationFile !== 'string' ||
      (storage.graphFile !== undefined && typeof storage.graphFile !== 'function')) {
    throw new TypeError('enabled context service requires trusted host adapters');
  }

  const registryPath = storage.publicationFile;
  let runtime = null, fts5Error = false, closed = false;

  function probe() {
    if (closed) return {status: 'unavailable', reason: 'closed'};
    if (!runtime && !fts5Error) {
      try { runtime = probeFts5(); } catch { fts5Error = true; }
    }
    return fts5Error ? {status: 'unavailable', reason: 'fts5'} : {status: 'ready', runtime};
  }

  function writableRegistry() {
    const prior = stat(registryPath);
    if (prior) standalone(registryPath);
    withoutSidecars(registryPath);
    const db = new DatabaseSync(registryPath, {allowExtension: false});
    try {
      db.exec('PRAGMA trusted_schema = OFF; PRAGMA busy_timeout = 1000');
      const store = createSqlitePublicationStore(db);
      return {db, store, identity: standalone(registryPath)};
    } catch (error) { db.close(); throw error; }
  }

  async function begin(request) {
    let scope;
    try { scope = scopeOf(await resolveScope(request)); } catch { return null; }
    if (!scope) return null;
    let policyPath = null;
    try { policyPath = existingFile(await storage.policyFile(scope)); } catch {}
    return {scope, policyPath, indexes: [], policies: [], pointer: undefined, registryIdentity: null,
      ledger: null, queried: false, raw: 0, publish: false};
  }

  function end(call) {
    for (const {index} of call.indexes) { try { index.close(); } catch {} }
    try { call.ledger?.close(); } catch {}
    try { call.writer?.db.close(); } catch {}
  }

  function samplePolicy(call, raw) {
    if (closed || raw?.active !== true || !Number.isSafeInteger(raw.epoch) || raw.epoch < 0 ||
        !scopeOf(raw.scope) || scopeKey(raw.scope) !== scopeKey(call.scope) ||
        typeof raw.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(raw.fingerprint)) return null;
    const image = sampleImage(call.policyPath);
    if (image.digest !== raw.fingerprint) return null;
    return {active: true, scope: call.scope, epoch: raw.epoch, fingerprint: raw.fingerprint, stamp: image.stamp};
  }

  function readPointer(call, key) {
    if (call.publish && !call.registryIdentity && !stat(registryPath)) {
      withoutSidecars(registryPath);
      return null;
    }
    const identity = standalone(registryPath);
    if (call.registryIdentity && !sameFile(identity, call.registryIdentity)) throw new Error('registry replaced');
    call.registryIdentity ??= identity;
    const db = readOnly(registryPath);
    try {
      const row = db.prepare('SELECT revision, pointer FROM main.lumos_search_publication WHERE scope_key=?').get(key);
      if (!sameFile(identity, standalone(registryPath))) throw new Error('registry replaced');
      if (!row) return null;
      const pointer = JSON.parse(row.pointer);
      if (pointer.revision !== row.revision) throw new Error('publication revision mismatch');
      return pointer;
    } finally { db.close(); }
  }

  function stageFor(call) {
    return createSearchStage({
      publicationStore: {
        read(key) {
          const pointer = readPointer(call, key);
          if (call.pointer === undefined) call.pointer = pointer;
          return pointer;
        },
        compareAndSet(key, revision, value) {
          // No asynchronous work follows these on-disk checks before the CAS.
          const [first] = call.policies;
          const entry = call.indexes[0];
          if (closed || !first || !entry ||
              !samePointer(call.pointer, readPointer(call, key)) ||
              !sameImage(entry.image, sampleImage(entry.file, entry.prefix)) ||
              !policyOnDisk(call, first)) return false;
          call.writer = writableRegistry();
          if (call.registryIdentity && !sameFile(call.writer.identity, call.registryIdentity)) return false;
          if (!policyOnDisk(call, first)) return false;
          return call.writer.store.compareAndSet(key, revision, value);
        },
      },
      authorize: async (original, action) => original === call.scope &&
        (action === 'search' || (action === 'publish' && call.publish)),
      readPolicy: async () => {
        let snapshot = null;
        try { snapshot = samplePolicy(call, await readPolicyState(call.scope)); } catch {}
        if (call.policies.length && !samePolicy(call.policies[0], snapshot)) snapshot = null;
        call.policies.push(snapshot);
        return snapshot;
      },
      openIndex: async ({scope, generation}) => {
        const file = existingFile(await storage.indexFile(call.scope, generation));
        const [first] = call.policies;
        if (!file || !first || !policyOnDisk(call, first)) return null;
        const bound = {owner: scope.owner, audience: scope.audience};
        call.ledger = openContextPolicy(call.policyPath, bound);
        const prefix = `lumos-context-index\0${generation}\0`;
        const image = sampleImage(file, prefix);
        const index = openContextIndex(file, bound);
        call.indexes.push({index, file, generation, prefix, image});
        return index;
      },
      verify: async ({index, generation}) => {
        const entry = call.indexes.find(e => e.index === index);
        if (!entry || entry.generation !== generation || !index.verify().ok ||
            !sameImage(entry.image, sampleImage(entry.file, entry.prefix))) return null;
        return entry.image.digest;
      },
      query: async ({index, query, limit}) => {
        if (!policyOnDisk(call, call.policies[0])) return [];
        const rows = call.ledger.search(index, query, {limit});
        call.queried = true;
        call.raw = rows.length;
        return rows;
      },
    });
  }

  function policyOnDisk(call, snapshot) {
    const image = sampleImage(call.policyPath);
    return image.digest === snapshot.fingerprint && image.stamp === snapshot.stamp;
  }

  function stillCurrent(call, raw, graph) {
    const [first] = call.policies;
    const entry = call.indexes[0];
    return call.pointer && entry &&
      samePolicy(first, samplePolicy(call, raw)) &&
      sameImage(entry.image, sampleImage(entry.file, entry.prefix)) &&
      (!graph || (graph.image ? sameImage(graph.image, sampleImage(graph.path)) : !stat(graph.path))) &&
      samePointer(call.pointer, readPointer(call, scopeKey(call.scope))) &&
      policyOnDisk(call, first);
  }

  return Object.freeze({
    enabled: true,
    async initialize() {
      const ready = probe();
      if (ready.status !== 'ready') return ready;
      try { writableRegistry().db.close(); return ready; }
      catch { return {status: 'unavailable', reason: 'publication'}; }
    },

    async publish(request, candidate) {
      if (probe().status !== 'ready' || !candidate || typeof candidate !== 'object') return false;
      const call = await begin(request);
      if (!call || closed) return false;
      call.publish = true;
      try {
        const {generation, reconciledEpoch, expectedPublicationRevision} = candidate;
        return await stageFor(call).publish(call.scope, {generation, reconciledEpoch, expectedPublicationRevision});
      } catch { return false; } finally { end(call); }
    },

    async lookup(request, query) {
      if (closed) return outcome('unavailable', {reason: 'closed'});
      const q = parseQuery(query);
      if (!q) return outcome('invalid');
      const call = await begin(request);
      if (!call) return outcome('denied');
      const stale = () => outcome('unavailable', {reason: 'policy_or_generation_not_current'});
      try {
        const init = probe();
        if (init.status !== 'ready') return outcome('unavailable', {reason: init.reason});
        try { standalone(call.policyPath); }
        catch { return outcome('unavailable', {reason: 'policy'}); }
        const rows = await stageFor(call).search(call.scope, q.text);
        if (!call.queried || call.policies.length < 2 || !call.policies.every(Boolean) ||
            (rows.length === 0 && call.raw > 0) ||
            !samePointer(call.pointer, readPointer(call, scopeKey(call.scope)))) return stale();

        const path = storage.graphFile ? await storage.graphFile(call.scope) : null;
        let graph = path == null ? null : {path, image: null};
        let result = q.project !== undefined ? outcome('not_found') :
          outcome('ok', {results: rows.map(r => citation(r))});
        if (path != null && stat(path)) {
          graph = {path, image: sampleImage(path)};
          const entry = call.indexes[0];
          result = selectProjects(call, graph, entry, q, rows, result);
        }

        // Buffer all variants, including empty and ambiguous, until after graph work
        // and the final trusted-host await. Recheck local state in the same turn.
        const raw = await readPolicyState(call.scope);
        return stillCurrent(call, raw, graph) ? result : stale();
      } catch {
        return stale();
      } finally { end(call); }
    },

    close() { closed = true; },
  });
}
