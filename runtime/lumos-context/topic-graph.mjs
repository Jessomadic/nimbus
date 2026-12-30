import { createHash } from 'node:crypto';
import { closeSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, normalize, parse } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { types } from 'node:util';

const APP_ID = 0x54475231;
const VERSION = 1;
const MAX_MATCHES = 50;
const invalid = field => new TypeError('invalid ' + field);

function string(value, field, max) {
  if (typeof value !== 'string' || !value.length || value.length > max ||
      !value.isWellFormed() || /[\p{Cc}\p{Cf}]/u.test(value) || !value.trim()) {
    throw invalid(field);
  }
  return value;
}

function identity(value, field) {
  const id = string(value, field, 256);
  if (id !== id.trim()) throw invalid(field);
  return id;
}

function revision(value) {
  if (!Number.isSafeInteger(value) || value < 1) throw invalid('revision');
  return value;
}

function nameKey(value) {
  const key = value.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim().normalize('NFKC');
  return string(key, 'normalized name', 512);
}

function labels(value, field) {
  if (!Array.isArray(value) || value.length > 32) throw invalid(field);
  const seen = new Set();
  const output = [];
  for (const item of value) {
    const label = string(item, field, 256).trim();
    const key = nameKey(label);
    if (!seen.has(key)) {
      output.push(label);
      seen.add(key);
    }
  }
  return output;
}

