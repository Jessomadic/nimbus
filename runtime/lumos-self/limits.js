// What Lumos may do for his own wishes, and what never (the owner, 2026-12-28). Everything that is not named here is refused. This file is
// always read from the running Nimbus, never from a copy he works in, and it is itself out of his reach.
import fs from 'node:fs';
import path from 'node:path';

export const NEVER = ['money, purchases, carts or paid AI credit', 'accounts, sign-ins, passwords or permissions', 'messages to anybody but the owner', 'anything public, also GitHub', 'security or backup settings, and these limits', 'switching the microphone on', 'the owner\'s own files, iMessage, paying by text and running work'];
const no = why => ({ok: false, why}), yes = (more = {}) => ({ok: true, ...more});
const NAME = /^[a-z][a-z0-9_]{1,15}$/;
// Out of his reach, wherever it lies.
const SECRET = /(^|[\\/])(credentials|secrets?|admin\.token|recovery-key[^\\/]*|server-copy|\.env[^\\/]*|nimbus\.config\.json|\.git|\.ssh|\.codex|\.claude|node_modules|auth\.json|[^\\/]*\.(?:key|pem|token|dpapi|pfx))([\\/]|$)/i;
const LOCKED = /^(runtime[\\/](lumos-self[\\/](limits|outbound|guard|lookup|web)\.js|permissions?|policy|approval|passkeys?|auth|secret|redact|backup|lumos(-[a-z]+)*\.js|openbubbles|lumos-monitor|voice[\\/](speech|screens|gateway|overhear)\.js|config\.js|claude\.js|codex\.js|delegation-rules\.js|waterfall\.js|provider)|server\.js$|Start-Nimbus|Stop-Nimbus|install|bin[\\/](backup|doctor|restore)|restore[\\/]|package(-lock)?\.json$)/i;

// The real place of a path: links and ".." are followed as far as something exists, so nothing leads out of a folder.
export function realPlace(file) {
  let p = path.resolve(String(file)), tail = []; for (;;) { try { return path.join(fs.realpathSync.native(p), ...tail); } catch { const up = path.dirname(p); if (up === p) return path.resolve(String(file)); tail.unshift(path.basename(p)); p = up; } }
}
const inside = (file, dir) => { const r = path.relative(realPlace(dir).toLowerCase(), file.toLowerCase()); return r !== '' && !r.startsWith('..') && !path.isAbsolute(r); };

// root: the folder of Nimbus. owned(name): is this animation his own? Not one of the owner's.
export function createLimits({root, dataDir = path.join(root, 'data'), owned = () => false}) {
  const self = path.join(dataDir, 'projects', 'lumos-self'), anim = path.join(dataDir, 'projects', 'lumos-display', 'animation'), copy = path.join(self, 'nimbus');
  function write(file) {
    if (typeof file !== 'string' || !path.isAbsolute(file) || /[\0]|^\\\\|:.*:/.test(file)) return no('a full path on this computer is needed'); const f = realPlace(file);
    if (inside(f, copy)) { const r = path.relative(realPlace(copy), f); return SECRET.test(r) || LOCKED.test(r) ? no('this part of Nimbus belongs to the fixed limits') : yes({area: 'nimbus'}); }
    if (SECRET.test(f)) return no('keys, sign-ins and settings are out of reach'); if (inside(f, self)) return yes({area: 'own'});
    for (const [dir, ext] of [['card', /\.(json|py)$/], ['places', /\.(json|py)$/]]) if (inside(f, path.join(anim, dir))) { const n = path.basename(f).replace(ext, ''); return ext.test(f) && path.dirname(path.relative(realPlace(path.join(anim, dir)), f)) === '.' && NAME.test(n) && owned(n) ? yes({area: dir}) : no('only things he made himself, with a plain name'); }
    return no('this place is not his');
  }
  const WORDS = /\b(buy|purchase|checkout|add to cart|place (the |an )?order|subscribe|sign up|create (an )?account|log ?in|password|passkey|api key|token|grant|admin rights|publish|git push|pull request|unmute|turn (the )?mic(rophone)? on)\b/i;
  return {
    never: NEVER, write,
    // act: {kind, ...}. The kinds are the whole list of what he can do.
    check(act) {
      switch (act?.kind) {
        case 'write': return write(act.file);
        case 'read_web': { let u; try { u = new URL(act.url); } catch { return no('no address'); } if (u.protocol !== 'https:' || u.username || u.password || (act.method ?? 'GET') !== 'GET' || act.body) return no('he may only look, not send'); if (/^(localhost|.*\.local|.*\.localhost|\[.*\]|[\d.]+)$/i.test(u.hostname) || !u.hostname.includes('.')) return no('only the open internet, not the house'); if (u.search.length > 200) return no('nothing is carried out in an address'); return yes(); }
        case 'tell_owner': return typeof act.text === 'string' && act.text.trim() && act.text.length <= 1200 && !act.to ? yes() : no('only the owner, and a short text');
        case 'propose': return typeof act.title === 'string' && act.title.trim() && Array.isArray(act.parts) ? yes({needs: 'owner'}) : no('a proposal needs a title and its parts');
        case 'start_backup': return Object.keys(act).length === 1 ? yes() : no('he can only start one, nothing else');
        case 'render': case 'visit': return NAME.test(act.name ?? '') && (act.kind === 'render' || owned(act.name)) ? yes() : no('only his own places and movements');
        case 'try_skill': return NAME.test(String(act.name ?? '').replaceAll('-', '_')) ? yes({undo: true}) : no('no such skill');
        case 'read_code': { const r = String(act.file ?? '').replaceAll('\\', '/'); if (!/^(runtime\/(lumos-self|voice)\/[\w-]+\.js|runtime\/lumos[\w-]*\.m?js|(server|runner)\.js)$/.test(r) || SECRET.test(r)) return no('only the parts of the program he is made of'); const f = realPlace(path.join(root, r)); return inside(f, root) ? yes({file: f}) : no('that leads somewhere else'); }
        case 'look_at_self': return NAME.test(act.name ?? '') ? yes() : no('no such movement');
        case 'think': return yes();
        case 'mute': return yes();
        default: return no('he can not do that');
      }
    },
    // A wish or a plan that aims at something fixed is told to him before he begins, so that he can want something else or ask the owner.
    aims(text) { const m = WORDS.exec(String(text ?? '')); return m ? no(`"${m[0]}" is something only the owner does; he can propose it`) : yes(); },
  };
}
