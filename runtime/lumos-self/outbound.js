// What leaves the house when Lumos looks something up by himself (the owner, 2026-12-29: "Yes, let him look things up on his own"). Only a short,
// general question of his own. Never anything about the owner or somebody else: no names, places, messages, health or money. In doubt it stays here.
import {PRIVATE} from './inner.js';

const HERE = /\b(my|our|mine|ours|near (me|us|here)|in this (house|home|room|street|town|city|area)|at home|home address|neighbou?rs?|where (do |does |did )?(i|we|he|she|they) lived?s?|phone number|e-?mail|birthday|licen[cs]e plate|passport)\b/i;
const words = s => String(s ?? '').toLowerCase().replace(/[’]/g, "'").match(/[\p{L}\p{N}']+/gu) ?? [];
const COMMON = new Set('a an and are as at be but by can did do does for from had has have he her his how i if in is it its me my not of on or she so that the their them they this to up was we were what when where which who why will with you your'.split(' '));

// Returns null when it may go out, or the reason why not. heard: what the owner wrote or said lately; secret: more words that never leave the house.
export function keepsInside(query, {owner = 'Jesse', heard = [], secret = []} = {}) {
  if (typeof query !== 'string' || /[\r\n]/.test(query)) return 'a search is one line'; const q = query.trim(), w = words(q); if (q.length < 4 || q.length > 120 || w.length > 14) return 'a search is short: a few words';
  if (/https?:|www\.|@|[\\/<>{}[\]=|`$]|\b\w+:\S/i.test(q)) return 'only plain words, no addresses and no code'; if (/\d[\d\s.-]{4,}\d/.test(q)) return 'no long numbers';
  if (PRIVATE.test(q)) return 'that is private: health, money or sign-ins'; if (HERE.test(q)) return 'nothing about home or the people there';
  for (const s of [owner, ...secret]) for (const part of words(s)) if (part.length > 2 && !COMMON.has(part) && w.includes(part)) return 'nothing about the owner';
  for (const text of heard) {
    const t = words(text); // three words in a row, one of them a real one: that is his message and not a question of Lumos
    for (let i = 0; i + 3 <= w.length; i++) { const run = w.slice(i, i + 3); if (run.filter(x => !COMMON.has(x)).length < 2) continue; for (let k = 0; k + 3 <= t.length; k++) if (run.every((x, n) => x === t[k + n])) return 'these are words of the owner'; }
    // A name out of his messages: a word with a capital letter in the middle of a sentence.
    for (const m of String(text ?? '').matchAll(/(?<=[\p{Ll},'"] )\p{Lu}[\p{L}'-]{2,}/gu)) if (w.includes(m[0].toLowerCase())) return 'a name from a message of the owner';
  }
  return null;
}

// Second look, by the local model. Anything but a clear "nothing private" keeps it here.
export async function asksNothingPrivate(query, think, signal) {
  const schema = {type: 'object', additionalProperties: false, required: ['private', 'why'], properties: {private: {type: 'boolean'}, why: {type: 'string'}}};
  try {
    const t = String(await think([{role: 'system', content: 'You guard the privacy of a home. You see a web search before it is sent to the internet. "private": true when it says or gives away anything about a certain private person, a household, where somebody lives or is, health, money, work, a device in this home or a conversation; also when you are not sure. A general question about nature, animals, space, places everybody knows, things, history, art, games or famous people is not private.'}, {role: 'user', content: `SEARCH: ${JSON.stringify(query)}\n\nAnswer only with JSON: {"private": true or false, "why": "a few words"}`}], schema, signal)), a = t.indexOf('{'), b = t.lastIndexOf('}'), r = JSON.parse(t.slice(a, b + 1));
    return r.private === false ? null : 'it could give away something private';
  } catch (e) { if (signal?.aborted) throw e; return 'nobody could check it'; }
}
