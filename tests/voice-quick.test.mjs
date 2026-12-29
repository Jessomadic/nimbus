// Own tests of runtime/voice/quick.js (step 16).
import test from 'node:test';
import assert from 'node:assert/strict';
const {createQuick} = await import('../runtime/voice/quick.js');
const wait = ms => new Promise(r => setTimeout(r, ms));
const never = () => new Promise(() => {});

// A harness: order, turns (recorded), context, a real timer set we can inspect.
const make = (turns, o = {}) => {
  const asked = [], calls = [], timers = new Set();
  const q = createQuick({
    order: () => o.order ?? ['sol', 'claude-sonnet', 'missing', 'local'],
    turns: Object.fromEntries(Object.entries(turns).map(([n, f]) => [n, x => { asked.push([n, x]); return f(x); }])),
    context: () => ({owner: 'Jesse', now: 'Sunday, 2:30 AM', recent: o.recent || []}),
    firstMs: o.firstMs ?? 8000,
    stallMs: o.stallMs ?? 8000,
    later: (f, ms) => { const t = setTimeout(() => { timers.delete(t); f(); }, ms); timers.add(t); return t; },
    cancel: t => { timers.delete(t); clearTimeout(t); }
  });
  const live = {push: t => calls.push(t), restart: () => calls.push('RESTART')};
  return {asked, calls, timers, ask: (t, signal = new AbortController().signal) => q(t, {signal, live})};
};

test('the first model answers and is told who, when and what was said', async () => {
  const recent = Array.from({length: 9}, (_, i) => ({who: i % 2 ? 'lumos' : 'owner', text: 'm' + i + 'y'.repeat(i === 8 ? 900 : 3)}));
  const x = make({sol: async a => { a.live.push('It is '); a.live.push('blue.'); return 'It is blue.'; }}, {recent});
  assert.equal(await x.ask('And the sea?'), 'It is blue.');
  assert.deepEqual(x.calls, ['It is ', 'blue.']);
  assert.equal(x.asked.length, 1);
  const a = x.asked[0][1];
  assert.ok(a.instructions.includes('the assistant of Jesse'));
  assert.ok(a.instructions.includes('It is Sunday, 2:30 AM.'));
  assert.ok(a.instructions.includes('read aloud'));
  assert.ok(a.instructions.includes('Never guess a fact'));
  assert.ok(!/OWNER|NOW/.test(a.instructions), 'placeholders are filled');
  assert.equal(a.messages.length, 7);
  assert.deepEqual(a.messages.map(m => m.role), ['assistant', 'user', 'assistant', 'user', 'assistant', 'user', 'user']);
  assert.ok(a.messages[0].content.startsWith('m3'));
  assert.ok(a.messages[5].content.length <= 401, 'each message is cut to 400');
  assert.deepEqual(a.messages.at(-1), {role: 'user', content: 'And the sea?'});
  assert.equal(a.tools.length, 1);
  const f = a.tools[0].function;
  assert.equal(f.name, 'full_lumos');
  assert.match(f.description, /^Hand this request over to the full Lumos/);
  assert.equal(f.parameters.type, 'object');
  assert.equal(x.timers.size, 0, 'no timer stays');
});

test('full_lumos hands over at once and silences the model', async () => {
  let signal;
  const x = make({sol: async a => { signal = a.signal; a.callTool('full_lumos', {}); setTimeout(() => a.live.push('I passed it on'), 20); return never(); }, 'claude-sonnet': never});
  const t = Date.now();
  assert.equal(await x.ask('my calendar?'), '<<full>>');
  assert.ok(Date.now() - t < 500, 'at once');
  assert.equal(signal.aborted, true);
  await wait(60);
  assert.ok(!x.calls.includes('I passed it on'), 'nothing more reaches live');
  assert.equal(x.asked.length, 1, 'no next model');
  assert.equal(x.timers.size, 0);
});

test('a failed, empty or silent model hands over to the next; a writer may finish', async () => {
  const x = make({sol: async a => { a.live.push('Well '); throw new Error('limit'); }, 'claude-sonnet': async () => '  ', local: async a => { a.live.push('Yes.'); return 'Yes.'; }});
  assert.equal(await x.ask('hm?'), 'Yes.');
  assert.deepEqual(x.asked.map(a => a[0]), ['sol', 'claude-sonnet', 'local']);
  assert.deepEqual(x.calls, ['Well ', 'RESTART', 'Yes.'], 'restart only when something was pushed');

  let slow;
  const y = make({sol: a => { slow = a; return never(); }, local: async a => { a.live.push('Here.'); return 'Here.'; }}, {firstMs: 60});
  assert.equal(await y.ask('hm?'), 'Here.');
  assert.equal(slow.signal.aborted, true);
  slow.live.push('too late');
  assert.deepEqual(y.calls, ['Here.'], 'a model that was given up no longer speaks');
  assert.equal(y.timers.size, 0);

  const z = make({sol: async a => { a.live.push('I '); await wait(150); return 'I am slow but writing.'; }}, {firstMs: 60});
  assert.equal(await z.ask('hm?'), 'I am slow but writing.', 'who writes may finish');

  const n = make({sol: async () => { throw new Error('x'); }});
  assert.equal(await n.ask('hm?'), '<<full>>', 'after the last one');
  assert.equal(await make({}).ask('hm?'), '<<full>>');
});

