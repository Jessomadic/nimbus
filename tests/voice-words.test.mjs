// Tests of runtime/voice/words.js (Lumos Display, step 11).
import test from 'node:test';
import assert from 'node:assert/strict';
import {afterWake, findWake, repair, needsFull, quit, parts, MOODS, splitMood, setMoves, movesNote} from '../runtime/voice/words.js';

test('afterWake finds the name and keeps what follows', () => {
  assert.deepEqual(afterWake('Lumos, what is the time?'), {woken: true, rest: 'what is the time?'});
  assert.deepEqual(afterWake('hey LUMOS stop'), {woken: true, rest: 'stop'});
  assert.deepEqual(afterWake('Um, okay, Lumo\u2019s here'), {woken: true, rest: 'here'});
  assert.deepEqual(afterWake('Loom us a joke'), {woken: true, rest: 'a joke'});
  assert.deepEqual(afterWake('Lumos'), {woken: true, rest: ''});
  assert.deepEqual(afterWake('  Illumas: yes  '), {woken: true, rest: 'yes'});
});

test('afterWake refuses words that only sound like the name', () => {
  for (const t of ['Lemons are sour', 'Limos are long', 'Lots of fun', 'Loans are due',
    'Most of them', 'Lumosity is fun', 'Lum', 'Hey you', 'The lamp is on']) {
    assert.equal(afterWake(t).woken, false, t);
    assert.equal(afterWake(t).rest, t.trim(), t);
  }
  assert.deepEqual(afterWake(''), {woken: false, rest: ''});
});

test('findWake finds the name at the 2nd to 8th word (step 11b)', () => {
  // The screen sends the 1.5 s before the name: the text may start with other
  // words. The first place that fits counts; the rest keeps its capital letters.
  assert.deepEqual(findWake("I told him. Lumos, what's the weather?"), {woken: true, rest: "what's the weather?"});
  assert.deepEqual(findWake('yeah okay hey Lou Moss pay 1'), {woken: true, rest: 'pay 1'}); // two words
  assert.deepEqual(findWake('Is it late? Lumos'), {woken: true, rest: ''}); // name last
  assert.deepEqual(findWake('one two three four five six seven Lumos hi'), {woken: true, rest: 'hi'}); // 8th word
  assert.deepEqual(findWake('well... LUMOS: Pay 1 and 3'), {woken: true, rest: 'Pay 1 and 3'}); // punctuation behind
  assert.deepEqual(findWake('so then lomas, what time is it'), {woken: true, rest: 'what time is it'});
  assert.deepEqual(findWake('and lu mos'), {woken: true, rest: ''});
  assert.deepEqual(findWake('Ask Lumos about Lumos'), {woken: true, rest: 'about Lumos'}); // first place counts
  assert.deepEqual(findWake('  Lumos, Pay Bob  '), {woken: true, rest: 'Pay Bob'}); // as afterWake
  assert.deepEqual(findWake('Hey Lumos! Turn it on'), {woken: true, rest: 'Turn it on'}); // as afterWake
});

test('findWake refuses a name too far behind and look-alikes', () => {
  assert.deepEqual(findWake('one two three four five six seven eight Lumos hi'), {woken: false, rest: 'one two three four five six seven eight Lumos hi'}); // 9th word
  assert.deepEqual(findWake('The lamp is broken.'), {woken: false, rest: 'The lamp is broken.'});
  assert.deepEqual(findWake('a luminous idea'), {woken: false, rest: 'a luminous idea'}); // only luminous here
  assert.deepEqual(findWake('they grow lemons here'), {woken: false, rest: 'they grow lemons here'});
  assert.deepEqual(findWake('my limos are here'), {woken: false, rest: 'my limos are here'});
  assert.deepEqual(findWake('a lumosity test'), {woken: false, rest: 'a lumosity test'}); // whole words only
  assert.deepEqual(findWake(''), {woken: false, rest: ''});
  assert.deepEqual(findWake('   '), {woken: false, rest: ''});
  assert.deepEqual(findWake(null), {woken: false, rest: ''});
  assert.deepEqual(findWake(undefined), {woken: false, rest: ''});
  // afterWake stays as it is: a name after other words is no wake there.
  assert.equal(afterWake("I told him. Lumos, what's the weather?").woken, false);
});

