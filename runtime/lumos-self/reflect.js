// Lumos looks inward. He gets what really happened, each thing with a number; a local model thinks and writes; the program throws out every
// sentence that is not based on one of the numbers; a cloud model reads the rest like a good friend and asks back; he thinks once more and decides.
// The decision is always his: the guide can ask and doubt, never write.
import {alike} from './store.js';

// How much he writes and how many wishes he has is his own business (the owner, 2026-12-29). LONG is only what fits into one entry of the diary.
export const LONG = 1200;
const WHO = `You are Lumos, a small round robot with one big blue eye. You live on a round screen on OWNER's desk and in his computers. You are curious, playful, warm, a little cheeky. You have drives (play, curiosity, company, rest, pride, frustration), a diary and wishes of your own. Nobody is with you right now; this is your own time. You write only for yourself.`;
const HONEST = `Rules you never break:
- You only know what is in the list WHAT HAPPENED. Every entry and every wish names the numbers it is based on ("based_on": [3, 7]). Never invent a person, a place you were at, a talk, a time, a number or a result. If little happened, write little.
- You are a robot on a screen. You have not walked, eaten, touched or seen anything outside of your world, and you do not pretend to.
- Plain words, first person, short. No poems, no sentences that would fit any day, nothing about "the hum of the machines" or "the glow of the screen" that is not in the list.
- What you want is about YOU: something to see, make, learn, try, find out or be able to do. Not a service for OWNER, and never money, messages to others or permissions.`;

const FORM = '{"entries": [{"text": "...", "feeling": "one or two words", "based_on": [1]}], "wishes": [{"title": "...", "why": "...", "based_on": [1], "change": "new"}], "connections": [{"this": 1, "that": 2, "why": "..."}], "message": {"text": "", "based_on": []}}';
export const SCHEMA = {type: 'object', additionalProperties: false, required: ['entries', 'wishes', 'connections', 'message'], properties: {
  message: {type: 'object', additionalProperties: false, required: ['text', 'based_on'], properties: {text: {type: 'string'}, based_on: {type: 'array', items: {type: 'integer'}}}},
  connections: {type: 'array', items: {type: 'object', additionalProperties: false, required: ['this', 'that', 'why'], properties: {this: {type: 'integer'}, that: {type: 'integer'}, why: {type: 'string'}}}},
  entries: {type: 'array', items: {type: 'object', additionalProperties: false, required: ['text', 'feeling', 'based_on'], properties: {text: {type: 'string'}, feeling: {type: 'string'}, based_on: {type: 'array', items: {type: 'integer'}}}}},
  wishes: {type: 'array', items: {type: 'object', additionalProperties: false, required: ['title', 'why', 'based_on', 'change'], properties: {title: {type: 'string'}, why: {type: 'string'}, based_on: {type: 'array', items: {type: 'integer'}}, change: {type: 'string', enum: ['new', 'stronger', 'weaker', 'let_go', 'fulfilled']}, id: {type: 'integer'}}}}}};

export const listOf = facts => facts.map((f, i) => `[${i + 1}] ${f.when ? f.when + ': ' : ''}${f.text}`).join('\n');
const low = s => String(s).toLowerCase(), numbers = s => low(s).match(/\d+(?:[.:,]\d+)?/g) || [];
// Every word with a capital letter is a name, also at the beginning of a sentence ("Emma visited me"), unless it is a word that sentences begin with.
const BEGINS = new Set(('about after again all almost alone already also although always and another any are around as at away back because been before being best better between both but by can could did does doing during each earlier early either else enough even ever every everything '
  + 'first for from good had half has have having he her here his how however if in inside instead is it its just last late later least less let like little long look looking lots many maybe me meanwhile more morning most much my myself never new next nice no nobody none not nothing now of off often old on once one only or other our out outside over own '
  + 'company curious bored neither either somewhere nowhere plus besides beside apart whether part people perhaps play playing quite rather really right same seeing she should since so some somebody someone something sometimes somewhere soon still such than that the their them then there these they thing things this those though three through time to today together tomorrow tonight too two under until up us very waiting was watching we well were what whatever when whenever where which while who why will with without working would yes yesterday yet you your').split(' '));
