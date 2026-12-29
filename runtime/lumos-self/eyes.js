// Lumos looks at himself (the owner, 2026-12-29: "if there's something blocking him I want that unblocked"). He wished for it again and again, and
// nothing he could choose led there. He sees the pictures that his screen really shows, out of the same file: the whole movement or a part of it,
// picture by picture. He also watches along while something runs on his screen (live). The model needs some seconds
// for a look, so he sees it about a minute later than somebody in the room. He is not told what it is meant to be: what he writes is
// what he sees. What he feels he knows from the inside (the owner, 2026-12-29: "Emotion and mood ... should be a natural part of his observation"). The seeing is local, always.
import fs from 'node:fs';
import path from 'node:path';
import {readPack} from '../lumos-monitor/face.js';
import {partsOf} from '../voice/sky.js';
import {LEGEND, BODY} from './light.js';

export const PARTS = {all: 'the whole of it', beginning: 'the beginning', middle: 'the middle', end: 'the end'}, AT_ONCE = 12;
export const SEEN = `CREATE TABLE IF NOT EXISTS self_seen(id INTEGER PRIMARY KEY, at INTEGER NOT NULL, ended INTEGER, name TEXT NOT NULL, part TEXT NOT NULL, version TEXT NOT NULL, because TEXT NOT NULL DEFAULT '', span TEXT NOT NULL DEFAULT '', live INTEGER, state TEXT NOT NULL, saw TEXT NOT NULL DEFAULT '[]');`;
const SCHEMA = {type: 'object', additionalProperties: false, required: ['saw'], properties: {saw: {type: 'array', items: {type: 'string'}}}};
const line = v => String(v ?? '').replace(/\s+/g, ' ').trim(), say = n => n.replaceAll('_', ' ');

// Pictures of one part, evenly spread; second: when it is seen.
export function pick(move, part = 'all') {
  const n = move.pictures.length, third = Math.ceil(n / 3), [from, to] = {all: [0, n], beginning: [0, third], middle: [third, Math.min(n, 2 * third)], end: [Math.min(n - 1, 2 * third), n]}[part] ?? [0, n];
  const count = Math.min(AT_ONCE, to - from), at = [...new Set(Array.from({length: count}, (_, i) => Math.round(from + (count > 1 ? i * (to - 1 - from) / (count - 1) : 0))))];
  return at.map(i => ({second: i / move.fps, jpg: Buffer.from(move.buffer, move.pictures[i].at, move.pictures[i].size)}));
}

