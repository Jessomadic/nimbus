// What was said to him and what he answered, by voice and by text. Until 2026-12-29 his inner life knew nothing of what he had said aloud.
// The owner's private matters are nothing for a diary.
export const PRIVATE = /\b(affirm|pay(ment|ments|ing)?|paid|loan|bank|card number|credit|debt|money|dollars?|bill|salary|doctor|medic\w*|migraine|pain|health|sick|hospital|therap\w*|password|passcode|pin|account|address|social security|insurance|tax\w*)\b|\$\s?\d|\d{5,}/i;
const VOICE = /^A quick answer by voice\. .*? asked: "([\s\S]*?)" You said: "([\s\S]*)"$/;
export const flat = (t, n) => { const s = String(t ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n) + '...' : s; };
export const parse = (t, other) => { try { return JSON.parse(t); } catch { return other; } };

// Everything that was said to him and what he answered, by voice and by text, the oldest first. Private matters stay out: his lessons go with him everywhere.
export function exchanges({db, since = 0, botId = 45}) {
  const all = (sql, ...a) => { try { return db.prepare(sql).all(...a); } catch { return []; } }, s = Math.floor(since / 1000), out = [];
  for (const r of all("SELECT id, text, updated_at FROM lumos_notes WHERE updated_at>? AND text LIKE 'A quick answer by voice.%'", s)) { const m = VOICE.exec(String(r.text).trim()); if (m) out.push({key: 'voice:' + r.id, at: r.updated_at * 1000, way: 'aloud', asked: flat(m[1], 400), said: flat(m[2], 700)}); }
  for (const r of all('SELECT guid, received_at, payload, run_id FROM lumos_inbox WHERE received_at>?', s)) {
    const d = parse(r.payload, {})?.data; if (!d || d.isFromMe || !r.run_id) continue; const said = all("SELECT body FROM messages WHERE run_id=? AND author=? AND kind='text' ORDER BY id DESC LIMIT 1", r.run_id, String(botId))[0]?.body;
    if (d.text && said) out.push({key: 'text:' + r.guid, at: r.received_at * 1000, way: 'in writing', asked: flat(d.text, 400), said: flat(said, 700)});
  }
  return out.filter(x => !PRIVATE.test(x.asked) && !PRIVATE.test(x.said)).sort((a, b) => a.at - b.at);
}