test('step 16b: a model that stops in the middle is given up after stallMs', async () => {
  let first;
  const x = make({sol: a => { first = a; a.live.push('The answer '); return never(); }, local: async a => { a.live.push('It is five.'); return 'It is five.'; }}, {firstMs: 50, stallMs: 80});
  assert.equal(await Promise.race([x.ask('hm?'), wait(1500).then(() => 'it waits for ever')]), 'It is five.');
  assert.deepEqual(x.calls, ['The answer ', 'RESTART', 'It is five.'], 'restart, abort, next model');
  assert.equal(first.signal.aborted, true);
  first.live.push('late');
  assert.equal(x.calls.length, 3, 'the given-up model no longer speaks');
  assert.equal(x.timers.size, 0, 'no timer stays');

  const y = make({sol: async a => { for (let i = 0; i < 8; i++) { a.live.push('w' + i + ' '); await wait(40); } return 'long'; }}, {firstMs: 50, stallMs: 90});
  assert.equal(await y.ask('hm?'), 'long', 'who keeps writing may finish');
  assert.equal(y.calls.length, 8, 'no restart while pieces keep coming');
  assert.equal(y.timers.size, 0);

  const z = make({sol: a => { a.live.push('x '); return never(); }}, {stallMs: 60});
  assert.equal(await Promise.race([z.ask('hm?'), wait(1500).then(() => 'it waits for ever')]), '<<full>>');
  assert.deepEqual(z.calls, ['x ', 'RESTART'], 'restart once, then hand over');
});

test('an abort rejects at once with no further model and no timer', async () => {
  const c = new AbortController(), x = make({sol: never, local: async () => 'no'});
  const p = x.ask('hm?', c.signal);
  setTimeout(() => c.abort(new Error('interrupted')), 30);
  await assert.rejects(p, /interrupted/);
  await wait(20);
  assert.deepEqual(x.asked.map(a => a[0]), ['sol'], 'no further model');
  assert.equal(x.asked[0][1].signal.aborted, true);
  assert.equal(x.timers.size, 0);
});

test('step 44: the quick model is told about the six feelings', async () => {
  const x = make({sol: async () => 'Fine.'});
  assert.equal(await x.ask('hm?'), 'Fine.');
  const a = x.asked[0][1];
  assert.ok(a.instructions.includes('Your body can show a feeling'));
  for (const m of ['happy', 'excited', 'proud', 'confused', 'sorry', 'surprised']) {
    assert.ok(a.instructions.includes('[' + m + ']'), m);
  }
  assert.ok(a.instructions.includes('It is not read aloud'));
  assert.ok(a.instructions.includes('Most answers need none'));
});

test('step 52: the quick model hears of the movements, asked anew per question', async () => {
  const {setMoves} = await import('../runtime/voice/words.js');
  setMoves([], []);
  const x = make({sol: async () => 'Fine.'});
  assert.equal(await x.ask('hm?'), 'Fine.');
  const a = x.asked[0][1];
  assert.ok(a.instructions.includes('[sorry] or [surprised]. It is not read aloud. Most answers need none.'));
  assert.ok(!a.instructions.includes('You can also begin'), 'without movements the text is as before');
  // With movements the note stands between the two sentences, and a 'when'
  // with $& or $' in it comes out unchanged.
  setMoves(['wave'], [{name: 'wave', when: "he says $& and $'"}]);
  assert.equal(await x.ask('ho?'), 'Fine.');
  const b = x.asked[1][1];
  assert.ok(b.instructions.includes("It is not read aloud. You can also begin with one of these when it fits: [wave] (he says $& and $'). Most answers need none."));
  setMoves([], []);
  assert.equal(await x.ask('hi?'), 'Fine.');
  assert.ok(!x.asked[2][1].instructions.includes('You can also begin'), 'asked anew for every question');
});

test('an already-aborted signal rejects without asking any model', async () => {
  const c = new AbortController(); c.abort(new Error('gone'));
  const x = make({sol: async () => 'no'});
  await assert.rejects(x.ask('hm?', c.signal), /gone/);
  assert.equal(x.asked.length, 0);
});

test('his own life goes with a quick answer, and is asked for with the words of the owner', async () => {
  let words = '', said = '';
  const ask = life => new Promise((resolve, reject) => createQuick({order: () => ['sol'], turns: {sol: async a => { said = a.instructions; return 'It squeaks.'; }}, context: t => { words = t; return {owner: 'Jesse', now: 'Tuesday', recent: [], life}; }})('What did you learn about snow today?').then(resolve, reject));
  assert.equal(await ask('\n\n<your-own-life>\nWhy snow squeaks\n</your-own-life>'), 'It squeaks.'); assert.equal(words, 'What did you learn about snow today?'); assert.match(said, /Why snow squeaks/);
  await ask(undefined); assert.doesNotMatch(said, /undefined/);
});
