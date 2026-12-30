// Tests of runtime/voice/answers.js (Lumos Display, steps 15 and 15b).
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

// Step 15b below.

test('15b: the mark with a blank before it is never spoken', async () => {
  const x = make({quick: async (t, {live}) => {
    live.push(' <<full>> '); await wait(170);
    live.push('because it needs '); await wait(170);
    live.push('tools '); await wait(170);
    return ' <<full>> because it needs tools ';
  }});
  const r = x.ask('tell me something');
  for (let i = 0; i < 80 && !x.started.length; i++) await wait(20);
  assert.equal(x.started.length, 1);
  assert.ok(!r.seen.join('|').includes('<'), 'spoken: ' + JSON.stringify(r.seen));
  x.a.voiceReply({runId: 101, say: 'Done.'});
  assert.equal(await r.p, "Sure, I'm on it. Done.");
});

test('15b: full that gives nothing useful rejects the promise of answer', async () => {
  for (const full of [async () => null, async () => undefined, async () => ({}),
    async () => ({runId: null}), async () => ({runId: 0}), async () => ({runId: '12'})]) {
    const x = make({full});
    const r = x.ask('pay 1');
    await assert.rejects(r.p, /Lumos did not take the request/);
    assert.equal(x.a.voiceReply({runId: 101, say: 'x'}), false);
  }
});

test('15b: full that throws at once, or a throw after it, rejects; answer never throws', async () => {
  const x = make({full: () => { throw new Error('off'); }});
  let r;
  assert.doesNotThrow(() => { r = x.ask('pay 1'); });
  await assert.rejects(r.p, /off/);
  const y = make({full: async () => { throw new Error('off later'); }});
  await assert.rejects(y.ask('pay 1').p, /off later/);
  // the same after the quick model handed over
  const z = make({full: () => { throw new Error('off'); }, quick: async () => '<<full>>'});
  const s = z.ask('tell me something');
  await assert.rejects(s.p, /off/);
});

test('15b: an aborted task leaves nothing behind', async () => {
  const x = make();
  const c = new AbortController();
  let on = 0;
  const add = c.signal.addEventListener.bind(c.signal), off = c.signal.removeEventListener.bind(c.signal);
  c.signal.addEventListener = (...a) => { on++; return add(...a); };
  c.signal.removeEventListener = (...a) => { on--; return off(...a); };
  for (let i = 1; i <= 3; i++) {
    const r = x.ask('pay ' + i, c.signal);
    await wait(5);
    if (i < 3) x.a.voiceReply({runId: 100 + i, say: 'ok'});
    else x.a.ended({runId: 100 + i, status: 'error'});
    await r.p.catch(() => {});
  }
  await wait(5);
  assert.equal(on, 0, on + ' listeners stay on the signal');
  // aborted while the task is known: out of tasks, no live text, no reply
  const s = new AbortController();
  const r = x.ask('pay 9', s.signal);
  await wait(5);
  s.abort(new Error('gone'));
  await assert.rejects(r.p, /gone/);
  const n = r.seen.length;
  x.a.live({runId: 104, text: 'late'});
  assert.equal(r.seen.length, n);
  assert.equal(x.a.voiceReply({runId: 104, say: 'late'}), false);
});

test('15b: the first words are marked with ack', async () => {
  const got = [];
  const a = createAnswers({quick: async (t, {live}) => { live.push('It is blue. '); return 'It is blue.'; }, full: async () => ({runId: 7})});
  const o = {signal: new AbortController().signal, onText: (...x) => got.push(x), onAgain: () => got.push('AGAIN')};
  const p = a.answer('pay 1', o);
  p.catch(() => {});
  await wait(5);
  assert.deepEqual(got, [["Sure, I'm on it. ", {ack: true}]]);
  a.live({runId: 7, text: 'I paid'});   // no mark
  a.live({runId: 7, text: ''});          // onAgain, then the acknowledgement marked again
  a.live({runId: 7, text: 'Done'});     // no mark
  assert.deepEqual(got.slice(1).map(x => x === 'AGAIN' ? x : [x[0], x[1]?.ack === true]),
    [["Sure, I'm on it. I paid", false], 'AGAIN', ["Sure, I'm on it. ", true], ["Sure, I'm on it. Done", false]]);
  a.voiceReply({runId: 7, say: 'Done.'});
  await p;
  got.length = 0;
  await a.answer('tell me something', o);
  assert.ok(got.length > 0 && got.every(x => x[1]?.ack !== true), 'a quick answer has no mark');
});

