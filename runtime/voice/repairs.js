// What Lumos wanted to show and could not, because it was missing in the sky of that moment: he leaves it out, and it is put right by itself (the
// owner, 2026-12-29: "it should be skipped AND auto marked for correction"). The screen tells the name (happy_cn). Three ways it can be:
//   it is finished here but not on the card yet -> it is the next one to be loaded;   it is broken on the card -> loaded again;
//   it was never made for this sky -> it is rendered when this PC is free, and then goes to the card.
import {NAME} from './moves.js';
import {partsOf} from './sky.js';

const HOUR = 3600e3, TRIES = 3;
export function createRepairs({db, make = null, may = () => true, now = Date.now, log = console}) {
  db.exec(`CREATE TABLE IF NOT EXISTS voice_repairs(name TEXT PRIMARY KEY, first INTEGER NOT NULL, last INTEGER NOT NULL, times INTEGER NOT NULL DEFAULT 1,
    broken INTEGER NOT NULL DEFAULT 0, state TEXT NOT NULL DEFAULT 'open', tries INTEGER NOT NULL DEFAULT 0, note TEXT NOT NULL DEFAULT '')`);
  const all = (sql, ...a) => db.prepare(sql).all(...a), run = (sql, ...a) => db.prepare(sql).run(...a);
  const set = (name, state, note = '') => run('UPDATE voice_repairs SET state=?, note=?, last=? WHERE name=?', state, String(note).slice(0, 400), now(), name);
  let making = null;
  return {
    // From the screen: [{name, broken}]. True when something new has to be done.
    // bases: the movements there are at all; the screen also asks for signs like "cancel" that are none.
    missed(list, bases = null) {
      let news = false;
      for (const x of Array.isArray(list) ? list.slice(0, 20) : []) {
        if (!x || typeof x.name !== 'string' || !NAME.test(x.name) || !partsOf(x.name).scene || (bases && !bases.has(partsOf(x.name).base))) continue;
        const old = db.prepare('SELECT * FROM voice_repairs WHERE name=?').get(x.name), broken = x.broken === true ? 1 : 0;
        if (!old) run('INSERT INTO voice_repairs(name, first, last, broken) VALUES(?,?,?,?)', x.name, now(), now(), broken);
        else run("UPDATE voice_repairs SET last=?, times=times+1, broken=?, state=CASE WHEN state IN ('done','failed') AND last<? THEN 'open' ELSE state END, tries=CASE WHEN state IN ('done','failed') AND last<? THEN 0 ELSE tries END WHERE name=?", now(), broken, now() - HOUR, now() - HOUR, x.name);
        news = true;
      }
      return news;
    },
    // These come first when the card is filled.
    urgent: () => new Set(all("SELECT name FROM voice_repairs WHERE state IN ('open','loading')").map(r => r.name)),
    broken: () => new Set(all("SELECT name FROM voice_repairs WHERE broken=1 AND state IN ('open','loading')").map(r => r.name)),
    // known: what is finished here; card: what is on the card, null when no screen is there. One thing at a time.
    async tick({known, card}) {
      for (const r of all("SELECT * FROM voice_repairs WHERE state IN ('open','loading','rendering') ORDER BY first")) {
        if (making === r.name) continue;
        if (known.has(r.name)) {
          if (card?.has(r.name) && !r.broken) set(r.name, 'done', 'it is on the card'); else if (r.state !== 'loading') set(r.name, 'loading', r.broken ? 'broken on the card, it is loaded again' : 'it is loaded next');
          continue;
        }
        if (making || !make || !may()) continue;
        if (r.tries >= TRIES) { set(r.name, 'failed', r.note || 'it could not be made'); continue; }
        making = r.name; run("UPDATE voice_repairs SET state='rendering', tries=tries+1, last=? WHERE name=?", now(), r.name);
        const {base, scene} = partsOf(r.name);
        try { const answer = await make(base, scene); if (answer === 'not here') set(r.name, 'done', 'it does not belong in this sky'); else set(r.name, 'open', 'it is rendered'); }
        catch (error) { log.warn?.('voice: a repair failed:', r.name, error?.message); set(r.name, 'open', error?.message ?? error); }
        finally { making = null; }
      }
    },
    // It has been loaded again: the next report says whether it is right now.
    loaded(name) { run('UPDATE voice_repairs SET broken=0 WHERE name=?', name); },
    list: (limit = 60) => all('SELECT * FROM voice_repairs ORDER BY last DESC LIMIT ?', limit),
  };
}
