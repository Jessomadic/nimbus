// Tests of runtime/live-text.js with a clock and timers made by the test (no real waiting).
import test from 'node:test';
import assert from 'node:assert/strict';
import {safePart, createLiveText} from '../runtime/live-text.js';

// A clock and a timer map the test controls: go(ms) runs due timers in order.
const makeClock = () => {
  let at = 0, id = 0; const timers = new Map();
  return {
    now: () => at,
    later: (f, ms) => { timers.set(++id, {f, at: at + ms}); return id; },
    cancel: n => timers.delete(n),
    timers,
    go(ms) {
      const end = at + ms;
      for (;;) {
        const next = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        at = next[1].at; timers.delete(next[0]); next[1].f();
      }
      at = end;
    }
  };
};
const setup = () => { const c = makeClock(), seen = []; return {c, seen, live: createLiveText({onText: t => seen.push([c.now(), t]), now: c.now, later: c.later, cancel: c.cancel})}; };

test('safePart: the examples of the step', () => {
  assert.equal(safePart('Hello wor'), 'Hello');
  assert.equal(safePart('Hello'), '');
  assert.equal(safePart(''), '');
  assert.equal(safePart('One two '), 'One two');
  assert.equal(safePart('One\ntwo'), 'One');
  const r = safePart('password: hunter2222 ok');
  assert.match(r, /REDACTED/); assert.doesNotMatch(r, /hunter/);
  assert.doesNotMatch(safePart('password: hunter22'), /hunter/);
  assert.equal(safePart('id 123e4567-e89b-42d3-a456-426614174000 next'), 'id [REDACTED]');
});

test('pieces at 0, 10 and 20 ms: one timer, the newest text', () => {
  const {c, seen, live} = setup();
  live.push('One '); c.go(10); live.push('two ');
  assert.equal(c.timers.size, 1, 'one timer only');
  assert.equal([...c.timers.values()][0].at, 150, 'the timer waits for the rest of the 150 ms');
  c.go(10); live.push('three ');
  assert.equal(c.timers.size, 1, 'still one timer');
  c.go(500);
  assert.deepEqual(seen, [[0, 'One'], [150, 'One two three']]);
});

test('non-text, empty pieces and unfinished words change nothing', () => {
  const {c, seen, live} = setup();
  live.push('One '); c.go(300);
  live.push('fou'); c.go(300);
  assert.equal(seen.length, 1, 'an unfinished word changes nothing');
  live.push(''); live.push(null); live.push(7); c.go(300);
  assert.equal(seen.length, 1);
});

test('restart clears and finish stays silent', () => {
  const {c, seen, live} = setup();
  live.restart();
  assert.deepEqual(seen, [], 'nothing was shown, so nothing to clear');
  live.push('Old text '); live.push('more '); live.restart();
  assert.deepEqual(seen, [[0, 'Old text'], [0, '']], 'restart shows the empty text once');
  assert.equal(c.timers.size, 0, 'the timer is cancelled');
  c.go(400);
  live.push('New one '); c.go(400);
  assert.deepEqual(seen.map(([, t]) => t), ['Old text', '', 'New one'], 'the old text is forgotten');
  live.push('and '); live.push('more ');
  assert.equal(c.timers.size, 1);
  const before = seen.length;
  live.finish();
  assert.equal(c.timers.size, 0, 'finish cancels the timer');
  c.go(400);
  assert.equal(seen.length, before, 'finish is silent');
  live.push('Next '); c.go(400);
  assert.equal(seen.at(-1)[1], 'Next', 'pushing works after finish');
});

test('an error in onText does not come out of push or restart', () => {
  const c = makeClock();
  const live = createLiveText({onText: () => { throw new Error('broken page'); }, now: c.now, later: c.later, cancel: c.cancel});
  assert.doesNotThrow(() => live.push('Some text '));
  c.go(300);
  assert.doesNotThrow(() => live.push('more '));
  assert.doesNotThrow(() => live.restart());
  assert.doesNotThrow(() => live.finish());
});

test('an error of onText never comes out of the timer', () => {
  const c = makeClock(); let calls = 0;
  const live = createLiveText({onText: () => { calls++; throw new Error('broken page'); }, now: c.now, later: c.later, cancel: c.cancel});
  live.push('One '); live.push('two ');
  assert.doesNotThrow(() => c.go(500), 'the timer passed the error on');
  assert.equal(calls, 2, 'the timer did call onText');
  live.push('three '); live.push('four ');
  assert.doesNotThrow(() => c.go(500));
  assert.equal(calls, 4, 'it goes on after an error');
  assert.doesNotThrow(() => live.restart());
});

test('nothing is passed on as long as nothing can be shown', () => {
  const {c, seen, live} = setup();
  live.push('Hel'); c.go(200);
  assert.deepEqual(seen, [], 'onText was called for a text that cannot be shown yet');
  live.push('lo you'); c.go(200);
  assert.deepEqual(seen.map(([, t]) => t), ['Hello']);
  live.restart();
  live.push('Hel'); c.go(200); live.restart(); c.go(200);
  assert.deepEqual(seen.map(([, t]) => t), ['Hello', ''], 'restart without a shown text is silent');
});

test('a secret is never passed on, however the text is cut', () => {
  const body = 'Q7x9'.repeat(12);
  const secrets = [['the key is sk-ant-' + body + ' and more text', body], ['"api_key": "Zebra77Zebra88" is set', 'Zebra77Zebra88'],
    ['See 123e4567-e89b-42d3-a456-426614174000 which is the token for it', '123e4567-e89b']];
  for (const [text, secret] of secrets) for (let size = 1; size <= 23; size++) {
    const c = makeClock(), seen = [], live = createLiveText({onText: t => seen.push(t), now: c.now, later: c.later, cancel: c.cancel});
    for (let i = 0; i < text.length; i += size) { live.push(text.slice(i, i + size)); c.go(200); }
    assert.ok(seen.length > 0, 'nothing was shown for: ' + text);
    for (const t of seen) for (let i = 0; i + 7 <= secret.length; i++)
      assert.ok(!t.includes(secret.slice(i, i + 7)), `pieces of ${size}: a part of the secret was shown: ${JSON.stringify(t)}`);
  }
});
