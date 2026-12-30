// Lumos Display, step 07: sentences that can be spoken.
// The answer of the model grows piece by piece; Lumos should begin to speak as
// soon as the first sentence is complete. createSentences turns a growing text
// into speakable sentences.
//
// createSentences({onSentence, most = 180}) returns {update, end, restart}:
//   update(text)  text is always the whole text so far; onSentence is called
//                 once for every sentence that has become complete, in order.
//                 At the end of text nothing is complete, because the next
//                 piece may go on ("It costs 3." can become "It costs 3.50").
//   end(text)     the text is finished; onSentence is called for what is left.
//   restart()     a new answer begins; everything is forgotten, nothing is called.

// Abbreviations after which no sentence ends (rule 2), in lower case.
const ABBREVIATIONS = new Set([
  'mr', 'mrs', 'ms', 'dr', 'st', 'no', 'vs', 'etc', 'e.g', 'i.e', 'a.m', 'p.m', 'approx',
]);
// After these a sentence ends when the next word begins with a capital letter.
const CAPITAL_ENDS = new Set(['a.m', 'p.m', 'etc']);

// Marks at the start of a line that are left out (rule 5): "- ", "* ", "• ", "# ", "1. ".
const LINE_MARK = /^(?:[-*•#]|\d+\.)\s+/;
// A line that consists only of three or more "-" ends the spoken part (rule 4).
const DASH_LINE = /^-{3,}\s*$/;
// A line that begins with three backticks opens or closes code (rule 5).
const FENCE = /^```/;
// The marks that can complete a sentence (rule 1).
const MARKS = '.!?…';

function hasLetterOrDigit(s) {
  return /[\p{L}\p{N}]/u.test(s);
}

// Brings the raw text into the form that is spoken (rules 4 and 5): code
// between fence lines is left out, a "---" line and everything after it ends
// the spoken part, and marks at the start of a line are stripped.
function prepare(text) {
  const lines = text.split('\n');
  const out = [];
  let inCode = false;
  for (const line of lines) {
    if (FENCE.test(line)) { inCode = !inCode; continue; }
    if (inCode) continue;
    if (DASH_LINE.test(line)) break;
    out.push(line.replace(LINE_MARK, ''));
  }
  return out.join('\n');
}

// Splits prepared text into sentences (rules 1, 2, 3 and 6). `final` says
// whether the text is finished (end) or still growing (update): in update the
// last, incomplete part is not given, unless it is longer than `most` and is
// cut (rule 3).
function splitSentences(text, final, most) {
  const out = [];
  let start = 0; // start of the piece that is not spoken yet
  let i = 0;
  while (i < text.length) {
    // Rule 3: a piece that has grown longer than `most` is cut at once.
    if (i - start > most) {
      const cut = lastBreak(text, start, most);
      if (cut > start) {
        push(out, text.slice(start, cut));
        start = cut;
      }
    }
    const ch = text[i];
    if (ch === '\n') {
      // A line break completes what stands before it, with or without a mark.
      push(out, text.slice(start, i));
      start = i + 1;
      i += 1;
      continue;
    }
    if (MARKS.includes(ch)) {
      // Collect the run of marks, then any closing quote or parenthesis.
      let j = i;
      while (j < text.length && MARKS.includes(text[j])) j += 1;
      while (j < text.length && (text[j] === '"' || text[j] === "'" || text[j] === ')')) j += 1;
      // The marks complete a sentence only when a blank follows them.
      if (j < text.length && /\s/.test(text[j]) && !isBlocked(text, i, j)) {
        push(out, text.slice(start, j));
        start = j + 1;
      }
      i = j;
      continue;
    }
    i += 1;
  }
  // What is left after the last complete sentence.
  if (final) push(out, text.slice(start));
  return out;
}

// Gives a piece when it has a letter or digit (rule 6), without blanks at the ends.
function push(out, piece) {
  const s = piece.replace(/^\s+/, '').replace(/\s+$/, '');
  if (s && hasLetterOrDigit(s)) out.push(s);
}

// True when the marks at text[i..j) do not end a sentence (rule 2): abbrevia-
// tions, a single letter with a point, a number at the start of a line, and
// a.m./p.m./etc. when the next word does not begin with a capital letter.
function isBlocked(text, i, j) {
  let k = i;
  while (k > 0 && !/\s/.test(text[k - 1])) k -= 1;
  const word = text.slice(k, i).toLowerCase();
  const lineStart = text.lastIndexOf('\n', Math.max(0, k - 1)) + 1;
  if (k === lineStart && /^\d+$/.test(word)) return true; // number at the start of a line
  if (/^[a-z]$/.test(word)) return true; // a single letter with a point
  if (ABBREVIATIONS.has(word)) {
    if (!CAPITAL_ENDS.has(word)) return true; // never an end
    let m = j;
    while (m < text.length && /\s/.test(text[m])) m += 1;
    return !(m < text.length && /[A-Z]/.test(text[m]));
  }
  return false;
}

// The end of a piece that is longer than `most` (rule 3): the last ", ", "; "
// or ": " before `most`, otherwise the last blank before `most`.
function lastBreak(text, start, most) {
  const limit = Math.min(text.length, start + most);
  let best = -1;
  for (const sep of [', ', '; ', ': ']) {
    const idx = text.lastIndexOf(sep, limit - sep.length);
    if (idx >= start && idx > best) best = idx;
  }
  if (best >= start) return best + 1; // the piece ends after the punctuation
  const blank = text.lastIndexOf(' ', limit - 1);
  return blank >= start ? blank : start;
}

// Step 20 (A): the very first piece after the start or a restart may end at a
// ",", ";" or ":" followed by a blank when at least `early` characters and at
// least 4 words stand before it. The mark stays at the end of the piece. end()
// never uses this rule; all later pieces follow the rules as before.
const EARLY_MARKS = ',;:';

function earlyCut(text, early) {
  for (let c = 0; c < text.length; c++) {
    if (!EARLY_MARKS.includes(text[c])) continue;
    if (c + 1 >= text.length || !/\s/.test(text[c + 1])) continue;
    const before = text.slice(0, c).trim();
    if (before.length >= early && (before.match(/\S+/g) || []).length >= 4) return c + 1;
  }
  return -1;
}

// The whole text is given again on every call, so the sentences are computed
// from scratch and only the ones that are new are spoken.
export function createSentences({onSentence, most = 180, early = 24}) {
  let given = []; // the sentences that have already been spoken
  let earlyAt = -1; // end of the early first piece in the prepared text
  const emit = list => {
    const base = earlyAt >= 0 ? 1 : 0; // the early piece is already in given
    let m = 0;
    while (base + m < given.length && m < list.length && given[base + m] === list[m]) m += 1;
    for (let n = m; n < list.length; n += 1) {
      given.push(list[n]);
      onSentence(list[n]);
    }
  };
  // The text of the pieces that are not spoken yet: from the early cut when it
  // was used, otherwise the whole text.
  const restOf = prepared => (earlyAt >= 0 ? prepared.slice(earlyAt) : prepared);
  return {
    update(text) {
      const prepared = prepare(text);
      if (earlyAt < 0 && given.length === 0) {
        const cut = earlyCut(prepared, early);
        if (cut > 0) {
          const piece = prepared.slice(0, cut).trim();
          if (piece && hasLetterOrDigit(piece)) {
            given.push(piece);
            onSentence(piece);
            earlyAt = cut;
          }
        }
      }
      emit(splitSentences(restOf(prepared), false, most));
    },
    end(text) {
      emit(splitSentences(restOf(prepare(text)), true, most));
    },
    restart() { given = []; earlyAt = -1; },
  };
}