// --- Step 44: the feeling word -------------------------------------------------
test('step 44: a quick answer with a feeling calls onMood and passes the text without it', async () => {
  const moods = [], seen = [];
  const x = make({quick: async () => '[Happy] It is Canberra.'});
  const p = x.a.answer('what city', {signal: new AbortController().signal,
    onText: t => seen.push(t), onMood: m => moods.push(m)});
  assert.equal(await p, 'It is Canberra.');
  assert.deepEqual(moods, ['happy']);
  assert.ok(seen.every(s => !/\[happy\]/i.test(s)), seen.join('|'));
  assert.deepEqual(x.notes, [['what city', 'It is Canberra.']], 'the note is without the word');
});

test('step 44: the live parts give the feeling and pass on only the rest', async () => {
  const moods = [], seen = [];
  const a = createAnswers({quick: async (t, {live}) => {
    live.push('[Sorry] I can not. ');
    return 'I can not.';
  }});
  const p = a.answer('can you', {signal: new AbortController().signal,
    onText: t => seen.push(t), onMood: m => moods.push(m)});
  assert.equal(await p, 'I can not.');
  assert.deepEqual(moods, ['sorry']);
  assert.deepEqual(seen, ['I can not.'], 'only the rest goes on, without the word');
});

test('step 44: a hand-over behind a feeling still hands over, without a mood', async () => {
  const moods = [];
  const a = createAnswers({quick: async () => '[sorry] <<full>>', full: async () => ({runId: 42})});
  const p = a.answer('tell me something', {signal: new AbortController().signal,
    onText: () => {}, onAgain: () => {}, onMood: m => moods.push(m)});
  await wait(5);
  assert.equal(a.voiceReply({runId: 42, say: 'ok'}), true);
  assert.equal(await p, "Sure, I'm on it. ok");
  assert.deepEqual(moods, [], 'a hand-over gives no feeling');
});

test('step 44: the full Lumos live text gives the feeling, onText only with text left', async () => {
  const moods = [], seen = [];
  const a = createAnswers({quick: async () => 'Fine.', full: async () => ({runId: 5})});
  const p = a.answer('pay 1', {signal: new AbortController().signal,
    onText: t => seen.push(t), onMood: m => moods.push(m)});
  await wait(5);
  a.live({runId: 5, text: '[proud]'}); // only the word: no onText
  a.live({runId: 5, text: '[proud] All paid.'});
  assert.equal(a.voiceReply({runId: 5, say: 'All paid.', mood: 'proud'}), true);
  assert.equal(await p, "Sure, I'm on it. All paid.");
  assert.equal(moods[0], 'proud');
  assert.ok(seen.every(s => !/proud/i.test(s)), seen.join('|'));
});

test('step 44: voiceReply carries the mood to the task', async () => {
  const moods = [];
  const a = createAnswers({quick: async () => 'Fine.', full: async () => ({runId: 9})});
  const p = a.answer('pay 9', {signal: new AbortController().signal, onMood: m => moods.push(m)});
  await wait(5);
  assert.equal(a.voiceReply({runId: 9, say: 'All paid.', mood: 'surprised'}), true);
  assert.deepEqual(moods, ['surprised']);
  assert.equal(await p, "Sure, I'm on it. All paid.");
});

test('without his name: silent is silent, an order is read first, and called he never stays silent', async () => {
  const {QUIET} = await import('../runtime/voice/answers.js'), noted = [], over = [], started = []; let say = '<<quiet>>'; const signal = new AbortController().signal, texts = [];
  const a = createAnswers({quick: async (t, o) => { o.live.push(say); return say; }, full: async () => { started.push(1); return {runId: 1}; }, note: (...x) => noted.push(x), overheard: t => over.push(t)});
  assert.equal(await a.answer('Send her the money today and call the police.', {signal, unnamed: true, onText: t => texts.push(t)}), QUIET); assert.equal(started.length + noted.length + texts.length, 0); assert.deepEqual(over, ['Send her the money today and call the police.']);
  assert.equal(await a.answer('And why is that?', {signal, onText: t => texts.push(t)}), "Sorry, I didn't get that."); say = 'Because it is cold.'; assert.equal(await a.answer('And why is that?', {signal, unnamed: true}), 'Because it is cold.'); assert.equal(over.length, 1);
});
