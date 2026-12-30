// What he has told already today. A person who is asked the same thing again notices it and tells something else; he told the same three things
// nine times in a row (the owner, 2026-12-29: "just because you were asking the same questions doesn't mean he should respond the same every
// single time"). Out of the notes, so that a restart does not make him forget it.
const NOTE = /^A quick answer by voice\. .*? asked: "([\s\S]*?)" You said: "([\s\S]*)"$/;
const EMPTY = new Set(('a an the i you he she it we they me my your his her its our is are was were be been am do does did have has had can could will would shall should may might ' +
  'of to in on at for with about from by as and or but so if that this these those there here what which who when where why how please tell give say lumos hey ok okay just some any').split(' '));
const words = text => new Set(String(text ?? '').toLowerCase().replace(/[’']/g, '').split(/[^\p{L}\p{N}]+/u).filter(w => w && !EMPTY.has(w)));

// sameQuestion(a, b): nearly the same words that carry the meaning.
export function sameQuestion(a, b) {
  const x = words(a), y = words(b);
  if (!x.size || !y.size) return false;
  let both = 0; for (const w of x) if (y.has(w)) both++;
  return both / (x.size + y.size - both) >= 0.6;
}

// toldNote(rows, text, owner): rows are the notes of today, the newest first. '' when there is nothing.
export function toldNote(rows, text, owner = 'the owner', room = 2600) {
  const all = rows.map(r => NOTE.exec(String(r.text ?? '').trim())).filter(Boolean).map(m => ({asked: m[1].trim(), said: m[2].trim()}));
  if (!all.length) return '';
  const same = all.filter(x => sameQuestion(x.asked, text)), list = [...same, ...all.filter(x => !same.includes(x))];
  const lines = []; let size = 0;
  for (const x of list.slice(0, 14)) { const line = '- ' + x.said.slice(0, 300); if (size + line.length > room) break; lines.push(line); size += line.length; }
  return `\n\nWhat you told ${owner} by voice today already:\n${lines.join('\n')}\nYou remember this. Do not tell the same thing or the same example a second time today as if it were new, not in other words either: choose something you have not told yet. ` +
    `Things that simply are so, like the time, a number or a yes or no, stay the same of course, and when ${owner} asks you to repeat something, you repeat it.` +
    (same.length ? `\n${owner} has asked you this ${same.length === 1 ? 'once' : same.length + ' times'} before today. You notice that, like anybody would. ` +
      (same.length > 1 ? 'Now and then say so lightly, in a few words, like a friend would, and never count the times aloud; at other times just go on with something new. ' : '') +
      `Then tell something that is not in the list above. If there is truly nothing new, say that honestly and in one short sentence, and do not tell the old things all over again.` : '');
}
