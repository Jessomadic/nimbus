import {DatabaseSync} from 'node:sqlite';

import {readFileSync, lstatSync, openSync, closeSync} from 'node:fs';
import {resolve} from 'node:path';

export const SCHEMA_VERSION = '2';
const INDEX_ID = 0x4c584932;
const MAX_PREFLIGHT_BYTES = 128 * 1024 * 1024;
const indexReaders = new WeakMap();
export const LIMITS = Object.freeze({
  scopeChars: 200,
  idChars: 512,
  titleChars: 1000,
  bodyChars: 200_000,
  locatorChars: 2048,
  kindChars: 64,
  queryChars: 4096,
  queryTokens: 16,
  tokenChars: 64,
  defaultResults: 10,
  maxResults: 50,
  snippetTokens: 24,
});

const TOKEN_RE = /[\p{L}\p{N}\p{M}]+/gu;

function scopeString(value, name) {
  if (typeof value !== 'string' || value.length === 0 || value.length > LIMITS.scopeChars || !value.isWellFormed() || /[\u0000-\u001f]/.test(value)) {
    throw new TypeError(`context index scope ${name} must be a non-empty string of at most ${LIMITS.scopeChars} characters`);
  }
  return value;
}

export function boundedString(value, name, max, {allowEmpty = true} = {}) {
  if (typeof value !== 'string') throw new TypeError(`${name} must be a string`);
  if (!allowEmpty && value.length === 0) throw new TypeError(`${name} must not be empty`);
  if (value.length > max) throw new RangeError(`${name} exceeds ${max} characters`);
  if (value.includes('\u0000') || !value.isWellFormed()) throw new TypeError(`${name} must be well-formed text without NUL`);
  return value;
}

export function revisionValue(value) {
  if (!Number.isSafeInteger(value) || value < 0) throw new TypeError('revision must be a non-negative safe integer');
  return value;
}

function normalizeRow(row) {
  if (!row || typeof row !== 'object') throw new TypeError('row must be an object');
  return {
    sourceId: boundedString(row.sourceId, 'sourceId', LIMITS.idChars, {allowEmpty: false}),
    nativeId: boundedString(row.nativeId, 'nativeId', LIMITS.idChars, {allowEmpty: false}),
    revision: revisionValue(row.revision),
    title: boundedString(row.title ?? '', 'title', LIMITS.titleChars),
    body: boundedString(row.body ?? '', 'body', LIMITS.bodyChars),
    locator: boundedString(row.locator, 'locator', LIMITS.locatorChars, {allowEmpty: false}),
    kind: boundedString(row.kind, 'kind', LIMITS.kindChars, {allowEmpty: false}),
  };
}

// Convert arbitrary user text into a safe FTS5 expression of quoted literal tokens (implicit AND).
// Operators (OR, NOT, NEAR), column filters, prefixes (*), carets, parentheses and quotes can never
// survive: only letter/number/mark runs are kept and each is wrapped in double quotes.
export function literalQuery(userText) {
  if (typeof userText !== 'string') return null;
  const text = userText.slice(0, LIMITS.queryChars).normalize('NFKC').toLowerCase();
  const tokens = [];
  const seen = new Set();
  for (const match of text.matchAll(TOKEN_RE)) {
    const token = match[0].slice(0, LIMITS.tokenChars);
    if (seen.has(token)) continue;
    seen.add(token);
    tokens.push(`"${token}"`);
    if (tokens.length >= LIMITS.queryTokens) break;
  }
  return tokens.length ? tokens.join(' ') : null;
}

function initSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS sources (
      source_id TEXT PRIMARY KEY,
      revoked INTEGER NOT NULL DEFAULT 0 CHECK (revoked IN (0,1))
    ) STRICT;
    CREATE TABLE IF NOT EXISTS docs (
      id INTEGER PRIMARY KEY,
      source_id TEXT NOT NULL,
      native_id TEXT NOT NULL,
      revision INTEGER NOT NULL CHECK (revision >= 0),
      deleted INTEGER NOT NULL CHECK (deleted IN (0,1)),
      title TEXT,
      body TEXT,
      locator TEXT,
      kind TEXT,
      UNIQUE (source_id, native_id)
    ) STRICT;
    CREATE VIRTUAL TABLE IF NOT EXISTS docs_fts USING fts5(title, body, tokenize = 'unicode61 remove_diacritics 2');
  `);
  try { db.exec("INSERT INTO docs_fts(docs_fts, rank) VALUES('secure-delete', 1)"); }
  catch { /* page-level secure_delete still applies on older SQLite */ }
}

// The fixture owns a local directory: no uncoordinated file replacement, aliases,
// raw writers or backup restore while handles are active. Identity is not a signature.
// Use rollback-journal files only; never open or recover a preexisting sidecar here.
function statIfPresent(path) {
  try { return lstatSync(path); } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}
function rejectSidecars(path) {
  for (const suffix of ['-wal', '-shm', '-journal']) {
    if (statIfPresent(path + suffix)) throw new Error('context database has a sidecar; offline recovery required');
  }
}
function connect(path) {
  const db = new DatabaseSync(path, {enableForeignKeyConstraints: true, allowExtension: false});
  try {
    db.enableDefensive(true);
    db.exec('PRAGMA trusted_schema = OFF; PRAGMA busy_timeout = 1000; PRAGMA temp_store = MEMORY');
    return db;
  } catch (error) { db.close(); throw error; }
}
export function immediate(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* no active transaction */ }
    throw error;
  }
}
function schemaFingerprint(db) {
  return JSON.stringify(db.prepare(
    'SELECT type, name, tbl_name, sql FROM main.sqlite_schema ORDER BY type, name'
  ).all());
}
export function openScopedDatabase(filename, scope, applicationId, version, initSchema, validateContent) {
  if (typeof filename !== 'string' || !filename || filename.includes('\0')) throw new TypeError('invalid filename');
  if (!scope || typeof scope !== 'object') throw new TypeError('context scope {owner, audience} is required');
  const owner = scopeString(scope.owner, 'owner'), audience = scopeString(scope.audience, 'audience');
  const path = filename === ':memory:' ? filename : resolve(filename);
  const expectedDb = connect(':memory:');
  let expected;
  try { initSchema(expectedDb); expected = schemaFingerprint(expectedDb); }
  finally { expectedDb.close(); }

  function validate(db, full) {
    if (db.prepare('PRAGMA application_id').get().application_id !== applicationId ||
        db.prepare('PRAGMA user_version').get().user_version !== Number(version)) {
      throw new Error('context database identity or version mismatch');
    }
    if (schemaFingerprint(db) !== expected) throw new Error('context database schema mismatch');
    const identity = db.prepare('SELECT key, value FROM meta ORDER BY key').all();
    if (identity.length !== 3 || identity[0].key !== 'audience' || identity[0].value !== audience ||
        identity[1].key !== 'owner' || identity[1].value !== owner ||
        identity[2].key !== 'schema_version' || identity[2].value !== version) {
      throw new Error('context database missing identity or scope mismatch');
    }
    if (full) {
      const check = db.prepare('PRAGMA quick_check(1)').get();
      if (check?.quick_check !== 'ok') throw new Error('context database integrity check failed');
      validateContent?.(db);
    }
  }

  let fresh = path === ':memory:';
  if (!fresh) {
    rejectSidecars(path);
    const stat = statIfPresent(path);
    if (!stat) {
      // Atomically reserve an absent pathname. Another first-opener either sees a
      // complete validated DB or fails closed; an empty file is never adopted.
      closeSync(openSync(path, 'wx', 0o600));
      fresh = true;
    } else {
      if (!stat.isFile() || stat.nlink !== 1 || stat.size < 100 || stat.size > MAX_PREFLIGHT_BYTES) {
        throw new Error('context database is not an eligible standalone file');
      }
      // Inspect a detached image, not even a SQLite read-only connection to the
      // original (which could create SHM/WAL or attempt hot-journal recovery).
      const bytes = readFileSync(path);
      if (bytes.length < 100 || bytes.length > MAX_PREFLIGHT_BYTES ||
          bytes.toString('ascii', 0, 16) !== 'SQLite format 3\0' ||
          bytes[18] !== 1 || bytes[19] !== 1 ||
          bytes.readUInt32BE(68) !== applicationId || bytes.readUInt32BE(60) !== Number(version)) {
        throw new Error('context database has unsupported or missing on-disk identity');
      }
      const probe = connect(':memory:');
      try { probe.deserialize(bytes); validate(probe, true); }
      finally { probe.close(); }
      rejectSidecars(path);
    }
  }
  const db = connect(path);
  try {
    db.exec('PRAGMA secure_delete = ON; PRAGMA synchronous = FULL');
    if (fresh) {
      immediate(db, () => {
        initSchema(db);
        db.exec(`PRAGMA application_id = ${applicationId}; PRAGMA user_version = ${Number(version)}`);
        const put = db.prepare('INSERT INTO meta(key,value) VALUES (?,?)');
        put.run('schema_version', version);
        put.run('owner', owner);
        put.run('audience', audience);
        validate(db, true);
      });
    } else {
      // Recheck the live handle under a single snapshot. No persistent settings
      // or schema write is made on reopen.
      db.exec('BEGIN');
      try { validate(db, false); db.exec('COMMIT'); }
      catch (error) { try { db.exec('ROLLBACK'); } catch {} throw error; }
    }
    return {db, owner, audience};
  } catch (error) { db.close(); throw error; }
}

export function openContextIndex(filename, scope) {
  const {db, owner, audience} = openScopedDatabase(filename, scope, INDEX_ID, SCHEMA_VERSION, initSchema);
  let closed = false;
  try {
    const stmt = {
      sourceRevoked: db.prepare('SELECT revoked FROM sources WHERE source_id = ?'),
      current: db.prepare('SELECT id, revision, deleted FROM docs WHERE source_id = ? AND native_id = ?'),
      insertDoc: db.prepare('INSERT INTO docs(source_id, native_id, revision, deleted, title, body, locator, kind) VALUES (?, ?, ?, 0, ?, ?, ?, ?)'),
      insertTombstone: db.prepare('INSERT INTO docs(source_id, native_id, revision, deleted, title, body, locator, kind) VALUES (?, ?, ?, 1, NULL, NULL, NULL, NULL)'),
      updateDoc: db.prepare('UPDATE docs SET revision = ?, deleted = 0, title = ?, body = ?, locator = ?, kind = ? WHERE id = ?'),
      tombstone: db.prepare('UPDATE docs SET revision = ?, deleted = 1, title = NULL, body = NULL, locator = NULL, kind = NULL WHERE id = ?'),
      ftsDelete: db.prepare('DELETE FROM docs_fts WHERE rowid = ?'),
      ftsInsert: db.prepare('INSERT INTO docs_fts(rowid, title, body) VALUES (?, ?, ?)'),
      revoke: db.prepare('INSERT INTO sources(source_id, revoked) VALUES (?, 1) ON CONFLICT(source_id) DO UPDATE SET revoked = 1'),
      sourceRows: db.prepare('SELECT id FROM docs WHERE source_id = ?'),
      purgeSource: db.prepare('UPDATE docs SET deleted = 1, title = NULL, body = NULL, locator = NULL, kind = NULL WHERE source_id = ?'),
      eligible: db.prepare(`
        SELECT d.id, d.source_id AS sourceId, d.native_id AS nativeId, d.revision,
               d.title, d.body, d.locator, d.kind
        FROM docs d WHERE d.deleted = 0 AND NOT EXISTS
          (SELECT 1 FROM sources s WHERE s.source_id = d.source_id AND s.revoked = 1)
        ORDER BY d.id`),
      search: db.prepare(`
        SELECT d.source_id AS sourceId, d.native_id AS nativeId, d.revision AS revision, d.title AS title,
               d.locator AS locator, d.kind AS kind,
               snippet(docs_fts, 1, '', '', '…', ${LIMITS.snippetTokens}) AS snippet,
               bm25(docs_fts) AS score
        FROM docs_fts
        JOIN docs d ON d.id = docs_fts.rowid
        WHERE docs_fts MATCH ?
          AND d.deleted = 0
          AND NOT EXISTS (SELECT 1 FROM sources s WHERE s.source_id = d.source_id AND s.revoked = 1)
        ORDER BY score, d.id
        LIMIT ?`),
    };

    function ensureOpen() {
      if (closed) throw new Error('context index is closed');
    }

    function transaction(fn) {
      ensureOpen();
      return immediate(db, fn);
    }

    const isRevoked = (sourceId) => stmt.sourceRevoked.get(sourceId)?.revoked === 1;

    function upsert(row) {
      const r = normalizeRow(row);
      return transaction(() => {
        if (isRevoked(r.sourceId)) return false;
        const cur = stmt.current.get(r.sourceId, r.nativeId);
        if (cur && r.revision <= cur.revision) return false; // stale, equal, or below a tombstone
        let id;
        if (cur) {
          id = cur.id;
          stmt.updateDoc.run(r.revision, r.title, r.body, r.locator, r.kind, id);
          stmt.ftsDelete.run(id);
        } else {
          id = Number(stmt.insertDoc.run(r.sourceId, r.nativeId, r.revision, r.title, r.body, r.locator, r.kind).lastInsertRowid);
        }
        stmt.ftsInsert.run(id, r.title, r.body);
        return true;
      });
    }

    function remove(sourceId, nativeId, revision) {
      boundedString(sourceId, 'sourceId', LIMITS.idChars, {allowEmpty: false});
      boundedString(nativeId, 'nativeId', LIMITS.idChars, {allowEmpty: false});
      revisionValue(revision);
      return transaction(() => {
        if (isRevoked(sourceId)) return false;
        const cur = stmt.current.get(sourceId, nativeId);
        if (cur && revision <= cur.revision) return false;
        if (cur) {
          stmt.tombstone.run(revision, cur.id);
          stmt.ftsDelete.run(cur.id);
        } else {
          // Tombstone for a never-seen row so an older replayed revision cannot appear later.
          stmt.insertTombstone.run(sourceId, nativeId, revision);
        }
        return true;
      });
    }

    function revokeSource(sourceId) {
      boundedString(sourceId, 'sourceId', LIMITS.idChars, {allowEmpty: false});
      return transaction(() => {
        const wasRevoked = isRevoked(sourceId);
        stmt.revoke.run(sourceId);
        for (const {id} of stmt.sourceRows.all(sourceId)) stmt.ftsDelete.run(id);
        stmt.purgeSource.run(sourceId);
        return !wasRevoked;
      });
    }

    function search(userText, options = {}) {
      ensureOpen();
      const expression = literalQuery(userText);
      if (!expression) return [];
      const requested = Number.isSafeInteger(options?.limit) ? options.limit : LIMITS.defaultResults;
      const limit = Math.max(1, Math.min(LIMITS.maxResults, requested));
      return stmt.search.all(expression, limit).map((r) => Object.freeze({
        sourceId: r.sourceId,
        nativeId: r.nativeId,
        revision: r.revision,
        title: r.title,
        locator: r.locator,
        kind: r.kind,
        snippet: r.snippet,
        score: r.score,
      }));
    }

    function rebuild() {
      return transaction(() => {
        // Defensive purge: any row of a revoked source loses content even if row state was altered.
        db.exec(`UPDATE docs SET deleted = 1, title = NULL, body = NULL, locator = NULL, kind = NULL
                 WHERE source_id IN (SELECT source_id FROM sources WHERE revoked = 1)`);
        db.exec('DELETE FROM docs_fts');
        db.exec(`INSERT INTO docs_fts(rowid, title, body)
                 SELECT id, coalesce(title, ''), coalesce(body, '') FROM docs WHERE deleted = 0`);
        db.exec("INSERT INTO docs_fts(docs_fts) VALUES('integrity-check')");
        const expected = db.prepare('SELECT count(*) AS n FROM docs WHERE deleted = 0').get().n;
        const indexed = db.prepare('SELECT count(*) AS n FROM docs_fts').get().n;
        if (expected !== indexed) throw new Error(`context index rebuild count mismatch (${indexed} != ${expected})`);
        db.exec("INSERT INTO docs_fts(docs_fts) VALUES('optimize')");
        return {indexed};
      });
    }

    function verify() {
      ensureOpen();
      db.exec("INSERT INTO docs_fts(docs_fts) VALUES('integrity-check')");
      const live = db.prepare('SELECT count(*) AS n FROM docs WHERE deleted = 0').get().n;
      const indexed = db.prepare('SELECT count(*) AS n FROM docs_fts').get().n;
      const orphans = db.prepare('SELECT count(*) AS n FROM docs_fts f LEFT JOIN docs d ON d.id = f.rowid WHERE d.id IS NULL OR d.deleted = 1').get().n;
      const revokedLive = db.prepare(`SELECT count(*) AS n FROM docs WHERE deleted = 0 AND source_id IN (SELECT source_id FROM sources WHERE revoked = 1)`).get().n;
      return {ok: live === indexed && orphans === 0 && revokedLive === 0, live, indexed, orphans, revokedLive};
    }

    function close() {
      if (closed) return;
      closed = true;
      db.close();
    }

    const index = Object.freeze({owner, audience, upsert, search, remove, revokeSource, rebuild, verify, close});
    indexReaders.set(index, (permit, query, options) => {
      ensureOpen();
      const expression = literalQuery(query);
      if (!expression) return [];
      const requested = Number.isSafeInteger(options?.limit) ? options.limit : LIMITS.defaultResults;
      const limit = Math.max(1, Math.min(LIMITS.maxResults, requested));
      const scratch = connect(':memory:');
      try {
        scratch.exec(`CREATE VIRTUAL TABLE authorized USING fts5(title, body, tokenize = 'unicode61 remove_diacritics 2')`);
        const put = scratch.prepare('INSERT INTO authorized(rowid,title,body) VALUES (?,?,?)');
        const visible = [];
        let volume = 0;
        // The iterator holds one index snapshot. Filter first, then build the
        // ranking corpus; MATCH, BM25 and snippet never see a denied document.
        for (const row of stmt.eligible.iterate()) {
          if (!permit(row.sourceId, row.nativeId, row.revision)) continue;
          volume += (row.title?.length ?? 0) + (row.body?.length ?? 0);
          if (volume > 8_000_000 || visible.length >= 10_000) throw new Error('authorized fixture corpus exceeds search budget');
          visible.push(row);
          put.run(visible.length, row.title, row.body);
        }
        return scratch.prepare(`
          SELECT rowid, snippet(authorized, 1, '', '', '…', ${LIMITS.snippetTokens}) AS snippet,
                 bm25(authorized) AS score
          FROM authorized WHERE authorized MATCH ? ORDER BY score, rowid LIMIT ?
        `).all(expression, limit).map(({rowid, snippet, score}) => {
          const {sourceId, nativeId, revision, title, locator, kind} = visible[rowid - 1];
          return Object.freeze({sourceId, nativeId, revision, title, locator, kind, snippet, score});
        });
      } finally { scratch.close(); }
    });
    return index;
  } catch (error) { db.close(); throw error; }
}

// Internal fixture seam, not an authorization API. Never expose the raw index
// or module helpers to a caller who is only authorized to use policy.search.
export function searchAuthorizedIndex(index, owner, audience, permit, query, options) {
  const read = indexReaders.get(index);
  if (!read || index.owner !== owner || index.audience !== audience) throw new Error('untrusted index or scope mismatch');
  return read(permit, query, options);
}
