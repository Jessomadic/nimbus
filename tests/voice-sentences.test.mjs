// Tests for runtime/voice/sentences.js (Lumos Display, step 07).
import test from 'node:test';
import assert from 'node:assert/strict';
import {createSentences} from '../runtime/voice/sentences.js';

const collect = o => { const out = []; return [createSentences({onSentence: s => out.push(s), ...o}), out]; };
const all = (text, o) => { const [s, out] = collect(o); s.end(text); return out; };

test('splits on marks followed by a blank', () => {
  assert.deepEqual(all('Good morning. How are you? Great!'), ['Good morning.', 'How are you?', 'Great!']);
});

test('a line break completes the line', () => {
  assert.deepEqual(all('One\nTwo\nThree'), ['One', 'Two', 'Three']);
});

test('abbreviations do not end a sentence', () => {
  assert.deepEqual(all('Dr. Lee and J. Smith are here. Fine.'), ['Dr. Lee and J. Smith are here.', 'Fine.']);
  assert.deepEqual(all('e.g. apples, i.e. fruit. Good.'), ['e.g. apples, i.e. fruit.', 'Good.']);
  assert.deepEqual(all('No. 5 is alive. No, wait.'), ['No. 5 is alive.', 'No, wait.']);
});

test('a.m., p.m. and etc. end before a capital word', () => {
  assert.deepEqual(all('It is 7 a.m. now. Wake up.'), ['It is 7 a.m. now.', 'Wake up.']);
  assert.deepEqual(all('We meet at 7 p.m. Bring cake.'), ['We meet at 7 p.m.', 'Bring cake.']);
});

test('numbers and decimals are not sentence ends', () => {
  assert.deepEqual(all('It costs 3.50 today, not 4.25. OK.'), ['It costs 3.50 today, not 4.25.', 'OK.']);
  assert.deepEqual(all('Version 2.0 is out. Get it at x.y now.'), ['Version 2.0 is out.', 'Get it at x.y now.']);
});

test('a trailing mark at the end of update is not complete', () => {
  const [s, out] = collect();
  s.update('It costs 3.');
  assert.deepEqual(out, []);
  s.end('It costs 3.50 in total.');
  assert.deepEqual(out, ['It costs 3.50 in total.']);
});

test('the first sentence does not wait for the second', () => {
  const [s, out] = collect();
  s.update('Good morning. It is');
  assert.deepEqual(out, ['Good morning.']);
  s.update('Good morning. It is 7 a.m. now. Bye');
  assert.deepEqual(out, ['Good morning.', 'It is 7 a.m. now.']);
  s.end('Good morning. It is 7 a.m. now. Bye');
  assert.deepEqual(out, ['Good morning.', 'It is 7 a.m. now.', 'Bye']);
});

test('list marks are stripped and empty lines skipped', () => {
  assert.deepEqual(all('Two things:\n1. Milk\n2. Eggs'), ['Two things:', 'Milk', 'Eggs']);
  assert.deepEqual(all('Look:\n- one\n* two\n• three\n# Four'), ['Look:', 'one', 'two', 'three', 'Four']);
});

test('a --- line ends the spoken part', () => {
  assert.deepEqual(all('Here is your list.\n---\n1 Amazon. 2 Steam.'), ['Here is your list.']);
  const [s, out] = collect();
  s.update('List.\n--');
  s.update('List.\n---');
  s.update('List.\n---\nSecret one. Secret two. ');
  s.end('List.\n---\nSecret one. Secret two.');
  assert.deepEqual(out, ['List.']);
});

test('code between fences is left out', () => {
  assert.deepEqual(all('Here is code:\n```js\nlet a = 1. b;\n```\nDone.'), ['Here is code:', 'Done.']);
});

test('pieces without a letter or digit are not given', () => {
  assert.deepEqual(all('...\n!!!\nHello.'), ['Hello.']);
  assert.deepEqual(all(''), []);
});

test('quotes and several marks close a sentence', () => {
  assert.deepEqual(all('Really?! Yes… maybe.'), ['Really?!', 'Yes…', 'maybe.']);
  assert.deepEqual(all('He said "Stop." Then he left.'), ['He said "Stop."', 'Then he left.']);
});

test('a long piece is cut and spoken at once', () => {
  const long = 'This is a rather long text without any end, it goes on and on, because the model likes to talk; '.repeat(4) + 'and then it stops.';
  const [s, out] = collect();
  s.update(long.slice(0, 200));
  assert.equal(out.length, 1);
  assert.ok(out[0].length <= 180 && /[,;]$/.test(out[0]));
  s.end(long);
  assert.ok(out.every(x => x.length <= 180));
  assert.equal(out.join(' ').replace(/\s+/g, ' '), long.trim());
});

test('step 20: the first piece may end at a comma, later ones not', () => {
  const run = (...texts) => { const out = [], s = createSentences({onSentence: x => out.push(x)}); for (const t of texts) t === null ? s.restart() : s.update(t); return {out, s}; };
  assert.deepEqual(run('Boil it about six minutes, then cool it').out, ['Boil it about six minutes,']);
  assert.deepEqual(run('Well, yes, it is').out, [], 'too short');
  assert.deepEqual(run('Incomprehensibilities notwithstanding, he').out, [], 'fewer than four words');
  const a = run('Boil it about six minutes, then cool it down quickly in water, please');
  assert.deepEqual(a.out, ['Boil it about six minutes,'], 'only the first piece');
  a.s.end('Boil it about six minutes, then cool it down quickly in water, please.');
  assert.deepEqual(a.out, ['Boil it about six minutes,', 'then cool it down quickly in water, please.']);
  assert.deepEqual(run('It costs 1,250 dollars and 50 cents today').out, [], 'a comma inside a number is no end');
  assert.deepEqual(run('One two three four five six, seven', null, 'And one two three four five, six').out, ['One two three four five six,', 'And one two three four five,'], 'after restart it is the first piece again');
  const e = [];
  createSentences({onSentence: x => e.push(x)}).end('Boil it about six minutes, then cool it.');
  assert.deepEqual(e, ['Boil it about six minutes, then cool it.'], 'a finished text is not cut');
});

test('restart forgets and a changed text is not given twice', () => {
  const [s, out] = collect();
  s.update('First answer. Then');
  s.restart();
  s.update('Second answer. And');
  s.end('Second answer. And more.');
  assert.deepEqual(out, ['First answer.', 'Second answer.', 'And more.']);
  const [c, o2] = collect();
  c.update('One is here. Two');
  c.end('One is here. Three is here.');
  assert.deepEqual(o2, ['One is here.', 'Three is here.']);
});
