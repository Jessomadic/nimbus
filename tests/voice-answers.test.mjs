// Tests of runtime/voice/answers.js (Lumos Display, step 15).
import test from 'node:test';
import assert from 'node:assert/strict';
import {createAnswers} from '../runtime/voice/answers.js';

const wait = ms => new Promise(r => setTimeout(r, ms));

// A make() of the step-15 checker, kept small: log of calls, started tasks, notes.
const make = (o = {}) => {
  const log = [], started = [], notes = [];
  const a = createAnswers({
    quick: async (t, x) => { log.push('quick:' + t); return (o.quick || (async () => 'Fine.'))(t, x); },
    full: async x => { started.push(x); log.push('full:' + x.text); return (o.full || (async () => ({runId: 100 + started.length})))(x); },
    note: (q, s) => { notes.push([q, s]); if (o.noteFails) throw new Error('no'); },
    newId: () => 'id-' + (started.length + 1),
  });
  const ask = (text, signal = new AbortController().signal) => {
    const seen = [];
    const p = a.answer(text, {signal, onText: t => seen.push(t), onAgain: () => seen.push('AGAIN')});
    p.catch(() => {});
    return {p, seen};
  };
  return {a, log, started, notes, ask};
};

test('a plain question goes to the quick model and is remembered', async () => {
  const x = make({noteFails: true, quick: async () => ' The sky is blue. '});
  const r = x.ask('What colour is the sky');
  assert.equal(await r.p, 'The sky is blue.');
  assert.deepEqual(x.notes, [['What colour is the sky', 'The sky is blue.']]);
  assert.deepEqual(x.started, []);
  assert.deepEqual(x.log, ['quick:What colour is the sky']);
});

test('the quick answer is given through redact, without blanks at both ends', async () => {
  const x = make({quick: async () => '  Use the key sk-ant-abc123456789okdone  '});
  const r = x.ask('what key do I use');
  const end = await r.p;
  assert.ok(!end.includes('sk-ant'), end);
  assert.ok(end.includes('[REDACTED]'), end);
  assert.equal(end, end.trim());
});

test('money and orders go to the full Lumos at once with an acknowledgement', async () => {
  const x = make();
  const r = x.ask('pay number one');
  await wait(5);
  assert.deepEqual(x.log, ['full:pay number one']);
  assert.deepEqual(x.started, [{id: 'id-1', text: 'pay number one'}]);
  assert.deepEqual(r.seen, ["Sure, I'm on it. "]);
  x.a.live({runId: 101, text: 'I paid'});
  x.a.live({runId: 999, text: 'Other'}); // unknown: nothing
  assert.equal(r.seen.at(-1), "Sure, I'm on it. I paid");
  x.a.live({runId: 101, text: ''}); // onAgain, then the acknowledgement again
  assert.deepEqual(r.seen.slice(-2), ['AGAIN', "Sure, I'm on it. "]);
  assert.equal(x.a.voiceReply({runId: 101, say: 'I paid Amazon.'}), true);
  assert.equal(await r.p, "Sure, I'm on it. I paid Amazon.");
  assert.equal(x.a.voiceReply({runId: 101, say: 'again'}), false); // the second call
  assert.equal(x.a.voiceReply({runId: 5, say: 'x'}), false);
  assert.deepEqual(x.notes, [], 'the full Lumos remembers by himself');
});

test('the acknowledgement is One moment. for questions', async () => {
  const x = make();
  const q = x.ask('what do I owe Affirm');
  await wait(5);
  assert.deepEqual(q.seen, ['One moment. ']);
  const e = x.ask('Any bills due?');
  await wait(5);
  assert.deepEqual(e.seen, ['One moment. ']);
});

test('the quick model hands over with <<full>>', async () => {
  const x = make({quick: async () => '<<full>> I look that up.'});
  const r = x.ask('Is my trip on Friday');
  for (let i = 0; i < 80 && !x.started.length; i++) await wait(20);
  assert.equal(x.started.length, 1);
  assert.deepEqual(x.started[0], {id: 'id-1', text: 'Is my trip on Friday'});
  assert.ok(!r.seen.join('|').includes('<'), 'the mark was passed on');
  assert.equal(r.seen.at(-1), 'One moment. '); // begins with 'is'
  x.a.voiceReply({runId: 101, say: 'Yes, Friday.'});
  assert.equal(await r.p, 'One moment. Yes, Friday.');
  assert.deepEqual(x.notes, []);
});