function stat(path) {
  try { return lstatSync(path); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

function reserveOrVerify(filename) {
  if (filename === ':memory:') return true;
  string(filename, 'database path', 4096);
  const root = parse(filename).root;
  const tail = filename.slice(root.length);
  // Caller must own the local directory; path checks are not an OS sandbox
  // and cannot secure a directory concurrently replaced by an untrusted writer.
  if (!isAbsolute(filename) || !tail || filename.startsWith('\\\\') ||
      /(^|[\\/])\.{1,2}([\\/]|$)/u.test(tail) || tail.includes(':')) {
    throw invalid('database path');
  }
  if (process.platform === 'win32' && (
      !/^[A-Za-z]:[\\/]$/u.test(root) ||
      tail.split(/[\\/]/u).some(part => !part || /[. ]$/u.test(part) ||
        /^(?:CON|PRN|AUX|NUL|COM[0-9¹²³]|LPT[0-9¹²³])(?:\.|$)/iu.test(part)))) {
    throw invalid('database path');
  }
  const parent = dirname(filename);
  if (normalize(realpathSync(parent)) !== normalize(parent)) throw invalid('database directory alias');
  for (let dir = parent; ; dir = dirname(dir)) {
    if (!lstatSync(dir).isDirectory()) throw invalid('database directory');
    if (dirname(dir) === dir) break;
  }
  for (const suffix of ['-journal', '-wal', '-shm']) {
    if (stat(filename + suffix)) throw new Error('graph database has a sidecar; offline recovery required');
  }
  const existing = stat(filename);
  if (!existing) {
    closeSync(openSync(filename, 'wx', 0o600));
    return true;
  }
  if (!existing.isFile() || existing.nlink !== 1 || normalize(realpathSync(filename)) !== normalize(filename)) {
    throw invalid('database file');
  }
  const header = Buffer.alloc(100);
  const fd = openSync(filename, 'r');
  try {
    if (readSync(fd, header, 0, header.length, 0) !== header.length ||
        header.toString('ascii', 0, 16) !== 'SQLite format 3\0' ||
        header.readUInt32BE(68) !== APP_ID) throw new Error('not a topic graph database');
  } finally {
    closeSync(fd);
  }
  return false;
}

const SCHEMA = `
  CREATE TABLE graph_scope (
    singleton INTEGER PRIMARY KEY CHECK(singleton = 1), owner TEXT NOT NULL, audience TEXT NOT NULL
  ) STRICT;
  CREATE TABLE projects (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, title_key TEXT NOT NULL,
    aliases TEXT NOT NULL, tags TEXT NOT NULL, revision INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX project_names ON projects(title_key, id);
  CREATE TABLE aliases (
    name_key TEXT NOT NULL, project_id TEXT NOT NULL REFERENCES projects(id),
    PRIMARY KEY(name_key, project_id)
  ) STRICT;
  CREATE TABLE links (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), project_revision INTEGER NOT NULL,
    relation TEXT NOT NULL, source_id TEXT NOT NULL, native_id TEXT NOT NULL,
    evidence_revision INTEGER NOT NULL, locator TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('pending','approved','rejected','undone'))
  ) STRICT;
  CREATE INDEX approved_links ON links(project_id, state, id);
  CREATE TABLE corrections (
    seq INTEGER PRIMARY KEY, link_id TEXT NOT NULL REFERENCES links(id),
    action TEXT NOT NULL CHECK(action IN ('proposed','approved','rejected','undone')),
    actor TEXT NOT NULL, recorded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  ) STRICT;
`;

function project(row) {
  return {id: row.id, title: row.title, aliases: JSON.parse(row.aliases),
    tags: JSON.parse(row.tags), revision: row.revision};
}
function citation(row) {
  return {sourceId: row.source_id, nativeId: row.native_id,
    revision: row.evidence_revision, locator: row.locator};
}

export function openTopicGraph(filename, scope, {authorizeEvidence} = {}) {
  const owner = identity(scope?.owner, 'owner');
  const audience = identity(scope?.audience, 'audience');
  if (authorizeEvidence !== undefined && typeof authorizeEvidence !== 'function') {
    throw invalid('authorizeEvidence');
  }
  const fresh = reserveOrVerify(filename);
  const db = new DatabaseSync(filename, {enableForeignKeyConstraints: true, allowExtension: false});
  function tx(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  try {
    db.exec('PRAGMA trusted_schema=OFF');
    if (fresh) {
      tx(() => {
        db.exec(SCHEMA + `PRAGMA application_id=${APP_ID}; PRAGMA user_version=${VERSION};`);
        db.prepare('INSERT INTO graph_scope VALUES (1, ?, ?)').run(owner, audience);
      });
    } else {
      if (db.prepare('PRAGMA application_id').get().application_id !== APP_ID ||
          db.prepare('PRAGMA user_version').get().user_version !== VERSION ||
          db.prepare('PRAGMA journal_mode').get().journal_mode !== 'delete') {
        throw new Error('unsupported topic graph database');
      }
      const bound = db.prepare('SELECT owner, audience FROM graph_scope WHERE singleton = 1').get();
      if (bound?.owner !== owner || bound.audience !== audience) throw new Error('graph scope mismatch');
    }
  } catch (error) {
    db.close();
    throw error;
  }

  let closed = false;
  let inPolicy = false;
  function ready() {
    if (closed || inPolicy) throw new Error('graph closed or reentrant policy call');
  }
  // The resolver must verify that the exact source endpoint, revision and
  // locator still exist and are accessible to this owner and audience.
  function authorized(projectId, projectRevision, evidence) {
    inPolicy = true;
    try {
      const result = authorizeEvidence?.(Object.freeze({
        owner, audience, scope: Object.freeze({owner, audience}), projectId, projectRevision,
        evidence: Object.freeze({...evidence})
      }));
      // Deny a misconfigured async policy without leaving an unhandled rejection.
      if (types.isPromise(result)) Promise.prototype.then.call(result, undefined, () => {});
      return result === true;
    } catch {
      return false;
    } finally {
      inPolicy = false;
    }
  }

  const byId = db.prepare('SELECT * FROM projects WHERE id = ?');
  const linkById = db.prepare('SELECT * FROM links WHERE id = ?');
  const audit = db.prepare('INSERT INTO corrections(link_id, action, actor) VALUES(?, ?, ?)');
  function setState(id, state) {
    db.prepare('UPDATE links SET state = ? WHERE id = ?').run(state, id);
    audit.run(id, state, owner);
    return true;
  }

  return {
    upsertProject(input) {
      ready();
      const id = identity(input.id, 'project ID');
      const title = string(input.title, 'title', 256).trim();
      const key = nameKey(title);
      const aliases = JSON.stringify(labels(input.aliases, 'aliases'));
      const tags = JSON.stringify(labels(input.tags, 'tags'));
      const rev = revision(input.revision);
      return tx(() => {
        const prev = byId.get(id);
        if (prev && rev <= prev.revision) {
          if (rev === prev.revision && title === prev.title && aliases === prev.aliases && tags === prev.tags) {
            return project(prev);
          }
          throw new Error('stale or conflicting project revision');
        }
        db.prepare(`INSERT INTO projects VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET title=excluded.title, title_key=excluded.title_key,
          aliases=excluded.aliases, tags=excluded.tags, revision=excluded.revision`).run(id, title, key, aliases, tags, rev);
        db.prepare('DELETE FROM aliases WHERE project_id = ?').run(id);
        const insert = db.prepare('INSERT INTO aliases VALUES (?, ?)');
        for (const alias of JSON.parse(aliases)) insert.run(nameKey(alias), id);
        return project(byId.get(id));
      });
    },

    resolve(query) {
      ready();
      const value = string(query, 'query', 256).trim();
      const exact = byId.get(value);
      if (exact) return {state: 'resolved', projects: [project(exact)]};
      const key = nameKey(value);
      let rows = db.prepare('SELECT * FROM projects WHERE title_key = ? ORDER BY id LIMIT ?').all(key, MAX_MATCHES + 1);
      if (!rows.length) {
        rows = db.prepare(`SELECT p.* FROM aliases a JOIN projects p ON p.id=a.project_id
          WHERE a.name_key = ? ORDER BY p.id LIMIT ?`).all(key, MAX_MATCHES + 1);
      }
      return {state: rows.length > 1 ? 'ambiguous' : rows.length ? 'resolved' : 'not_found',
        projects: rows.slice(0, MAX_MATCHES).map(project)};
    },

    propose(input) {
      ready();
      const projectId = identity(input.projectId, 'project ID');
      const relation = string(input.relation, 'relation', 64);
      if (!/^[a-z][a-z0-9_-]*$/u.test(relation)) throw invalid('relation');
      const item = input.evidence;
      const evidence = {
        sourceId: identity(item?.sourceId, 'source ID'),
        nativeId: identity(item?.nativeId, 'native ID'),
        revision: revision(item?.revision),
        locator: identityLocator(item?.locator)
      };
      return tx(() => {
        const target = byId.get(projectId);
        if (!target || !authorized(projectId, target.revision, evidence)) throw new Error('link endpoints unavailable');
        const id = createHash('sha256').update(JSON.stringify([
          owner, audience, projectId, relation, evidence.sourceId, evidence.nativeId,
          evidence.revision, evidence.locator
        ])).digest('hex');
        const existing = linkById.get(id);
        // A rejected or undone citation stays suppressed, even after a project update.
        if (!existing) {
          db.prepare(`INSERT INTO links VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending')`).run(
            id, projectId, target.revision, relation, evidence.sourceId,
            evidence.nativeId, evidence.revision, evidence.locator);
          audit.run(id, 'proposed', owner);
        }
        return {id};
      });
    },

    review(id, decision) {
      ready();
      identity(id, 'link ID');
      if (decision !== 'approve' && decision !== 'reject') throw invalid('review decision');
      return tx(() => {
        const row = linkById.get(id);
        if (row?.state !== 'pending') return false;
        const target = byId.get(row.project_id);
        if (target?.revision !== row.project_revision ||
            !authorized(row.project_id, row.project_revision, citation(row))) return false;
        return setState(id, decision === 'approve' ? 'approved' : 'rejected');
      });
    },

    linksFor(projectId) {
      ready();
      identity(projectId, 'project ID');
      const rows = db.prepare(`SELECT l.* FROM links l JOIN projects p ON p.id=l.project_id
        AND p.revision=l.project_revision WHERE l.project_id=? AND l.state='approved' ORDER BY l.id`).all(projectId);
      return rows.flatMap(row => {
        const evidence = citation(row);
        return authorized(projectId, row.project_revision, evidence)
          ? [{id: row.id, projectId, relation: row.relation, evidence}] : [];
      });
    },

    undo(id) {
      ready();
      identity(id, 'link ID');
      return tx(() => linkById.get(id)?.state === 'approved' && setState(id, 'undone'));
    },

    close() {
      if (closed) return;
      ready();
      db.close();
      closed = true;
    }
  };
}

function identityLocator(value) {
  const locator = string(value, 'locator', 2048);
  if (locator !== locator.trim()) throw invalid('locator');
  return locator;
}
