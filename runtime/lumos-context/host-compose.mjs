// Private trusted composition of createLumos({oneChatContextHost}). Host code only:
// the identity, storage paths and authority database come from host-owned route and
// configuration, never from owner text, tool arguments or inbound JSON. Off unless the
// host passes enabled === true. Any unreadable, missing, revoked or mismatched state
// yields null (fail safe); this module never grants application or tool authority.
import {lstatSync,readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';

const str = v => typeof v === 'string' && v.length > 0 && v.length <= 512;
const HEX = /^[a-f0-9]{64}$/;
const isFile = p => { try { return str(p) && lstatSync(p).isFile(); } catch { return false; } };

function readOnly(file, fn) {
  if (!isFile(file)) return null;
  const db = new DatabaseSync(file, {readOnly: true, allowExtension: false});
  try { db.exec('PRAGMA trusted_schema=OFF'); return fn(db); } finally { db.close(); }
}

export function composeOneChatContextHost({enabled = false, direct = false, authorityFile, storage, account, owner, chat, thread, serializeAdmission} = {}) {
  if (enabled !== true) return null;
  if (!str(account) || !str(owner) || !str(chat) || !(direct === true || /^iMessage;-;/.test(chat)) || typeof thread !== 'function' ||
      !storage || !str(storage.publicationFile) || typeof storage.policyFile !== 'function' ||
      typeof storage.indexFile !== 'function' || !str(authorityFile)) {
    throw new TypeError('Trusted context host requires a verified direct identity and host-owned storage');
  }
  const scope = Object.freeze({owner, audience: 'direct', chat});
  const scopeKey = JSON.stringify([owner, 'direct', chat]);
  const exact = i => !!i && i.account === account && i.owner === owner && i.chat === chat;
  const exactScope = s => !!s && s.owner === owner && s.audience === 'direct' && s.chat === chat;

  // Synchronous authoritative read of the host policy row. Any failure => null.
  function policy() {
    try {
      return readOnly(authorityFile, db => {
        const r = db.prepare('SELECT active,epoch,fingerprint FROM lumos_context_authority WHERE account=? AND owner=? AND audience=? AND chat=?')
          .get(account, owner, 'direct', chat);
        const epoch = Number(r?.epoch);
        if (!r || r.active !== 1 || !Number.isSafeInteger(epoch) || epoch < 0 || !HEX.test(String(r.fingerprint))) return null;
        return Object.freeze({active: true, scope, epoch, fingerprint: r.fingerprint});
      });
    } catch { return null; }
  }
  // The published search generation the lookup actually reads (revision+pointer),
  // bound to the policy fingerprint. Changes on republish or policy-file change.
  function generation(p) {
    try {
      return readOnly(storage.publicationFile, db => {
        const row = db.prepare('SELECT revision,pointer FROM main.lumos_search_publication WHERE scope_key=?').get(scopeKey);
        if (!row) return null;
        const pointer = JSON.parse(row.pointer);
        const policy = storage.policyFile(scope), index = storage.indexFile(scope,pointer.generation);
        const image = (file,prefix='') => isFile(file) && lstatSync(file).size<=128*1024*1024 &&
          !['-wal','-shm','-journal'].some(x=>isFile(file+x))
          ? createHash('sha256').update(prefix).update(readFileSync(file)).digest('hex') : null;
        if (pointer.scopeKey!==scopeKey || pointer.revision!==row.revision ||
            pointer.reconciledEpoch!==p.epoch || pointer.policyFingerprint!==p.fingerprint ||
            !HEX.test(pointer.indexFingerprint) || image(policy)!==p.fingerprint ||
            image(index,'lumos-context-index\0'+pointer.generation+'\0')!==pointer.indexFingerprint) return null;
        return createHash('sha256').update(JSON.stringify([String(row.revision), String(row.pointer), p.fingerprint,
          storage.graphFile ? image(storage.graphFile(scope)) : null])).digest('hex');
      });
    } catch { return null; }
  }

  return Object.freeze({
    storage: Object.freeze({
      publicationFile: storage.publicationFile,
      policyFile: s => exactScope(s) ? storage.policyFile(scope) : null,
      graphFile: s => exactScope(s) && typeof storage.graphFile === 'function' ? storage.graphFile(scope) : null,
      indexFile: (s, g) => exactScope(s) ? storage.indexFile(scope, g) : null,
    }),
    resolveBinding(identity) {
      try {
        if (!exact(identity)) return null;
        const t = thread();
        return str(t) ? Object.freeze({account, owner, chat, audience: 'direct', thread: t}) : null;
      } catch { return null; }
    },
    readPolicyState(identity, s) { return exact(identity) && exactScope(s) ? policy() : null; },
    // Trusted synchronous admission lane. Its owner must serialize all policy,
    // binding, publication and index writers against check-and-submit. The
    // callback must run inline while reserved; it returns only the submitted
    // promise wrapper, never a detached or retriable send. No lane => no admission.
    admit(identity, operation, submit) {
      if (!exact(identity) || typeof serializeAdmission!=='function') return null;
      let entered=false, open=true, result=null;
      try {
        serializeAdmission(Object.freeze({...operation}), ()=>{
          if(!open||entered) return null;
          entered=true;
          result=submit();
          return result;
        });
        return result;
      } finally { open=false; }
    },
    // Canonical dependency stamp for delivery fencing: {policyEpoch, generation} or null.
    currentAuthority(identity) {
      if (!exact(identity)) return null;
      const p = policy();
      if (!p) return null;
      const g = generation(p);
      return g ? Object.freeze({policyEpoch: p.epoch, generation: g}) : null;
    },
  });
}
