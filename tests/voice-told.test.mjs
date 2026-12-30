// He does not tell the same thing again and again (2026-12-29).
import test from 'node:test';
import assert from 'node:assert/strict';
import {sameQuestion, toldNote} from '../runtime/voice/told.js';
const note = (asked, said) => ({text: `A quick answer by voice. Jesse asked: "${asked}" You said: "${said}"`});
test('the same question is recognized, another one is not', () => {
  for (const [a, b] of [['What are three things you learned today?', 'What are the three things you learned today'], ['Can you give me a fun fact about snow, that you learned today?', 'Give me a fun fact about snow you learned today.']]) assert.ok(sameQuestion(a, b), a);
  for (const [a, b] of [['What are three things you learned today?', 'What time is it?'], ['A fun fact about snow?', 'A fun fact about birds?'], ['', ''], ['What is it?', 'What is that?']]) assert.ok(!sameQuestion(a, b), a);
});
test('what he told is in front, the same question first, and it is counted', () => {
  const rows = [note('What time is it?', 'Ten to nine.'), note('What are three things you learned today?', 'Snow squeaks.'), note('What three things have you learned today?', 'Light hops.'), {text: 'something else'}, {text: null}];
  const t = toldNote(rows, 'What are three things you learned today?', 'Jesse');
  assert.match(t, /asked you this 2 times before/); assert.ok(t.indexOf('Snow squeaks') < t.indexOf('Ten to nine')); assert.match(t, /not in other words either/);
  assert.doesNotMatch(toldNote(rows, 'How are you?', 'Jesse'), /asked you this/); assert.equal(toldNote([], 'x'), ''); assert.equal(toldNote([{text: 'a letter'}], 'x'), '');
  assert.ok(toldNote(Array.from({length: 60}, (_, i) => note('q' + i, 'word '.repeat(100))), 'x').length < 3700, 'it stays short');
});