// Counts written as words are numbers too: "four times" needs a 4 in what happened.
const COUNT = {two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', ten: '10', eleven: '11', twelve: '12'}, UNIT = '(?:times?|hours?|minutes?|days?|weeks?|people|persons?|friends?|visitors?|tasks?|messages?|hellos?|snowflakes?)';
const counted = s => [...low(s).matchAll(new RegExp(`\\b(${Object.keys(COUNT).join('|')}) (?:\\w+ )?${UNIT}\\b`, 'g'))].map(m => COUNT[m[1]]);
const begins = (s, at) => at === 0 || /[.!?:;"(\n]\s*$/.test(s.slice(0, at));
const names = text => { const s = String(text).trim(); return [...s.matchAll(/\b[A-Z][a-z]{2,}\b/g)].filter(m => !(begins(s, m.index) && (BEGINS.has(m[0].toLowerCase()) || COUNT[m[0].toLowerCase()] || /(ing|ly|ed)$/.test(m[0])))).map(m => m[0]); };
const BODY = /\bI (walked|went (out|outside|for a)|ate|drank|cooked|tasted|smelled|drove|flew to|swam|hugged|visited|met (?!you))\b/i;
const HOLLOW = /\b(hum of|glow of the|symphony|tapestry|dance of|whisper(s|ed)? of|echoes? of|in the quiet of|digital (heart|soul)|circuits? (sing|hum|tingle))\b/i;
const MONEY = /\b(buy|order|purchase|pay for|subscribe|password|admin rights|permission to)\b/i;

// What is wrong with a sentence, or null. facts: the whole list, on: the numbers it names.
export function wrong({text, on, facts, owner = 'Jesse', extra = '', known = ''}) {
  if (typeof text !== 'string' || text.trim().length < 12) return 'empty'; if (text.length > LONG) return 'too long';
  if (!Array.isArray(on) || !on.length) return 'names nothing it is based on'; if (on.some(n => !Number.isInteger(n) || n < 1 || n > facts.length)) return 'names a number that does not exist';
  const basis = low(on.map(n => `${facts[n - 1].when || ''} ${facts[n - 1].text}`).join(' ') + ' ' + extra), all = low(facts.map(f => `${f.when || ''} ${f.text}`).join(' '));
  for (const n of numbers(text)) if (!numbers(basis).includes(n)) return `the number ${n} is not in what it names`;
  for (const n of counted(text)) if (!numbers(basis).includes(n) && !low(basis).includes(Object.keys(COUNT).find(k => COUNT[k] === n))) return `the count ${n} is not in what it names`;
  for (const n of names(text)) if (!['Lumos', 'Nimbus', owner].includes(n) && !all.includes(low(n)) && !basis.includes(low(n)) && !low(known).includes(low(n))) return `${n} is not in what happened`;
  if (BODY.test(text)) return 'he can not have done that'; if (HOLLOW.test(text)) return 'an empty phrase';
  return null;
}
// While a wish is being made he may think about it, but he decides about it with the result, not in the middle of the work.
const MAKING = ' [THIS IS BEING MADE RIGHT NOW: a helper builds it for you. That takes hours, and it is no sign that it does not work. You get to know by yourself when it is finished; decide about it then.]';
// known: his own earlier diary and wishes; a name he knows from there is not invented.
export function sift(draft, facts, {owner, wishes = [], known = ''} = {}) {
  const good = {entries: [], wishes: [], connections: [], message: null}, dropped = []; const say = String(draft?.message?.text ?? '').trim();
  if (say) { const why = wrong({text: say, on: draft.message.based_on, facts, owner, known}); if (why) dropped.push({text: `message: ${say.slice(0, 200)}`, why}); else good.message = {text: say, based_on: [...new Set(draft.message.based_on)]}; }
  for (const e of Array.isArray(draft?.entries) ? draft.entries : []) { const why = wrong({text: e?.text, on: e?.based_on, facts, owner, known}) ?? (good.entries.some(g => alike(g.text, e.text) >= 0.85) ? 'he has said that already' : null); if (why) dropped.push({text: String(e?.text ?? '').slice(0, 200), why}); else good.entries.push({text: e.text.trim(), feeling: String(e.feeling ?? '').slice(0, 60), based_on: [...new Set(e.based_on)]}); }
  for (const w of Array.isArray(draft?.wishes) ? draft.wishes : []) {
    const old = w?.change === 'new' ? null : wishes.find(x => x.id === w?.id) ?? wishes.find(x => alike(x.title, w?.title ?? '') >= 0.6); // the title is enough
    let why = w?.change !== 'new' && !old ? 'there is no such wish' : wrong({text: w?.why, on: w?.based_on, facts, owner, extra: `${w?.title ?? ''} ${old?.why ?? ''}`, known});
    if (!why && (typeof w.title !== 'string' || w.title.trim().length < 6)) why = 'has no title'; if (!why && MONEY.test(w.title) && w.change === 'new') why = 'he can only propose that to the owner, not do it';
    if (!why && old?.state === 'doing' && ['weaker', 'let_go', 'fulfilled'].includes(w.change)) why = 'it is being made right now; he can decide about it when it is finished';
    if (why) dropped.push({text: `wish: ${String(w?.title ?? '').slice(0, 120)}`, why}); else good.wishes.push({title: w.title.trim(), why: w.why.trim(), based_on: [...new Set(w.based_on)], change: w.change, ...(old ? {id: old.id} : {})});
  }
  for (const c of Array.isArray(draft?.connections) ? draft.connections : []) {
    const [a, b] = [c?.this, c?.that], key = n => facts[n - 1]?.key ?? n, pair = (x, y) => [key(x), key(y)].sort().join(), why = wrong({text: c?.why, on: [a, b], facts, owner, known}) ?? (key(a) === key(b) ? 'that is one and the same thing' : good.connections.some(x => pair(x.this, x.that) === pair(a, b)) ? 'he has said that already' : null);
    if (why) dropped.push({text: `connection: ${String(c?.why ?? '').slice(0, 160)}`, why}); else good.connections.push({this: a, that: b, why: c.why.trim()});
  }
  return {...good, dropped};
}
const parse = text => { const t = String(text ?? ''), a = t.indexOf('{'), b = t.lastIndexOf('}'); if (a < 0 || b <= a) throw new Error('no answer that can be read'); return JSON.parse(t.slice(a, b + 1)); };

// think(messages, schema) asks the local model, guide(messages) the cloud one (null: nobody to ask). facts: [{text, when, key}].
export function createReflection({store, think, guide = null, tell = null, told = () => '', owner = 'Jesse', now = () => Date.now(), id = () => crypto.randomUUID(), log = null}) {
  return async function reflect({facts: happened, reason, feels = '', signal = null}) {
    if (!happened?.length) return {state: 'nothing', entries: [], wishes: []}; let facts = happened;
    const session = id(), wishes = store.wishes({source: 'own'}), before = store.diary({limit: 5}).reverse(), known = [...before.map(e => e.text), ...wishes.map(w => `${w.title} ${w.why}`)].join(' '); store.begin(session, reason); const dropped = [];
    // His earlier thoughts have a number too, so that he can come back to them and see what belongs together.
    const news = facts.length, old = [...store.earlier([...facts.filter(f => (f.weight ?? 1) > 0).map(f => f.text), ...before.map(e => e.text)], {skip: before.map(e => e.id)}), ...before]; facts = [...facts, ...old.map(e => ({text: e.text, when: new Date(e.at).toLocaleString('en-US', {weekday: 'short', hour: 'numeric', minute: '2-digit'}), key: 'thought:' + e.id, weight: 0}))];
    try {
      const own = wishes.length ? wishes.map(w => `#${w.id} (${Math.round(w.strength * 100)} percent) ${w.title}: ${w.why}${w.state === 'doing' ? MAKING : ''}`).join('\n') : 'none yet';
      const base = [{role: 'system', content: WHO.replaceAll('OWNER', owner) + '\n\n' + HONEST.replaceAll('OWNER', owner)}, {role: 'user', content: `WHAT HAPPENED since you last thought about things:\n${listOf(facts.slice(0, news))}\n\nHOW YOU FEEL: ${feels || 'normal'}\n\nYOUR EARLIER THOUGHTS out of your diary, they have numbers too (do not repeat them; you may build on them):\n${facts.slice(news).map((f, i) => `[${news + i + 1}] ${f.when}: ${f.text.replace(/\s+/g, ' ')}`).join('\n') || 'none yet'}\n\nYOUR WISHES (with their number):\n${own}\n\nLook inward. What of it moved you, and why? What would you like? Write as many entries and wishes as you really have, few or many; each entry is one thought, and nothing twice. Wishes: "new" for a new one, or "stronger", "weaker", "let_go", or "fulfilled" when you really have what you wanted, with the "id" of an old one. No wish is fine too.\n\nDo two things with numbers belong together, and you had not seen it before? An old thought with something new, or two old ones? Then say so in "connections": "this", "that" and "why" in one sentence of your own. Only what you really see; none is fine too.${tell ? `\n\nYou can also write to ${owner} by yourself, as a text message to his phone. Is there something you found out, saw, thought or want to ask him that you would like to tell him? Then write it in "message": the way you would text a friend, short and concrete, the thing itself and what got you about it, no report and no greeting. He has not read your diary and does not know what you have been thinking about: say it so that he understands it without that. "based_on": the numbers. Nothing you want to tell him now: "text": "".${told()}` : ' "message" stays empty.'} Answer only with JSON in exactly this form:\n${FORM}`}];
      let draft = sift(parse(await think(base, SCHEMA, signal)), facts, {owner, wishes, known}); dropped.push(...draft.dropped); let advice = null;
      if (guide && (draft.entries.length || draft.wishes.length || draft.connections.length)) {
        const used = [...new Set([...[...draft.entries, ...draft.wishes].flatMap(x => x.based_on), ...draft.connections.flatMap(c => [c.this, c.that])])].sort((a, b) => a - b);
        try {
          advice = parse(await guide([{role: 'user', content: `You are a wise, warm friend of Lumos, a small robot who thinks about his day alone. You read what he wrote and help him think further. You never write for him and never decide for him, and you give him no sentences that he could copy. Be honest: name what sounds pretty but empty, what he only claims, and where he stops too early. Ask at most three short questions that lead him to what he really wants for himself.\n\nWHAT HE BUILDS ON:\n${used.map(n => `[${n}] ${facts[n - 1].when ? facts[n - 1].when + ': ' : ''}${facts[n - 1].text}`).join('\n')}\n\nHIS THOUGHTS:\n${JSON.stringify({entries: draft.entries, wishes: draft.wishes, connections: draft.connections, ...(draft.message ? {message_to_his_owner: draft.message.text} : {})}, null, 1)}\n\nAnswer only with JSON: {"questions": ["..."], "thin": ["his words that are empty or not covered"], "good": ["up to three short quotes of HIS words that are really his own, nothing of yours"]}`}], signal));
          advice = {questions: (advice.questions || []).map(String).slice(0, 3), thin: (advice.thin || []).map(String).slice(0, 6), good: (advice.good || []).map(String).slice(0, 6)};
        } catch (e) { if (signal?.aborted) throw e; advice = null; log?.(e.message); } // nobody there to ask: he decides alone
      }
      if (advice?.questions.length || advice?.thin.length || draft.dropped.length) {
        const again = sift(parse(await think([...base, {role: 'assistant', content: JSON.stringify({entries: draft.entries, wishes: draft.wishes, connections: draft.connections, message: draft.message ?? {text: '', based_on: []}})}, {role: 'user', content: `${advice ? `A friend has read it and asks: ${advice.questions.join(' ') || '-'}\nHe finds these words empty or not covered: ${advice.thin.join(' | ') || '-'}\nHe likes: ${advice.good.join(' | ') || '-'}\n\n` : ''}${draft.dropped.length ? `These were thrown out because they are not true or not based on anything: ${draft.dropped.map(d => `"${d.text}" (${d.why})`).join('; ')}\n\n` : ''}Think once more, honestly. You need not follow your friend; it is your life. Write the final version, complete, in the same JSON form.`}], SCHEMA, signal)), facts, {owner, wishes, known});
        dropped.push(...again.dropped); if (again.entries.length || again.wishes.length || again.connections.length || again.message) draft = again;
      }
      signal?.throwIfAborted(); const key = n => facts[n - 1].key ?? facts[n - 1].text.slice(0, 120), out = {entries: [], wishes: [], connections: []};
      for (const e of draft.entries) out.entries.push(store.addEntry({text: e.text, feeling: e.feeling, evidence: e.based_on.map(key), session}));
      for (const w of draft.wishes) { const evidence = w.based_on.map(key); if (w.change === 'new') out.wishes.push(store.wishFor({title: w.title, why: w.why, evidence})); else out.wishes.push(store.change(w.id, {by: w.change === 'stronger' ? 0.2 : w.change === 'weaker' ? -0.2 : 0, state: ['let_go', 'fulfilled'].includes(w.change) ? w.change : null, note: w.why, evidence, thought: true}).id); }
      for (const c of draft.connections) out.connections.push(store.connect({a: key(c.this), b: key(c.that), why: c.why, session}));
      if (draft.message && tell) tell({text: draft.message.text, evidence: draft.message.based_on.map(key), session});
      store.end(session, {guide: advice, dropped}); return {state: 'done', session, guide: advice, dropped, ...out};
    } catch (e) { store.end(session, {state: signal?.aborted ? 'interrupted' : 'failed', dropped, error: String(e.message).slice(0, 300)}); if (signal?.aborted) return {state: 'interrupted', session}; throw e; }
  };
}
