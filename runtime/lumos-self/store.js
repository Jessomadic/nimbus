// Lumos's own life: his diary, his wishes and what he did for them. Tables of their own, so that what he lived through never mixes with
// facts about the owner. source: 'own' is his own life, 'heard' is what was said around him and never leaves the house (step "listening").
export const SCHEMA = `CREATE TABLE IF NOT EXISTS self_diary(id INTEGER PRIMARY KEY, at INTEGER NOT NULL, text TEXT NOT NULL, feeling TEXT NOT NULL DEFAULT '', evidence TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'own', session TEXT);
CREATE TABLE IF NOT EXISTS self_wishes(id INTEGER PRIMARY KEY, title TEXT NOT NULL, why TEXT NOT NULL, state TEXT NOT NULL, strength REAL NOT NULL, born INTEGER NOT NULL, touched INTEGER NOT NULL, evidence TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'own', history TEXT NOT NULL DEFAULT '[]');
CREATE TABLE IF NOT EXISTS self_sessions(id TEXT PRIMARY KEY, at INTEGER NOT NULL, ended INTEGER, state TEXT NOT NULL, reason TEXT NOT NULL, guide TEXT, dropped TEXT NOT NULL DEFAULT '[]', error TEXT);
CREATE TABLE IF NOT EXISTS self_links(id INTEGER PRIMARY KEY, at INTEGER NOT NULL, a TEXT NOT NULL, b TEXT NOT NULL, why TEXT NOT NULL, session TEXT);`;
// alive: he wants it; doing: he works on it; resting: stuck, taken up again later; the last two are over.
export const STATES = ['alive', 'doing', 'resting', 'fulfilled', 'let_go'];
const HOUR = 3600e3, clamp = v => Math.max(0, Math.min(1, v)), parse = (t, other) => { try { return JSON.parse(t); } catch { return other; } };
// Words that say nothing about the subject: "learn everything about the whale" and "learn everything about the comet" are two wishes.
const FILL = new Set('about again also another away because been before being could does doing done ever every everything find from have here into just know learn like look looking make making more much only other over really should some something such than that their them then there these they thing things think this those through understand very want watch were what when where whether which while will with without would your'.split(' '));
const words = t => { const all = String(t).toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(' ').filter(w => w.length > 3), own = all.filter(w => !FILL.has(w)); return new Set(own.length ? own : all); };
export const alike = (a, b) => { const x = words(a), y = words(b); if (!x.size || !y.size) return 0; let n = 0; for (const w of x) if (y.has(w)) n++; return n / Math.min(x.size, y.size); };