test('a hand over takes back what was already passed on', async () => {
  const x = make({quick: async (t, {live}) => { live.push('Well, I '); await wait(170); throw new Error('broke'); }});
  const r = x.ask('Is my trip on Friday');
  for (let i = 0; i < 80 && !x.started.length; i++) await wait(20);
  assert.equal(x.started.length, 1);
  assert.equal(r.seen.includes('AGAIN'), true);
  assert.equal(r.seen.at(-1), 'One moment. ');
  assert.ok(!r.seen.join('|').includes('<'));
});

test('an empty or failing quick answer goes to the full Lumos', async () => {
  for (const quick of [async () => '   ', async () => { throw new Error('limit'); }]) {
    const x = make({quick});
    const r = x.ask('Is my trip on Friday');
    for (let i = 0; i < 80 && !x.started.length; i++) await wait(20);
    assert.equal(x.started.length, 1);
    assert.equal(r.seen.includes('AGAIN'), false);
    assert.equal(r.seen.at(-1), 'One moment. ');
  }
});

test('live text that comes before the runId is known is not lost', async () => {
  let go;
  const x = make({full: () => new Promise(r => { go = r; })});
  const r = x.ask('pay all');
  await wait(5);
  x.a.live({runId: 7, text: 'Early'});
  assert.equal(x.a.voiceReply({runId: 6, say: 'An old reply.'}), false, 'another task is not swallowed');
  go({runId: 7});
  await wait(5);
  assert.equal(r.seen.at(-1), "Sure, I'm on it. Early");
  assert.equal(x.a.voiceReply({runId: 7, say: 'Early bird.'}), true);
  assert.equal(await r.p, "Sure, I'm on it. Early bird.");
});

test('the buffer of unknown tasks keeps at most 20', async () => {
  let go;
  const x = make({full: () => new Promise(r => { go = r; })});
  const r = x.ask('pay all');
  await wait(5);
  for (let i = 0; i < 500; i++) x.a.live({runId: 1000 + i, text: 'old ' + i});
  x.a.live({runId: 1499, text: 'newest'}); // the newest text of a kept task
  go({runId: 1499});
  await wait(5);
  assert.equal(r.seen.at(-1), "Sure, I'm on it. newest");
  // runId 1000 was dropped from the buffer long ago: nothing replays for it.
  let go2;
  const y = make({full: () => new Promise(r => { go2 = r; })});
  const s = y.ask('pay all');
  await wait(5);
  for (let i = 0; i < 500; i++) y.a.live({runId: 1000 + i, text: 'x'});
  go2({runId: 1000});
  await wait(5);
  assert.equal(s.seen.at(-1), "Sure, I'm on it. "); // only the acknowledgement
});

test('an interrupted request rejects at once and nobody waits any more', async () => {
  const x = make();
  const c = new AbortController();
  const r = x.ask('pay all', c.signal);
  await wait(5);
  c.abort(new Error('interrupted'));
  await assert.rejects(r.p, /interrupted/);
  assert.equal(x.a.voiceReply({runId: 101, say: 'Paid.'}), false);
  const n = r.seen.length;
  x.a.live({runId: 101, text: 'Later'});
  assert.equal(r.seen.length, n);
});

test('an interrupted quick question does not start the full Lumos', async () => {
  const d = new AbortController();
  const x = make({quick: (t, {signal}) => new Promise((ok, no) => signal.addEventListener('abort', () => no(signal.reason)))});
  const s = x.ask('hello there', d.signal);
  await wait(5);
  d.abort(new Error('later'));
  await assert.rejects(s.p, /later/);
  await wait(5);
  assert.deepEqual(x.started, []);
});

test('a signal aborted before the question rejects at once', async () => {
  const gone = new AbortController();
  gone.abort(new Error('before'));
  await assert.rejects(make().ask('hi', gone.signal).p, /before/);
});

test('a task that ends without a reply rejects', async () => {
  for (const status of ['error', 'stopped', 'needs_review']) {
    const x = make();
    const r = x.ask('pay all');
    await wait(5);
    x.a.ended({runId: 101, status: 'done'});
    x.a.ended({runId: 101, status: 'paused'});
    x.a.ended({runId: 55, status}); // unknown
    x.a.ended({runId: 101, status});
    await assert.rejects(r.p);
    assert.equal(x.a.voiceReply({runId: 101, say: 'x'}), false);
  }
  const y = make({full: async () => { throw new Error('off'); }});
  const s = y.ask('pay all');
  await assert.rejects(s.p, /off/);
});