// movesDir: what is on the memory card, one file for each scene of the sky. scene(): the sky of his screen now. think: local, sees pictures.
export function createEyes({db, movesDir, think, limits, light = () => '', inside = () => '', scene = () => null, now = () => Date.now()}) {
  db.exec(SEEN); const all = (s, ...a) => db.prepare(s).all(...a), files = () => { try { return fs.readdirSync(movesDir).filter(f => f.endsWith('.pack')).map(f => f.slice(0, -5)); } catch { return []; } };
  const row = r => ({...r, saw: (() => { try { return JSON.parse(r.saw); } catch { return []; } })()}), names = () => [...new Set(files().map(f => partsOf(f)?.base ?? f))].sort();
  function fileOf(name) { const mine = files().filter(f => (partsOf(f)?.base ?? f) === name), now_ = `${name}_${scene()}`; return mine.includes(now_) ? now_ : mine.includes(name + '_da') ? name + '_da' : mine.sort()[0] ?? null; }
  const version = f => { const s = fs.statSync(path.join(movesDir, f + '.pack')); return `${s.size}-${Math.round(s.mtimeMs)}`; };
  // The sky is no other version of a movement: only a new file of the same one is.
  const known = (name, part) => { const f = fileOf(name); return !!f && all("SELECT version FROM self_seen WHERE name=? AND part=? AND state='done'", name, part).some(r => r.version === version(`${name}_${r.version.split(' ')[1]}`.replace(/_-$/, '')) + ' ' + r.version.split(' ')[1]); };
  return {
    names, known, recent: (limit = 20) => all('SELECT * FROM self_seen ORDER BY id DESC LIMIT ?', limit).map(row),
    async look({name, part = 'all', because = '', live = null}, signal) {
      if (!limits.check({kind: 'look_at_self', name}).ok || !names().includes(name)) return {state: 'nothing'}; if (!PARTS[part]) part = 'all';
      const file = fileOf(name), buffer = fs.readFileSync(path.join(movesDir, file + '.pack')), pack = readPack(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength)), move = pack[file] ?? Object.values(pack)[0], pictures = pick(move, part);
      const span = `${pictures[0].second.toFixed(1)} to ${pictures.at(-1).second.toFixed(1)} seconds`, id = Number(db.prepare("INSERT INTO self_seen(at,live,name,part,version,because,span,state) VALUES(?,?,?,?,?,?,?,'looking')").run(now(), live, name, part, `${version(file)} ${partsOf(file)?.scene ?? '-'}`, line(because).slice(0, 200), span).lastInsertRowid);
      const end = (state, saw = []) => { db.prepare('UPDATE self_seen SET state=?, saw=?, ended=? WHERE id=?').run(state, JSON.stringify(saw), now(), id); return {state, id, name, part, saw}; };
      try {
        const t = String(await think([{role: 'system', content: 'You are Lumos, a small round robot with one big blue eye. You live on a round screen. You look at your own screen now: these pictures show YOU, in the order in which they are seen. ' + BODY}, {role: 'user', content: 'Look at the pictures that follow and answer the question under them.'}], SCHEMA, signal, [{role: 'user', content: [{type: 'text', text: `${live ? 'You are watching along, this is running on your screen: ' : ''}Your movement "${say(name)}", ${PARTS[part]}, ${span}${because ? `. Why you look: ${line(because).slice(0, 200)}` : ''}. ${inside(name, [pictures[0].second, pictures.at(-1).second])}${inside(name) ? ' You know that from the inside, and your light follows it: ' + LEGEND + '.' : ''} ${pictures.length} pictures:`}, ...pictures.flatMap(p => [{type: 'text', text: `at ${p.second.toFixed(1)} s`}, {type: 'image_url', image_url: {url: 'data:image/jpeg;base64,' + p.jpg.toString('base64')}}]),
          {type: 'text', text: 'What do you see? Write down what happens, in order: what you do, what your eye does, how your light and what you feel go together, which things there are and what they do to you, what moves where, what is there at the end. Then what surprises you, if something does. Only what is really in the pictures; when you can not tell, say so. Plain short sentences, first person, as many as it needs. Answer only with JSON: {"saw": ["...", "..."]}'}]}])), a = t.indexOf('{'), b = t.lastIndexOf('}');
        const saw = (JSON.parse(t.slice(a, b + 1)).saw ?? []).map(line).filter(x => x.length >= 8).map(x => x.slice(0, 400)); return end(saw.length ? 'done' : 'empty', saw);
      } catch (e) { end(signal?.aborted ? 'stopped' : 'failed'); throw e; }
    },
    facts: since => all("SELECT * FROM self_seen WHERE ended>? AND state='done' ORDER BY id", since).map(row).map(r => ({at: r.ended, key: 'see:' + r.id, weight: 1.2, text: `${r.live ? `You watched your own screen while this was running at ${new Date(r.live).toLocaleTimeString('en-US', {hour: 'numeric', minute: '2-digit'})}` : 'You looked at pictures of your own screen'}: "${say(r.name)}", ${PARTS[r.part]} (${r.span})${r.because ? `, because ${r.because}` : ''}. What you saw: ${r.saw.join(' ')}${light(r.name) ? ' ' + light(r.name) : ''}`})),
  };
}