export function createSelfStore({db, now = () => Date.now()}) {
  db.exec(SCHEMA);
  const wish = r => r && {...r, evidence: parse(r.evidence, []), history: parse(r.history, [])}, entry = r => r && {...r, evidence: parse(r.evidence, [])};
  // A wish that nobody thinks of gets weaker: half of it is gone after ten days. Calculated when it is read, no timer.
  const faded = r => ({...r, strength: r.state === 'alive' ? Math.round(clamp(r.strength * 0.5 ** ((now() - r.touched) / (10 * 24 * HOUR))) * 1000) / 1000 : r.strength});
  const api = {
    addEntry({text, feeling = '', evidence, source = 'own', session = null}) {
      if (!Array.isArray(evidence) || !evidence.length) throw new Error('a diary entry needs something it is based on');
      return Number(db.prepare('INSERT INTO self_diary(at,text,feeling,evidence,source,session) VALUES(?,?,?,?,?,?)').run(now(), String(text).slice(0, 1200), String(feeling).slice(0, 60), JSON.stringify(evidence), source, session).lastInsertRowid);
    },
    diary: ({limit = 20, source = 'own'} = {}) => db.prepare('SELECT * FROM self_diary WHERE source=? ORDER BY id DESC LIMIT ?').all(source, limit).map(entry),
    // Two things belong together: he saw it himself, now or long after they came (the owner, 2026-12-29). a, b: keys like the ones of the evidence.
    connect({a, b, why, session = null}) { if (!a || !b || a === b || !String(why ?? '').trim()) throw new Error('a connection needs two things and a reason'); return Number(db.prepare('INSERT INTO self_links(at,a,b,why,session) VALUES(?,?,?,?,?)').run(now(), a, b, String(why).slice(0, 600), session).lastInsertRowid); },
    // His earlier thoughts that have to do with this, the closest ones first, as much as fits into one round of thinking.
    earlier(texts, {room = 12000, skip = []} = {}) {
      const all = api.diary({limit: 1e6}).filter(e => !skip.includes(e.id)), near = all.map(e => ({e, n: texts.reduce((a, t) => Math.max(a, alike(e.text, t)), 0)})).filter(x => x.n >= 0.25).sort((a, b) => b.n - a.n || b.e.id - a.e.id), out = []; let used = 0;
      for (const {e} of near) { if (used + e.text.length > room) break; used += e.text.length; out.push(e); } return out.sort((a, b) => a.id - b.id);
    },
    // The same wish once more makes the old one stronger instead of making a second one.
    wishFor({title, why, evidence, strength = 0.4, source = 'own'}) {
      if (!Array.isArray(evidence) || !evidence.length) throw new Error('a wish needs a reason that really exists');
      const same = api.wishes({over: true}).find(w => w.source === source && alike(w.title, title) >= 0.6);
      if (same && ['alive', 'doing', 'resting'].includes(same.state)) { api.change(same.id, {by: 0.15, note: String(why).slice(0, 300), evidence, thought: true}); return same.id; }
      return Number(db.prepare('INSERT INTO self_wishes(title,why,state,strength,born,touched,evidence,source) VALUES(?,?,?,?,?,?,?,?)').run(String(title).slice(0, 160), String(why).slice(0, 600), 'alive', clamp(strength), now(), now(), JSON.stringify(evidence), source).lastInsertRowid);
    },
    wishes: ({over = false, source = null} = {}) => db.prepare('SELECT * FROM self_wishes ORDER BY id').all().map(wish).map(faded).filter(w => (over || !['fulfilled', 'let_go'].includes(w.state)) && (!source || w.source === source)).sort((a, b) => b.strength - a.strength),
    // thought: only his own thinking about it, nothing that happened.
    change(id, {by = 0, state = null, note = '', evidence = [], thought = false} = {}) {
      const w = wish(db.prepare('SELECT * FROM self_wishes WHERE id=?').get(Number(id))); if (!w) throw new Error('there is no such wish');
      if (state && !STATES.includes(state)) throw new Error('state: ' + STATES.join(', ')); if (['fulfilled', 'let_go'].includes(w.state)) throw new Error('this wish is over');
      const history = [...w.history, {at: now(), by, state: state ?? w.state, note: String(note).slice(0, 300), ...(thought ? {thought: true} : {}), ...(evidence.length ? {on: evidence.slice(0, 20)} : {})}].slice(-40), known = [...new Set([...w.evidence, ...evidence])].slice(-20);
      db.prepare('UPDATE self_wishes SET strength=?, state=?, touched=?, history=?, evidence=? WHERE id=?').run(clamp(faded(w).strength + by), state ?? w.state, now(), JSON.stringify(history), JSON.stringify(known), w.id);
      return faded(wish(db.prepare('SELECT * FROM self_wishes WHERE id=?').get(w.id)));
    },
    begin(id, reason) { db.prepare("INSERT INTO self_sessions(id,at,state,reason) VALUES(?,?,'thinking',?)").run(id, now(), reason); },
    end(id, {state = 'done', guide = null, dropped = [], error = null} = {}) { db.prepare('UPDATE self_sessions SET ended=?, state=?, guide=?, dropped=?, error=? WHERE id=?').run(now(), state, guide && JSON.stringify(guide), JSON.stringify(dropped), error, id); },
    sessions: (limit = 10) => db.prepare('SELECT * FROM self_sessions ORDER BY at DESC LIMIT ?').all(limit).map(s => ({...s, guide: parse(s.guide, null), dropped: parse(s.dropped, [])})),
    lastThought: () => db.prepare("SELECT max(at) a FROM self_sessions WHERE state='done'").get()?.a ?? 0,
  };
  return api;
}
