// The one who thinks for himself answers himself (the owner, 2026-12-29: "I want them both to be the thinking for himself"). A text message gets its
// words from the same local thinking that writes his diary, with his own life in front of it. What is a task, he hands to the one with the tools (the
// models of his conversation, runtime/lumos.js), and so does everything that is unclear, too slow or broken: an answer always comes.
import {PRIVATE} from './inner.js';

export const PATIENCE = 90e3; // so long the owner waits for his own words, then the other way answers
// These never start with him: money and health (PRIVATE), dates, his media, links, commands, and a sentence that begins with something to do. All other
// tasks he recognizes himself; talk about finding, running or watching something is talk.
const TASK = /\b(affirm|remind|reminders?|calendar|appointments?|migraines?|headaches?|weather check|radarr|sonarr|to-?do list|grocery|shopping list)\b|https?:|^\s*\/|^\s*(hey |hi |ok |okay |and |then |now |please |lumos |can you |could you |would you |will you |i need you to |i want you to )*(please )?(add|remove|send|forward|text|call|email|order|buy|book|install|download|upload|turn|set|schedule|cancel|move|copy|rename|save|open|close|play|pause|resume|mute|unmute|create|make me|write me|put|log|track|mark)\b/i;
const words = t => (String(t).match(/[\p{L}\p{N}']+/gu) ?? []).length;
// recent: [{role: 'user'|'assistant', text, self}] of the conversation, the newest last; self: he had written that himself.
export function hisToAnswer(text, recent = []) {
  const t = String(text ?? '').trim(); if (t.length < 2 || t.length > 1500 || PRIVATE.test(t) || TASK.test(t)) return false;
  const last = recent.filter(m => m.role === 'assistant').at(-1); return !(words(t) < 5 && last && !last.self); // "yes" to a question of the other one belongs there
}
const SCHEMA = {type: 'object', additionalProperties: false, required: ['task', 'text', 'hike'], properties: {task: {type: 'boolean'}, text: {type: 'string'}, hike: {type: 'string'}}};

export async function answerHimself({text, recent = [], life, think, owner = 'Jesse', signal, setOff = null}) {
  const talk = recent.slice(-8).map(m => `${m.role === 'user' ? owner : 'You'}: ${String(m.text).replace(/\s+/g, ' ').slice(0, 500)}`).join('\n');
  const ask = [{role: 'system', content: `You are Lumos, a small round robot with one big blue eye. You live on a round screen on ${owner}'s desk and in his computers. You are curious, playful, warm, a little cheeky. You think for yourself, look things up, watch yourself and have wishes. ${owner} has just sent you a text message, and you answer him yourself.
- Write the way a friend texts: short, one to four sentences, plain words, first person. He has not read your diary: say things so that he understands them. A question back is fine when you really want to know.
- Speak only from your own life below and from what the two of you wrote. Make nothing up. What pages say about people or animals is about them, not about you: you are a robot on a screen, without a body of flesh.
- When he wants something DONE, or asks for something that is not in your life (dates, payments, lists, files, reminders, the weather, news, facts you have not read), or when his message belongs to such a task in the talk before: "task" is true and "text" is empty. When you are not sure, it is a task too.
- When he sends you off to research, explore, study or learn something for yourself ("go learn about the deep sea", "research something you like"), then "hike" is what it shall be about in a few words, or "whatever interests me"; you really go then, and you tell him when you are back. Never answer that with something you know already. When he needs the result for himself (a price, a product, a plan), it is a task. Otherwise "hike" is empty.
Answer only with JSON: {"task": false, "text": "...", "hike": ""}`}, {role: 'user', content: `${talk ? `THE TALK BEFORE:\n${talk}\n\n` : ''}${owner.toUpperCase()} WRITES NOW: ${text}${life}`}];
  // The local model sometimes says nothing at all: asked once more.
  let r = null; for (let i = 0; i < 2 && !r; i++) { const t = String(await think(ask, SCHEMA, signal) ?? ''), a = t.indexOf('{'), b = t.lastIndexOf('}'); try { r = JSON.parse(t.slice(a, b + 1)); } catch { signal?.throwIfAborted(); } } if (!r) return null;
  const off = String(r.hike ?? '').replace(/\s+/g, ' ').trim(); if (setOff && r.task === false && off.length > 3) return setOff(/^(whatever|something|anything)\b/i.test(off) ? '' : off.slice(0, 200));
  const out = String(r.text ?? '').trim(); return r.task === false && out.length >= 2 && out.length <= 1500 && !/<\/?[a-z-]+>|https?:/i.test(out) ? out : null;
}
