// Lumos Display, step 11: what a text from the speech recognition means.
// afterWake(text) -> {woken, rest}: true when the text begins with his name,
// possibly after one of hey hi hello ok okay so um uh. The name is heard in
// many ways; not his name: lemons limos lots loans most.
// repair(text) -> corrects what is often heard wrong (a firm -> Affirm,
// payol/pay al/pay oil -> pay all). needsFull(text) -> true when only the
// full Lumos may answer. quit(text) -> 'stop', 'thanks' or null.
// parts(reply) -> {say, send}: before and after the first line of 3+ dashes.

// One word of his name as it is often heard (step 11 rule A).
const NAMES = [
  "lumos's", "lumo's", 'lumos', 'lumus', 'lumas', 'lumis', 'lumoss', 'loomis',
  'loomos', 'loomus', 'lomos', 'lomas', 'lewmos', 'lumous', 'luminous',
  'illumos', 'illumas',
];
// The name as two words: lou moss, lu mos, loo mos, loo moss, loom us, lum os.
const TWO = '(?:lou|lu|loo|loom|lum)\\s+(?:moss|mos|us|os)';
// Words that may stand before the name.
const FILLER = '(?:hey|hi|hello|okay|ok|so|um|uh)(?![a-z])'; // 'okay' before 'ok'
// Punctuation that does not matter at the start of the rest.
const LEAD = /^[\s,.!?:]+/; // blanks and , . ! ? : at the beginning

export function afterWake(text) {
  const t = String(text ?? '').replace(/’/g, "'").trim(); // the rest keeps its case
  let low = t.toLowerCase();
  let cut = 0; // how much of t the filler words have used up
  // Skip the filler words that may stand before the name (rule A).
  for (;;) {
    const m = low.slice(cut).match(new RegExp(`^${FILLER}[\\s,]*`));
    if (!m) break;
    cut += m[0].length;
  }
  // The name as one word, or as two words; a whole word only, so 'lumosity'
  // is not 'lumos' and 'limos' is not 'lumis'.
  const one = new RegExp(`^(?:${NAMES.join('|')})(?![a-z'])`);
  const two = new RegExp(`^${TWO}(?![a-z])`);
  const m = low.slice(cut).match(one) || low.slice(cut).match(two);
  if (!m) return {woken: false, rest: t};
  // Filler and name occupy the same length in t as in low, so the rest is
  // taken from t and keeps its capital letters.
  return {woken: true, rest: t.slice(cut + m[0].length).replace(LEAD, '')};
}

// Step 11b: findWake(text) -> {woken, rest} like afterWake, but the name may
// also begin at the 2nd to 8th word: the screen sends the 1.5 s before his
// name, so the text may start with other words. The first place that fits
// counts; 'luminous' does not count here.
export function findWake(text) {
  const first = afterWake(text); // a name at the beginning is the answer
  if (first.woken) return first;
  const t = String(text ?? '').replace(/’/g, "'").trim();
  if (!t) return {woken: false, rest: t};
  const low = t.toLowerCase();
  // The same names as in afterWake, whole words only, also with 's and with a
  // punctuation mark behind them; only 'luminous' does not count here.
  const one = new RegExp(`^(?:${NAMES.filter(n => n !== 'luminous').join('|')})(?![a-z'])`);
  const two = new RegExp(`^${TWO}(?![a-z])`);
  // Words are parts between blanks; the name may begin at word 2 to 8.
  let i = 0;
  for (const m of low.matchAll(/\S+/g)) {
    if (i > 7) break; // later words are too far behind
    if (i >= 1) {
      const hit = low.slice(m.index).match(one) || low.slice(m.index).match(two);
      if (hit) return {woken: true, rest: t.slice(m.index + hit[0].length).replace(LEAD, '')};
    }
    i++;
  }
  return {woken: false, rest: t};
}

// Words after which 'a firm' is Affirm, and words before which it is too.
const AFTER = '\\b(?:owe|pay|my|on|with|to|for)\\s+';
const BEFORE = '\\s+(?:payments?|loans?|account)\\b';

