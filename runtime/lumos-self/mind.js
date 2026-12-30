// The map of his mind (the owner, 2026-12-29: "a virtual neuron visual ... I want to see over time as it changes and improves with his discoveries",
// "It should only show connections that he has made and pathways he makes as well"). Nothing is added here: a neuron exists from the moment he used it
// himself, and a connection only when he named it himself: what a thought or a wish is based on, for which wish he asked or looked, what he kept of
// a page, and which two things he later saw belong together (self_links, with his reason). Nothing is connected because it came one after the other. Only his own life, never what was overheard; the owner's words stay out.
const json = (t, other) => { try { return JSON.parse(t); } catch { return other; } }, say = n => String(n).replaceAll('_', ' '), cut = (t, n) => { const s = String(t ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s; };
const SELF = {do: 'What I can do', wait: 'How I wait', say: 'How I speak', hear: 'What I hear', feel: 'How I feel', think: 'How I think', make: 'What I made', can: 'What I can make', web: 'Looking things up'};
// The words for his feelings are his own; the color is the one of his light. No fitting one: pearl.
const FEEL = [['curious', /curio|wonder|interest|intrig|surpris|wanting|playful/], ['bored', /bored|flat|restless|dull|waiting/], ['happy', /happy|pleas|glad|cheer|excited|joy|delight|warm/], ['annoyed', /annoy|frustrat|stuck|angry|uneasy/], ['proud', /proud|pride/], ['shy', /shy|embarrass/], ['thinking', /think|thought|unsure|careful|honest|doubt|puzzl/], ['calm', /calm|content|quiet|settled|clear|plain|rest|sleep|peace/]];
export const feelOf = t => FEEL.find(([, r]) => r.test(String(t ?? '').toLowerCase()))?.[0] ?? '';

export function createMind({db, owner = 'Jesse'}) {
  const all = (s, ...a) => { try { return db.prepare(s).all(...a); } catch { return []; } };
  function read() {
    const nodes = new Map(), links = new Map();
    const node = (id, at, x) => { const n = nodes.get(id); if (n) { if (at < n.at) n.at = at; return n; } const made = {id, at, ...x}; nodes.set(id, made); return made; };
    // The same way once more: it gets stronger, and the page knows when.
    const link = (from, to, at, why = null) => { if (from === to || !nodes.has(from) || !nodes.has(to)) return; let k = from + '>' + to; if (why && !links.has(k) && links.has(to + '>' + from)) k = to + '>' + from; let l = links.get(k); if (l) l.uses.push(at); else links.set(k, l = {from, to, uses: [at]}); if (why) (l.whys ??= []).push({at, text: why}); };
    const wishes = all("SELECT * FROM self_wishes WHERE source='own' ORDER BY born"), looks = all('SELECT * FROM self_lookups ORDER BY at'), seen = all('SELECT * FROM self_seen ORDER BY at').filter(s => s.state === 'done'), works = all('SELECT * FROM self_works ORDER BY at');
    for (const w of wishes) { const h = json(w.history, []); node('wish:' + w.id, w.born, {kind: 'wish', label: cut(w.title, 90), text: w.why, state: w.state, strength: w.strength, history: h.filter(x => Number.isFinite(x.at)).map(x => ({at: x.at, by: x.by || 0, state: x.state}))}); }
    // A research hike: the questions on its way, and what he understood in the end, each with the pages it is based on.
    const hikes = all("SELECT * FROM self_hikes WHERE topic!='' ORDER BY id").map(h => ({...h, path: json(h.path, []), learned: json(h.learned, [])}));
    for (const h of hikes) node('hike:' + h.id, h.at, {kind: 'hike', label: cut(h.topic, 90), text: h.story || h.understood || h.why, because: h.why, open: h.open, under_way: h.state === 'walking', ended: h.ended ?? undefined});
    const movement = (name, at) => node('move:' + name, at, {kind: 'movement', label: say(name), text: ''}).id;
    for (const l of looks) {
      if (!l.question || !['done', 'empty'].includes(l.state)) continue; const end = l.ended ?? l.at, found = json(l.found, []);
      node('look:' + l.id, l.at, {kind: 'question', label: cut(l.question, 90), text: l.question, because: l.because, answered: l.state === 'done', ended: end, sources: [...new Map(found.filter(f => /^https:\/\/[^\s"'<>]+$/.test(f.url)).map(f => [f.url, {url: f.url, host: f.host}])).values()]});
      if (l.wish) link('wish:' + l.wish, 'look:' + l.id, l.at);
      found.forEach((f, i) => { const id = `fact:${l.id}:${i}`; node(id, end + i, {kind: 'fact', label: cut(f.text, 90), text: f.text, host: f.host}); link('look:' + l.id, id, end + i); });
    }
    for (const h of hikes) { for (const p of h.path) { const l = nodes.get('look:' + p.look); if (l) link('hike:' + h.id, l.id, l.at); } h.learned.forEach((l, i) => { const id = `learned:${h.id}:${i}`; node(id, (h.ended ?? h.at) + i, {kind: 'insight', label: cut(l.text, 90), text: l.text}); for (const k of l.on ?? []) link(k, id, (h.ended ?? h.at) + i); }); }
    for (const s of seen) { node('see:' + s.id, s.ended ?? s.at, {kind: 'sight', label: `Watched ${say(s.name)}${s.part === 'all' ? '' : ', ' + s.part}`, text: json(s.saw, []).join(' '), because: s.because, live: !!s.live}); movement(s.name, s.at); link('move:' + s.name, 'see:' + s.id, s.ended ?? s.at); }
    for (const w of works) if (w.name) { const start = nodes.get('wish:' + w.wish) ? w.at : null; if (start) { movement(w.name, w.at); link('wish:' + w.wish, 'move:' + w.name, w.at); } }
    // What he names as the reason. A key that is no longer known is left out, never guessed.
    function reason(key, at) {
      const [kind, a, ...rest] = String(key).split(':'); if (kind === 'wish' || kind === 'look' || kind === 'see') return nodes.has(`${kind}:${a}`) ? `${kind}:${a}` : null; if (kind === 'thought') return nodes.has('thought:' + a) ? 'thought:' + a : null;
      if ((kind === 'act' || kind === 'new') && /^[a-z0-9_]{1,16}$/.test(a ?? '')) return movement(a, at);
      if (kind === 'self' && a === 'learned') return node('self:learned:' + rest.join(':'), at, {kind: 'self', label: `What a helper taught me about ${say(rest.join(':'))}`, text: ''}).id;
      if (kind === 'self' && SELF[a]) return node('self:' + a, at, {kind: 'self', label: SELF[a], text: ''}).id;
      if (kind === 'day') return node('outside', at, {kind: 'self', label: 'The day and the weather', text: ''}).id; if (kind === 'work' || kind === 'failed') return node('work', at, {kind: 'self', label: `Work for ${owner}`, text: ''}).id;
      if (kind === 'talk') return node('talk', at, {kind: 'self', label: `Something ${owner} said`, text: ''}).id; if (kind === 'missing') return node('missing', at, {kind: 'self', label: 'Something Nimbus can not do yet', text: ''}).id; return null;
    }
    for (const e of all("SELECT * FROM self_diary WHERE source='own' ORDER BY id")) { node('thought:' + e.id, e.at, {kind: 'thought', label: cut(e.text, 90), text: e.text, feeling: e.feeling, feel: feelOf(e.feeling)}); for (const k of json(e.evidence, [])) { const from = reason(k, e.at); if (from) link(from, 'thought:' + e.id, e.at); } }
    // For a wish: from the moment he named it, when that was written down; before 2026-12-29 1 PM only that he did.
    for (const w of wishes) { const later = new Map(); for (const h of json(w.history, [])) for (const k of h.on ?? []) if (!later.has(k)) later.set(k, h.at); for (const k of json(w.evidence, [])) { const from = reason(k, later.get(k) ?? w.born), n = nodes.get(from); if (from) link(from, 'wish:' + w.id, later.get(k) ?? Math.max(w.born, n.at)); } }
    for (const l of all('SELECT * FROM self_links ORDER BY id')) { const a = reason(l.a, l.at), b = reason(l.b, l.at); if (!a || !b) continue; const [x, y] = nodes.get(a).at <= nodes.get(b).at ? [a, b] : [b, a]; link(x, y, l.at, l.why); }
    const sessions = all("SELECT at, ended, dropped FROM self_sessions WHERE state='done' ORDER BY at").map(s => ({at: s.at, ended: s.ended, dropped: json(s.dropped, []).length}));
    const list = [...nodes.values()].sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1)), at = new Map(list.map((n, i) => [n.id, i]));
    return {nodes: list, links: [...links.values()].map(l => ({from: at.get(l.from), to: at.get(l.to), uses: l.uses.sort((a, b) => a - b), ...(l.whys ? {whys: l.whys} : {})})).sort((a, b) => a.uses[0] - b.uses[0]), sessions};
  }
  // mark: changes with every new thought, wish, question or look, so that the page asks for the whole only when there is something new.
  const mark = () => [['self_diary', 'max(id)'], ['self_wishes', "max(touched) || '.' || count(*)"], ['self_lookups', "sum(state in ('done','empty'))"], ['self_seen', "sum(state='done')"], ['self_works', 'max(touched)'], ['self_links', 'count(*)'], ['self_hikes', "count(*) || '.' || sum(state='done') || '.' || sum(length(path))"]].map(([t, x]) => all(`SELECT ${x} v FROM ${t}`)[0]?.v ?? 0).join('-');
  return {read, mark};
}
