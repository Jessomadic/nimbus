// Tests of runtime/voice/words.js (Lumos Display, step 11).
import test from 'node:test';
import assert from 'node:assert/strict';
import {afterWake, repair, needsFull, quit, parts} from '../runtime/voice/words.js';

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

test('repair fixes Affirm and pay all only in their places', () => {
  assert.equal(repair('what do I owe a firm?'), 'what do I owe Affirm?');
  assert.equal(repair('Pay a firms now'), 'Pay Affirm now');
  assert.equal(repair('my a firm account'), 'my Affirm account');
  assert.equal(repair('a firm loan'), 'Affirm loan');
  assert.equal(repair('I work at a firm'), 'I work at a firm'); // no trigger
  assert.equal(repair('a firm grip'), 'a firm grip'); // no trigger
  assert.equal(repair('payol.'), 'pay all.');
  assert.equal(repair('Pay al now'), 'pay all now');
  assert.equal(repair('pay oil for me'), 'pay all for me');
  assert.equal(repair('play oil music'), 'play oil music'); // not pay oil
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

test('parts splits at the first line of three dashes', () => {
  assert.deepEqual(parts('Say this.\n---\nSend that.'), {say: 'Say this.', send: 'Send that.'});
  assert.deepEqual(parts('No split here.'), {say: 'No split here.', send: ''});
  assert.deepEqual(parts('A\n--\nB'), {say: 'A\n--\nB', send: ''}); // only two dashes
  assert.deepEqual(parts('First\n-----\nSecond\n---\nThird'), {say: 'First', send: 'Second\n---\nThird'});
  assert.deepEqual(parts('  A  \n --- \n  B  '), {say: 'A', send: 'B'}); // blanks trimmed
});