// Step 38: 'pay al' and the like become 'pay all' only where the phrase
// stands alone: the sentence ends there, or only please/now follows (with or
// without a comma) and then it ends, or due payment(s)/my due payment(s)
// follows. 'pay Al 50 dollars' and 'pay oil bill' stay the same.
const ALONE = '(?=\\s*(?:[.!?]|$)'
  + '|\\s*,?\\s+(?:please|now)\\s*(?:[.!?]|$)'
  + '|\\s+(?:my\\s+)?due\\s+payments?\\b)';

export function repair(text) {
  let t = String(text ?? '');
  // 'a firm'/'a firms' becomes Affirm only in these places (rule A).
  t = t.replace(new RegExp(`${AFTER}a\\s+firms?\\b`, 'gi'), (all, ...rest) => all.replace(/a\s+firms?\b/i, 'Affirm'));
  t = t.replace(new RegExp(`\\ba\\s+firms?(?=${BEFORE})`, 'gi'), 'Affirm');
  // payol, pay ol, pay al and pay oil become pay all; whole words only, and
  // only where the phrase stands alone (step 38).
  t = t.replace(new RegExp(`\\bpay\\s?ol\\b${ALONE}`, 'gi'), 'pay all');
  t = t.replace(new RegExp(`\\bpay\\s+al\\b${ALONE}`, 'gi'), 'pay all');
  t = t.replace(new RegExp(`\\bpay\\s+oil\\b${ALONE}`, 'gi'), 'pay all');
  return t;
}

// Words that only the full Lumos may answer (rule A).
const FULL = new Set(['pay', 'pays', 'paid', 'paying', 'payment', 'payments', 'affirm',
  'owe', 'owes', 'owed', 'due', 'loan', 'loans', 'bill', 'bills', 'buy', 'order',
  'send', 'text', 'message', 'email', 'call', 'remind', 'reminder', 'cancel',
  'delete', 'stop', 'book', 'schedule', 'turn']);
// Numbers and number words a text may consist of to be only a number.
const NUM = new Set(['and', 'number', 'the', 'first', 'second', 'third', 'fourth', 'fifth',
  'sixth', 'seventh', 'eighth', 'ninth', 'tenth', 'one', 'two', 'three', 'four', 'five',
  'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen',
  'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty']);

