// Fixture authority ledger. Store independently of all index generations.
import {
  openScopedDatabase, immediate, boundedString, revisionValue, LIMITS, searchAuthorizedIndex,
} from './context-index.mjs';

const POLICY_ID = 0x4c585031;
const VERSION = '1';
const id = (value, label) => boundedString(value, label, LIMITS.idChars, {allowEmpty: false});

function initPolicy(db) {
  db.exec(`
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
    CREATE TABLE source_policy (
      source_id TEXT PRIMARY KEY,
      revoked INTEGER NOT NULL CHECK (revoked IN (0,1))
    ) STRICT;
    CREATE TABLE deletions (
      source_id TEXT NOT NULL,
      native_id TEXT NOT NULL,
      revision INTEGER NOT NULL CHECK (revision BETWEEN 0 AND 9007199254740991),
      PRIMARY KEY(source_id,native_id)
    ) STRICT;
  `);
}

function validateContent(db) {
  for (const row of db.prepare('SELECT source_id FROM source_policy').iterate()) id(row.source_id, 'sourceId');
  for (const row of db.prepare('SELECT * FROM deletions').iterate()) {
    id(row.source_id, 'sourceId');
    id(row.native_id, 'nativeId');
    revisionValue(row.revision);
  }
}

export function openContextPolicy(filename, scope) {
  if (filename === ':memory:') throw new Error('context policy requires durable storage');
  const {db, owner, audience} = openScopedDatabase(filename, scope, POLICY_ID, VERSION, initPolicy, validateContent);
  let closed = false;
  try {
    const admit = db.prepare('INSERT INTO source_policy VALUES (?,0) ON CONFLICT DO NOTHING');
    const revoke = db.prepare(`
      INSERT INTO source_policy VALUES (?,1)
      ON CONFLICT(source_id) DO UPDATE SET revoked=1 WHERE revoked=0
    `);
    const tombstone = db.prepare(`
      INSERT INTO deletions VALUES (?,?,?)
      ON CONFLICT(source_id,native_id) DO UPDATE SET revision=excluded.revision
      WHERE excluded.revision > deletions.revision
    `);
    const permitted = db.prepare(`
      SELECT 1 AS ok FROM source_policy
      WHERE source_id=? AND revoked=0 AND NOT EXISTS (
        SELECT 1 FROM deletions WHERE source_id=source_policy.source_id AND native_id=? AND revision>=?
      )
    `);
    function serial(fn) {
      if (closed) throw new Error('context policy is closed');
      return immediate(db, fn);
    }
    return Object.freeze({
      admitSource(sourceId) {
        return serial(() => admit.run(id(sourceId, 'sourceId')).changes === 1);
      },
      recordDelete(sourceId, nativeId, revision) {
        return serial(() => tombstone.run(id(sourceId, 'sourceId'), id(nativeId, 'nativeId'), revisionValue(revision)).changes === 1);
      },
      revokeSource(sourceId) {
        return serial(() => revoke.run(id(sourceId, 'sourceId')).changes === 1);
      },
      search(index, query, options) {
        // Serialize with other policy searches/writers, including other handles.
        // A failed lock acquisition yields no results (no stale authorization).
        return serial(() => searchAuthorizedIndex(index, owner, audience, (sourceId, nativeId, revision) =>
          permitted.get(sourceId, nativeId, revision)?.ok === 1,
        query, options));
      },
      close() {
        if (closed) return;
        db.close();
        closed = true;
      },
    });
  } catch (error) { db.close(); throw error; }
}