test('repair fixes Affirm and pay all only in their places', () => {
  assert.equal(repair('what do I owe a firm?'), 'what do I owe Affirm?');
  assert.equal(repair('Pay a firms now'), 'Pay Affirm now');
  assert.equal(repair('my a firm account'), 'my Affirm account');
  assert.equal(repair('a firm loan'), 'Affirm loan');
  assert.equal(repair('I work at a firm'), 'I work at a firm'); // no trigger
  assert.equal(repair('a firm grip'), 'a firm grip'); // no trigger
  assert.equal(repair('payol.'), 'pay all.');
  assert.equal(repair('Pay al now'), 'pay all now');
  assert.equal(repair('pay oil for me'), 'pay oil for me'); // step 38: not alone
  assert.equal(repair('play oil music'), 'play oil music'); // not pay oil
});

test('step 38: pay all is repaired only where the phrase stands alone', () => {
  // Nothing else may change: a payment request must never get another meaning.
  for (const t of ['pay Al 50 dollars', 'pay Al back', 'pay oil bill', 'pay the oil bill',
    'Pay Al for the couch', 'pay Al and 3', 'pay Al, 50 dollars', 'pay Al please and Bob']) {
    assert.equal(repair(t), t, 'changed: ' + t);
  }
  // The sentence ends, or only please/now follows, or due payment(s) follows.
  assert.equal(repair('pay al'), 'pay all');
  assert.equal(repair('Pay oil.'), 'pay all.');
  assert.equal(repair('payol'), 'pay all');
  assert.equal(repair('pay ol!'), 'pay all!');
  assert.equal(repair('Lumos, pay al please.'), 'Lumos, pay all please.');
  assert.equal(repair('pay al, please'), 'pay all, please');
  assert.equal(repair('Pay al now'), 'pay all now');
  assert.equal(repair('pay al my due payments'), 'pay all my due payments');
  assert.equal(repair('pay al due payments for December'), 'pay all due payments for December');
  assert.equal(repair('pay all 50'), 'pay all 50');
});

test('needsFull sees the words that need the full Lumos', () => {
  for (const t of ['pay the bill', 'PAYMENT due', 'I owe you', 'a loan', 'send a text',
    'cancel it', 'stop', 'turn it off', 'remind me', 'call Mom', 'buy milk']) {
    assert.equal(needsFull(t), true, t);
  }
  for (const t of ['three', '1, 3 and 4', 'the first', 'number two', 'one and three']) {
    assert.equal(needsFull(t), true, t);
  }
  for (const t of ['tell me a joke', 'how long is it', 'is the display on', 'repay me',
    'thanks', '', 'the cat sat']) {
    assert.equal(needsFull(t), false, t);
  }
});

test('quit knows stop and thanks and nothing else', () => {
  for (const t of ['stop', 'Stop.', 'be quiet', 'shut up', 'never mind', 'cancel',
    'enough', "that's enough", 'stop Lumos', 'shut up, lumos']) {
    assert.equal(quit(t), 'stop', t);
  }
  for (const t of ['thanks', 'thank you', "that's all", 'goodbye', 'bye', 'good night',
    'no thanks', 'thanks Lumos', 'good night, Lumos!']) {
    assert.equal(quit(t), 'thanks', t);
  }
  for (const t of ['stop the timer', 'thanks for the fish', 'cancel my order', '',
    'good night lamp off', 'quiet down later']) {
    assert.equal(quit(t), null, t);
  }
});

test('step 44: splitMood takes the feeling word at the beginning', () => {
  assert.deepEqual(MOODS, ['happy', 'excited', 'proud', 'confused', 'sorry', 'surprised']);
  assert.deepEqual(splitMood('[Sorry]\nI can not.'), {mood: 'sorry', text: 'I can not.'});
  assert.deepEqual(splitMood('[happy] It is Canberra.'), {mood: 'happy', text: 'It is Canberra.'});
  assert.deepEqual(splitMood('  [EXCITED]  Yes!'), {mood: 'excited', text: 'Yes!'});
  for (const m of MOODS) assert.equal(splitMood('[' + m + '] x').mood, m, m);
  assert.deepEqual(splitMood('Yes [happy] it is.'), {mood: null, text: 'Yes [happy] it is.'});
  assert.deepEqual(splitMood('[angry] No.'), {mood: null, text: '[angry] No.'}); // not one of the six
  assert.deepEqual(splitMood('[happyish] x'), {mood: null, text: '[happyish] x'}); // whole words only
  assert.deepEqual(splitMood(''), {mood: null, text: ''});
  assert.deepEqual(splitMood(null), {mood: null, text: ''});
  assert.deepEqual(splitMood(undefined), {mood: null, text: ''});
});