const words = text => String(text ?? '').toLowerCase().match(/[a-z0-9]+(?:'[a-z]+)?/g) ?? [];

export function needsFull(text) {
  const ws = words(text);
  if (ws.some(w => FULL.has(w))) return true; // a whole word: 'repay' is not 'pay'
  // True when the text consists only of numbers and number words.
  return ws.length > 0 && ws.every(w => NUM.has(w) || /^\d+$/.test(w));
}

// 'stop' and 'thanks' exactly, each also with Lumos after it (rule A).
const STOP = /^(?:stop|be quiet|quiet|shut up|never mind|nevermind|cancel|enough|that's enough)(?: lumos)?$/;
const THANKS = /^(?:thanks|thank you|that's all|that's it|no thanks|no thank you|goodbye|bye|good night)(?: lumos)?$/;

export function quit(text) {
  // Commas, points and the like do not matter; the apostrophe stays.
  const t = String(text ?? '').toLowerCase().replace(/[’]/g, "'").replace(/[, .!?;:]/g, ' ').replace(/\s+/g, ' ').trim();
  if (STOP.test(t)) return 'stop';
  if (THANKS.test(t)) return 'thanks';
  return null;
}

// Step 44: the feelings the screen can show. A model may begin an answer with
// one of them in square brackets; the word is never spoken, sent or remembered.
export const MOODS = ['happy', 'excited', 'proud', 'confused', 'sorry', 'surprised'];

// His character and his mood of the moment (character.js), for the instructions of the models that speak through
// the screen. setCharacter(owner => text), null: none. iMessage never gets it.
let characterText = null;
export function setCharacter(fn) { characterText = typeof fn === 'function' ? fn : null; }
export function characterNote(owner) { try { return characterText?.(owner) ?? ''; } catch { return ''; } }

// Step 52: the movements on the memory card are such words too. setMoves(known,
// usable) remembers both until the next call: known are the names of all
// movements Nimbus has (only /^[a-z0-9_]{1,19}$/ and not in MOODS are kept),
// usable are the [{name, when}] on the card of a connected screen (only those
// whose name is in the kept known and whose when is not empty). There can be
// thousands of them.
const MOVE_NAME = /^[a-z0-9_]{1,19}$/;
let knownMoves = new Set();
let usableMoves = []; // {name, when, words: Map word -> weight}
let rareness = new Map(); // word -> in how many movements it is
let turn = 0; // where the others begin that fill the offer up

// The offer goes into the instructions of the model with every question, so it
// has a size. It is no limit for the movements: which ones are offered depends
// on what was said, and the others take turns.
const OFFER = 40;
const COMMON = new Set('the and for are was you your with that this have has not but can what when where how why who about into from there then than them they his her him she its our out just very some any all one get got will would could should does did don let please tell show make give something somebody someone thing things'.split(' '));
const wordsOf = text => (String(text ?? '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [])
  .filter(w => w.length > 2 && !COMMON.has(w))
  .map(w => w.length > 4 ? w.replace(/(ies|ing|ed|es|s|y)$/, '') : w.replace(/s$/, ''));

export function setMoves(known = [], usable = []) {
  knownMoves = new Set((Array.isArray(known) ? known : [])
    .filter(n => typeof n === 'string' && MOVE_NAME.test(n) && !MOODS.includes(n)));
  usableMoves = [];
  rareness = new Map();
  for (const u of Array.isArray(usable) ? usable : []) {
    if (!u || typeof u.name !== 'string' || !knownMoves.has(u.name) || typeof u.when !== 'string' || u.when === '') continue;
    const words = new Map(wordsOf(u.when).map(w => [w, 1]));
    for (const w of wordsOf(u.name.replaceAll('_', ' '))) words.set(w, 3); // its name counts more
    for (const w of words.keys()) rareness.set(w, (rareness.get(w) || 0) + 1);
    usableMoves.push({name: u.name, when: u.when, words});
  }
}

// offered(text) -> the movements for this question: all of them when they are
// few, otherwise first those whose name or when has words of the text (rare
// words count more), then others in turn, so that every one gets its chance.
function offered(text) {
  if (usableMoves.length <= OFFER) return usableMoves;
  const said = new Set(wordsOf(text));
  const fits = said.size ? usableMoves.map(m => {
    let points = 0;
    for (const w of said) if (m.words.has(w)) points += m.words.get(w) * Math.log(1 + usableMoves.length / rareness.get(w));
    return {m, points};
  }).filter(x => x.points > 0).sort((a, b) => b.points - a.points).slice(0, OFFER - 10).map(x => x.m) : [];
  const out = new Set(fits);
  for (let i = 0; i < usableMoves.length && out.size < OFFER; i++) { out.add(usableMoves[turn % usableMoves.length]); turn++; }
  return [...out];
}

// movesNote(text) -> '' without usable movements, otherwise the sentence that is
// put between 'It is not read aloud.' and 'Most answers need none.' in the
// instructions of the quick model and of the full Lumos (step 52).
export function movesNote(text = '') {
  if (!usableMoves.length) return '';
  return ' You can also begin with one of these when it fits: '
    + offered(text).map(m => `[${m.name}] (${m.when})`).join(', ') + '.';
}

// splitMood(text) -> {mood, text}: when the text begins (blanks allowed) with
// one of MOODS or the kept movement names in square brackets, in any case,
// mood is the word in lower case and text is what follows without blanks in
// front. Otherwise mood is null and the text is unchanged; no text at all
// gives ''.
export function splitMood(text) {
  const t = String(text ?? '');
  const m = t.match(/^\s*\[([a-z0-9_]{1,19})\]/i), word = m?.[1].toLowerCase();
  if (!m || !(MOODS.includes(word) || knownMoves.has(word))) return {mood: null, text: t};
  return {mood: word, text: t.slice(m[0].length).replace(/^\s+/, '')};
}

// What stands before and after the first line of three or more dashes.
export function parts(reply) {
  const lines = String(reply ?? '').split('\n');
  const i = lines.findIndex(l => /^\s*-{3,}\s*$/.test(l));
  if (i < 0) return {say: String(reply ?? '').trim(), send: ''};
  return {say: lines.slice(0, i).join('\n').trim(), send: lines.slice(i + 1).join('\n').trim()};
}