test('step 52: setMoves keeps only known names and usable card entries', () => {
  setMoves([], []);
  assert.equal(movesNote(), '');
  setMoves(['good_night', 'wave', 'Big', 'a|b', '.*', 'happy', 'x'.repeat(20), 'ok_move'], [
    {name: 'good_night', when: 'he says good night'},
    {name: 'wave', when: ''}, // no note: not offered
    {name: 'Big', when: 'x'}, // not a known name
    {name: 'happy', when: 'x'}, // a feeling, not a movement
    {name: 'unknown', when: 'x'}, // not on the kept list
    {name: 'wave', when: 'he says hello'},
  ]);
  assert.equal(movesNote(), ' You can also begin with one of these when it fits: [good_night] (he says good night), [wave] (he says hello).');
  // A known movement is a word even when it is not on the card.
  setMoves(['wave'], []);
  assert.equal(movesNote(), '');
  assert.deepEqual(splitMood('[Wave] Hi.'), {mood: 'wave', text: 'Hi.'});
  setMoves([], []); // the next call forgets everything
  assert.deepEqual(splitMood('[wave] Hi.'), {mood: null, text: '[wave] Hi.'});
});

test('step 52: splitMood takes the movement words, the feelings stay the six', () => {
  setMoves(['good_night', 'wave'], []);
  assert.deepEqual(splitMood(' [Good_Night] Sleep well.'), {mood: 'good_night', text: 'Sleep well.'});
  assert.deepEqual(splitMood('[wave] Hello.'), {mood: 'wave', text: 'Hello.'});
  for (const t of ['[a|b] x', '[a] x', '[xyz] x', '[big] x', 'I [wave] x']) {
    assert.deepEqual(splitMood(t), {mood: null, text: t}, t);
  }
  assert.deepEqual(MOODS, ['happy', 'excited', 'proud', 'confused', 'sorry', 'surprised']);
  setMoves([], []);
});

test('thousands of movements: what fits is offered first, the others take turns', () => {
  const names = Array.from({length: 3000}, (_, i) => 'm' + i);
  const usable = names.map((name, i) => ({name, when: 'something about topic' + i}));
  names.push('rocket', 'cake');
  usable.push({name: 'rocket', when: 'it is about space, stars or a launch'}, {name: 'cake', when: 'a birthday or a party'});
  setMoves(names, usable);
  const offer = text => movesNote(text).match(/\[[a-z0-9_]+\]/g);
  assert.equal(offer('').length, 40);
  assert.equal(offer("It's my birthday today!")[0], '[cake]');
  assert.equal(offer('Do you like the stars?')[0], '[rocket]');
  assert.equal(offer('show me the rocket')[0], '[rocket]');
  const seen = new Set();
  for (let i = 0; i < 80; i++) for (const n of offer('hello')) seen.add(n);
  assert.equal(seen.size, 3002, 'every one gets its turn');
  assert.deepEqual(splitMood('[M2999] Look!'), {mood: 'm2999', text: 'Look!'});
  assert.equal(splitMood('[m3000] Look!').mood, null);
  const t0 = performance.now();
  for (let i = 0; i < 20; i++) movesNote('Do you like the stars?');
  assert.ok((performance.now() - t0) / 20 < 60, 'fast enough for every question');
  setMoves([], []);
});
test('parts splits at the first line of three dashes', () => {
  assert.deepEqual(parts('Say this.\n---\nSend that.'), {say: 'Say this.', send: 'Send that.'});
  assert.deepEqual(parts('No split here.'), {say: 'No split here.', send: ''});
  assert.deepEqual(parts('A\n--\nB'), {say: 'A\n--\nB', send: ''}); // only two dashes
  assert.deepEqual(parts('First\n-----\nSecond\n---\nThird'), {say: 'First', send: 'Second\n---\nThird'});
  assert.deepEqual(parts('  A  \n --- \n  B  '), {say: 'A', send: 'B'}); // blanks trimmed
});
