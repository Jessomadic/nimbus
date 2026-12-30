// Tests of step 13: one conversation, from the wake word to the answer.
import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {createSession} from '../runtime/voice/session.js';

const settle = async () => { for (let i = 0; i < 40; i++) await new Promise(r => setImmediate(r)); };
const clock = () => {
  let at = 0, id = 0;
  const timers = new Map();
  return {
    now: () => at,
    later: (f, ms) => { timers.set(++id, {f, at: at + Math.max(0, ms || 0)}); return id; },
    cancel: n => timers.delete(n),
    timers,
    async go(ms) {
      const end = at + ms;
      for (;;) {
        await settle();
        const n = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
        if (!n) break;
        at = Math.max(at, n[1].at);
        timers.delete(n[0]);
        n[1].f();
      }
      at = end;
      await settle();
    },
  };
};
const LOUD = Buffer.from([1]), QUIET = Buffer.from([0]);
const DEFAULT = async (t, o) => { o.onText('One. Two '); return 'One. Two three.'; };

function setup(o = {}) {
  const c = clock(), sent = [], spoken = [], asked = [], heard = [];
  const conn = new EventEmitter();
  conn.screen = {settings: {followUp: true, ...o.settings}};
  conn.send = m => sent.push(m);
  conn.sound = () => {};
  const texts = [...(o.texts || [])];
  const s = createSession({
    ...(o.soundOf ? {soundOf: o.soundOf} : {}),
    connection: conn,
    hear: o.hearThrows ? () => { throw new Error('no service'); }
      : async b => { heard.push(b.length); const t = texts.shift(); if (t instanceof Error) throw t; return typeof t === 'function' ? t() : t ?? ''; },
    speak: async t => { spoken.push(t); return Buffer.alloc(24 * 2 * 120, 1); },
    answer: (t, a) => { asked.push({t, a}); return (o.answer || DEFAULT)(t, a); },
    now: c.now, later: c.later, cancel: c.cancel,
    shows: o.shows, // step 52: which words the screen can show
    wake: o.wake, // step 46: the second check of the word
    wakeOver: o.wakeOver,
    onListen: o.onListen,
    codec: {
      // Step 13c: byte 2 is a quiet voice (500), any other nonzero byte is loud (6000).
      decode: p => { const x = new Int16Array(960); const v = p[0] === 2 ? 500 : 6000; if (p[0]) for (let i = 0; i < 960; i++) x[i] = i % 2 ? v : -v; return x; },
      encode: () => Buffer.from([1]),
    },
  });
  const msg = m => conn.emit('message', m);
  const say = async (loud = 10) => {
    for (let i = 0; i < 4; i++) conn.emit('sound', QUIET);
    for (let i = 0; i < loud; i++) conn.emit('sound', LOUD);
    for (let i = 0; i < 14; i++) conn.emit('sound', QUIET);
    await settle();
  };
  const states = () => sent.filter(m => m.type === 'llm').map(m => m.emotion);
  return {c, s, conn, sent, spoken, asked, heard, msg, say, states};
}
const wake = {type: 'listen', state: 'detect'}, tap = {type: 'listen', state: 'start'};

test('listening on by himself he may stay silent; called or tapped he always answers', async () => {
  const {QUIET: SILENCE} = await import('../runtime/voice/answers.js'), x = setup({texts: ['Lumos, tell me about snow', 'You and Rosalind. Oh Quentin.', 'Lumos, and ice?'], answer: async (t, o) => { if (/Quentin/.test(t)) return SILENCE; o.onText('One. '); return 'One.'; }});
  x.msg(wake); await x.say(); await x.c.go?.(4000); for (let i = 0; i < 200 && x.s.state() !== 'listening'; i++) { x.c.tick?.(60); await settle(); } assert.equal(x.asked[0].a.unnamed, false);
  assert.equal(x.s.state(), 'listening', 'he listens on'); const before = x.spoken.length; await x.say(); await settle(); assert.equal(x.asked[1].a.unnamed, true); assert.equal(x.s.state(), 'idle'); assert.equal(x.spoken.length, before, 'not a word');
});

test('a question from beginning to end, with the states in order', async () => {
  const x = setup({texts: ["Lumos, what's the weather?"]});
  assert.equal(x.s.state(), 'idle', 'it begins with idle');
  x.msg(wake);
  assert.equal(x.s.state(), 'listening');
  await x.say();
  assert.deepEqual(x.asked.map(a => a.t), ["what's the weather?"]);
  assert.ok(x.heard[0] >= 960 * 2 * 18, 'all pieces are heard');
  assert.deepEqual(x.sent.find(m => m.type === 'stt'), {type: 'stt', text: "what's the weather?"});
  assert.equal(x.s.state(), 'talking');
  await x.c.go(3000);
  assert.deepEqual(x.spoken, ['One.', 'Two three.']);
  assert.deepEqual(x.states(), ['listening', 'thinking', 'talking', 'listening']);
  // Step 13c: the new listening waits for sound. When no packet comes at all
  // it ends after 8 s like after 'nothing', and then no timer stays.
  await x.c.go(9000);
  assert.equal(x.s.state(), 'idle', 'no sound comes: the listening ends');
  assert.equal(x.c.timers.size, 0, 'no timer stays');
});

test('a false alarm ends silently', async () => {
  const x = setup({texts: ['The lamp is broken.']});
  x.msg(wake);
  await x.say();
  assert.deepEqual([x.asked, x.spoken], [[], []]);
  assert.deepEqual(x.states(), ['listening', 'thinking', 'idle']);
  assert.equal(x.sent.some(m => m.type === 'stt' || m.type === 'tts'), false);
});

test('the name after other words counts only with the word check (step 11b)', async () => {
  // With the word check the screen's 1.5 s before the name may stand in front.
  const x = setup({texts: ["I told him. Lumos, what's the weather?"], settings: {followUp: false}});
  x.msg(wake);
  await x.say();
  assert.equal(x.asked[0]?.t, "what's the weather?");
  // Without the word check (a tap) nothing is cut: the whole text is asked.
  const y = setup({texts: ['I told Lumos about it'], settings: {followUp: false}});
  y.msg(tap);
  await y.say();
  assert.equal(y.asked[0]?.t, 'I told Lumos about it');
  // A name too far behind is still a false alarm with the word check.
  const z = setup({texts: ['one two three four five six seven eight Lumos hi']});
  z.msg(wake);
  await z.say();
  assert.deepEqual([z.asked, z.spoken], [[], []]);
  assert.deepEqual(z.states(), ['listening', 'thinking', 'idle']);
});

test('only his name: Yes?, then the request', async () => {
  const x = setup({texts: ['Lumos.', 'what time is it'], settings: {followUp: false}});
  x.msg(wake);
  await x.say();
  await x.c.go(2000);
  assert.deepEqual(x.spoken, ['Yes?']);
  assert.equal(x.s.state(), 'listening');
  await x.say();
  assert.equal(x.asked[0].t, 'what time is it');
  await x.c.go(3000);
  assert.equal(x.s.state(), 'idle', 'without followUp it ends after the answer');
});

test('a tap needs no word; stop evaluates at once; mishearings are repaired', async () => {
  const x = setup({texts: ['what do I owe a firm this month']});
  x.msg(tap);
  assert.equal(x.s.state(), 'listening');
  for (let i = 0; i < 6; i++) x.conn.emit('sound', LOUD);
  x.msg({type: 'listen', state: 'stop'});
  await settle();
  assert.equal(x.asked[0].t, 'what do I owe Affirm this month');
});

test('stop and thanks end it without a word', async () => {
  for (const t of ['Lumos, stop.', 'Lumos, never mind', 'Lumos thank you']) {
    const x = setup({texts: [t]});
    x.msg(wake);
    await x.say();
    assert.equal(x.s.state(), 'idle', t);
    assert.deepEqual([x.asked, x.spoken], [[], []], t);
  }
});

test('interrupted while he talks, and while he thinks', async () => {
  const x = setup({
    texts: ['Lumos, tell me a story', 'Lumos, the weather'],
    answer: async (t, a) => { a.onText('Once upon a time. '); return t.includes('story') ? new Promise(() => {}) : 'Sunny.'; },
  });
  x.msg(wake);
  await x.say();
  await x.c.go(100);
  assert.equal(x.s.state(), 'talking');
  x.msg({type: 'abort'});
  await settle();
  assert.equal(x.s.state(), 'idle');
  assert.equal(x.asked[0].a.signal.aborted, true);
  assert.equal(x.asked[0].a.signal.reason.code, 'interrupted');
  const n = x.spoken.length;
  x.asked[0].a.onText('Once upon a time. It was blue. ');
  await x.c.go(3000);
  assert.equal(x.spoken.length, n, 'nothing more is played');
  assert.equal(x.s.state(), 'idle');
});

test('the screen goes away', async () => {
  const x = setup({texts: ['Lumos, long one'], answer: () => new Promise(() => {})});
  x.msg(wake);
  await x.say();
  x.conn.emit('close');
  await settle();
  assert.equal(x.asked[0].a.signal.reason.code, 'gone');
  assert.equal(x.c.timers.size, 0);
});

test('text that is taken back is not spoken', async () => {
  const x = setup({texts: ['Lumos, hi'], answer: async (t, a) => { a.onText('I look that'); a.onAgain(); a.onText('Here it is. '); return 'Here it is.'; }});
  x.msg(wake);
  await x.say();
  await x.c.go(2000);
  assert.deepEqual(x.spoken, ['Here it is.']);
});

test('a long wait: a word after 12 s, the phone after 45 s', async () => {
  const x = setup({texts: ['Lumos, plan my trip'], answer: () => new Promise(() => {})});
  x.msg(wake);
  await x.say();
  await x.c.go(11900);
  assert.deepEqual(x.spoken, []);
  await x.c.go(200);
  assert.deepEqual(x.spoken, ["I'm still working on it."]);
  await x.c.go(20000);
  assert.equal(x.spoken.length, 1, 'the word is said once');
  assert.equal(x.asked[0].a.signal.aborted, false);
  await x.c.go(13000);
  assert.equal(x.asked[0].a.signal.reason?.code, 'later');
  assert.equal(x.spoken[1], "This takes longer. I'll send it to your phone.");
  await x.c.go(3000);
  assert.equal(x.s.state(), 'idle');
  assert.equal(x.c.timers.size, 0);
});

test('something fails', async () => {
  const x = setup({texts: ['Lumos, hi'], answer: async () => { throw new Error('model broke'); }});
  x.msg(wake);
  await x.say();
  await x.c.go(3000);
  assert.deepEqual(x.spoken, ['Something went wrong. Please try again.']);
  assert.equal(x.s.state(), 'idle');
  const y = setup({texts: [new Error('no service')]});
  y.msg(wake);
  await y.say();
  await y.c.go(3000);
  assert.deepEqual(y.spoken, ['Something went wrong. Please try again.']);
  assert.equal(y.s.state(), 'idle');
});

test('step 20: the text is made during the pause and used at the end', async () => {
  const x = setup({texts: ['Lumos, hello there']});
  x.msg(wake);
  for (let i = 0; i < 4; i++) x.conn.emit('sound', QUIET);
  for (let i = 0; i < 10; i++) x.conn.emit('sound', LOUD);
  for (let i = 0; i < 7; i++) x.conn.emit('sound', QUIET);
  await settle();
  assert.equal(x.heard.length, 1, 'hear is called at the pause');
  assert.ok(x.heard[0] >= 960 * 2 * 18, 'with everything so far');
  assert.equal(x.s.state(), 'listening');
  for (let i = 0; i < 8; i++) x.conn.emit('sound', QUIET);
  await settle();
  assert.deepEqual(x.asked.map(a => a.t), ['hello there']);
  assert.equal(x.heard.length, 1, 'not heard twice');
  x.s.stop();
});

test('step 20: he goes on after a pause', async () => {
  const x = setup({texts: ['Lumos, look at', 'Lumos, look at the light']});
  x.msg(wake);
  for (let i = 0; i < 4; i++) x.conn.emit('sound', QUIET);
  for (let i = 0; i < 8; i++) x.conn.emit('sound', LOUD);
  for (let i = 0; i < 7; i++) x.conn.emit('sound', QUIET);
  await settle();
  assert.equal(x.heard.length, 1);
  for (let i = 0; i < 8; i++) x.conn.emit('sound', LOUD);
  for (let i = 0; i < 14; i++) x.conn.emit('sound', QUIET);
  await settle();
  assert.deepEqual(x.asked.map(a => a.t), ['look at the light'], 'the first, unfinished text must not be used');
  assert.equal(x.heard.length, 2);
  assert.ok(x.heard[1] > x.heard[0] + 960 * 2 * 10, 'the second hear has everything');
  x.s.stop();
});

test('step 20: errors and interruptions', async () => {
  const x = setup({texts: [new Error('no service')]});
  x.msg(wake);
  for (let i = 0; i < 4; i++) x.conn.emit('sound', QUIET);
  for (let i = 0; i < 8; i++) x.conn.emit('sound', LOUD);
  for (let i = 0; i < 7; i++) x.conn.emit('sound', QUIET);
  await settle();
  assert.deepEqual(x.spoken, [], 'the error of the pause is ignored for now');
  for (let i = 0; i < 8; i++) x.conn.emit('sound', QUIET);
  await x.c.go(3000);
  assert.deepEqual(x.spoken, ['Something went wrong. Please try again.'], 'the error counts at the end');
  x.s.stop();

  const y = setup({texts: ['Lumos, old one', 'Lumos, new one']});
  y.msg(wake);
  for (let i = 0; i < 4; i++) y.conn.emit('sound', QUIET);
  for (let i = 0; i < 8; i++) y.conn.emit('sound', LOUD);
  for (let i = 0; i < 7; i++) y.conn.emit('sound', QUIET);
  await settle();
  y.msg(wake); // a new listening forgets the made text
  for (let i = 0; i < 4; i++) y.conn.emit('sound', QUIET);
  for (let i = 0; i < 8; i++) y.conn.emit('sound', LOUD);
  for (let i = 0; i < 14; i++) y.conn.emit('sound', QUIET);
  await settle();
  assert.deepEqual(y.asked.map(a => a.t), ['new one']);
  y.s.stop();

  const z = setup({texts: ['Lumos, at once']});
  z.msg(wake);
  for (let i = 0; i < 3; i++) z.conn.emit('sound', QUIET);
  for (let i = 0; i < 8; i++) z.conn.emit('sound', LOUD);
  z.msg({type: 'listen', state: 'stop'});
  await settle();
  assert.deepEqual(z.asked.map(a => a.t), ['at once'], 'without a pause it is heard as before');
  z.s.stop();
});

// Step 13b: one player for everything he says to a question.

test('step 13b: the waiting word comes from the answer player, the answer follows', async () => {
  let give;
  const x = setup({texts: ['Lumos, plan it'], settings: {followUp: false},
    answer: () => new Promise(r => { give = r; })});
  x.msg(wake);
  await x.say();
  await x.c.go(12100);
  assert.deepEqual(x.spoken, ["I'm still working on it."]);
  give('It is planned.');
  await x.c.go(3000);
  assert.deepEqual(x.spoken, ["I'm still working on it.", 'It is planned.'], 'the answer follows the word');
  const starts = x.sent.filter(m => m.type === 'tts' && m.state === 'start').length;
  const stops = x.sent.filter(m => m.type === 'tts' && m.state === 'stop').length;
  assert.deepEqual([starts, stops], [1, 1], 'one start and one stop for the whole answer');
  assert.equal(x.s.state(), 'idle');
  assert.equal(x.c.timers.size, 0);
});

test('step 13b: marked first words are no answer, the hints still come', async () => {
  const x = setup({texts: ['Lumos, check it'], settings: {followUp: false},
    answer: (t, a) => { a.onText('One moment. ', {ack: true}); return new Promise(() => {}); }});
  x.msg(wake);
  await x.say();
  await x.c.go(1500);
  assert.deepEqual(x.spoken, ['One moment.'], 'the marked words are spoken');
  await x.c.go(10600);
  assert.deepEqual(x.spoken, ['One moment.', "I'm still working on it."], 'the hint comes although words were spoken');
  await x.c.go(20000);
  assert.equal(x.spoken.length, 2, 'the hint is said once');
  await x.c.go(13000);
  assert.equal(x.asked[0].a.signal.reason?.code, 'later');
  assert.equal(x.spoken[2], "This takes longer. I'll send it to your phone.");
  await x.c.go(4000);
  assert.equal(x.s.state(), 'idle');
  assert.equal(x.c.timers.size, 0);

  const y = setup({texts: ['Lumos, check it'], settings: {followUp: false},
    answer: async (t, a) => { a.onText('One moment. ', {ack: true}); a.onText('One moment. Done. '); return 'One moment. Done.'; }});
  y.msg(wake);
  await y.say();
  await y.c.go(20000);
  assert.ok(!y.spoken.includes("I'm still working on it."), 'the unmarked text counts as given');
  assert.equal(y.s.state(), 'idle');
  assert.equal(y.c.timers.size, 0);
});

test('step 13b: he looks thoughtful while nothing is heard', async () => {
  const x = setup({texts: ['Lumos, check it'], settings: {followUp: false},
    answer: (t, a) => { a.onText('One moment. ', {ack: true}); return new Promise(() => {}); }});
  x.msg(wake);
  await x.say();
  await x.c.go(1500);
  assert.equal(x.s.state(), 'thinking', 'nothing is heard while the answer runs on');
  await x.c.go(10600);
  assert.equal(x.s.state(), 'talking', 'the waiting word is spoken');
  await x.c.go(2000);
  assert.equal(x.s.state(), 'thinking', 'and thoughtful again after it');
  assert.deepEqual(x.states(), ['listening', 'thinking', 'talking', 'thinking', 'talking', 'thinking']);
  x.s.stop();
  assert.equal(x.s.state(), 'idle');
  assert.equal(x.c.timers.size, 0);
});

// Step 13c: no endless listening, and errors stay inside.
test('step 13c: listening without any sound ends', async () => {
  for (const first of [wake, tap]) {
    const x = setup({});
    x.msg(first);
    await x.c.go(7900);
    assert.equal(x.s.state(), 'listening');
    await x.c.go(200);
    assert.equal(x.s.state(), 'idle', 'it would listen for ever');
    assert.equal(x.c.timers.size, 0, 'no timer stays');
    assert.equal(x.heard.length, 0);
  }
  // Every packet sets the time anew; abort, close and stop cancel the timer.
  const y = setup({});
  y.msg(tap);
  for (let i = 0; i < 3; i++) {
    await y.c.go(7000);
    if (i < 2) y.conn.emit('sound', QUIET);
  }
  assert.equal(y.s.state(), 'listening', 'every packet sets the time anew');
  y.msg({type: 'abort'});
  await settle();
  assert.equal(y.c.timers.size, 0, 'an interruption cancels it');
  y.msg(tap);
  await y.c.go(100);
  y.conn.emit('close');
  await settle();
  assert.equal(y.c.timers.size, 0, 'the screen going away cancels it');
  y.msg(tap);
  y.s.stop();
  assert.equal(y.c.timers.size, 0, 'stop cancels it');
});

test('step 13c: errors stay inside', async () => {
  const lost = [], on = e => lost.push(e);
  process.on('unhandledRejection', on);
  try {
    // connection.send throws when the stt goes out: the current question
    // says the failed word and goes to idle, like when hear fails.
    const y = setup({texts: ['Lumos, hi']});
    const send = y.conn.send;
    y.conn.send = m => { if (m.type === 'stt') throw new Error('not open'); send(m); };
    y.msg(wake);
    await y.say();
    await y.c.go(5000);
    await settle();
    assert.equal(y.s.state(), 'idle');
    assert.ok(y.spoken.includes('Something went wrong. Please try again.'),
      'the failed word is said');
    assert.deepEqual(lost.map(e => e.message), [], 'nothing leaves the session');
  } finally {
    process.off('unhandledRejection', on);
  }
});

test('step 13c: a quiet continuation after a pause is not lost', async () => {
  const x = setup({texts: ['Lumos, count one', 'Lumos, count one and three'], settings: {followUp: false}});
  x.msg(wake);
  const put = async (p, n) => { for (let i = 0; i < n; i++) { x.conn.emit('sound', p); await settle(); } };
  await put(QUIET, 4);
  await put(LOUD, 10);
  await put(QUIET, 6);
  assert.equal(x.heard.length, 1, 'heard during the pause');
  await put(Buffer.from([2]), 6); // quiet voice: no sample above 900
  await put(QUIET, 14);
  assert.equal(x.asked[0]?.t, 'count one and three', 'only the first part was used');
  assert.equal(x.heard.length, 2, 'the second pause heard the pieces anew');
  assert.ok(x.heard[1] > x.heard[0]);
});

test('step 13c: hear that throws at once during the pause', async () => {
  const lost = [], on = e => lost.push(e);
  process.on('unhandledRejection', on);
  try {
    const x = setup({hearThrows: true});
    x.msg(wake);
    for (const [p, n] of [[QUIET, 4], [LOUD, 10], [QUIET, 14]])
      for (let i = 0; i < n; i++) { x.conn.emit('sound', p); await settle(); }
    await x.c.go(4000);
    assert.deepEqual(x.spoken, ['Something went wrong. Please try again.']);
    assert.equal(x.s.state(), 'idle');
    await settle();
    assert.deepEqual(lost.map(e => e.message), [], 'the rejected premade is taken');
  } finally {
    process.off('unhandledRejection', on);
  }
});

test('step 16b: onListen is called when the state changes to listening, errors ignored', async () => {
  let n = 0;
  const conn = new EventEmitter();
  conn.screen = {settings: {}};
  conn.send = () => {};
  conn.sound = () => {};
  const s = createSession({connection: conn, hear: async () => '', speak: async () => Buffer.alloc(0),
    answer: async () => '', codec: {}, now: () => 0, later: () => 1, cancel: () => {},
    onListen: () => { n++; throw new Error('ignored'); }});
  conn.emit('message', {type: 'listen', state: 'detect'});
  assert.equal(s.state(), 'listening');
  assert.equal(n, 1, 'the change to listening calls onListen');
  conn.emit('message', {type: 'listen', state: 'start'});
  assert.equal(n, 1, 'already listening: no second call');
  conn.emit('message', {type: 'abort'});
  conn.emit('message', {type: 'listen', state: 'start'});
  assert.equal(n, 2, 'listening again after the abort calls it anew');
  s.stop();
  assert.equal(s.state(), 'idle');
});

// Step 38: a listening lasts up to 60 s, and a cut-off request is never asked.
const shout = (x, loud) => {
  for (let i = 0; i < 4; i++) x.conn.emit('sound', QUIET);
  for (let i = 0; i < loud; i++) x.conn.emit('sound', LOUD);
};

test('step 38: a long request is heard completely, up to sixty seconds', async () => {
  const x = setup({texts: ['Lumos, read the long sign'], settings: {followUp: false}});
  x.msg(wake);
  shout(x, 950); // 57 s of voice, less than the 60 s limit
  for (let i = 0; i < 14; i++) x.conn.emit('sound', QUIET); // then quiet: the end
  await settle();
  assert.equal(x.asked.length, 1, 'the long request is asked');
  assert.equal(x.asked[0].t, 'read the long sign');
  assert.ok(x.heard[0] >= 950 * 1920, 'only ' + x.heard[0] + ' bytes were heard');
  await x.c.go(3000);
  assert.equal(x.s.state(), 'idle');
  x.s.stop();
});

test('step 38: cut off with his name, the request is not asked and too long is said', async () => {
  const x = setup({texts: ['Lumos, pay all my due payments'], settings: {followUp: false}});
  x.msg(wake);
  shout(x, 1000); // 60 s of voice: mostMs ends it while he still speaks
  await settle();
  assert.deepEqual(x.asked, [], 'a cut-off request is carried out');
  await x.c.go(3000);
  assert.deepEqual(x.spoken, ['That was too long for me. Please say it in shorter pieces.']);
  assert.equal(x.s.state(), 'idle');
  x.s.stop();
});

test('step 38: cut off is the television without his name, and a false alarm with', async () => {
  // Without the word check: idle at once, no word, nothing heard.
  const x = setup({texts: ['Lumos, pay all my due payments']});
  x.msg(tap);
  shout(x, 1000);
  await settle();
  assert.deepEqual([x.asked, x.spoken, x.heard], [[], [], []], 'the television is answered');
  assert.equal(x.s.state(), 'idle');
  x.s.stop();
  // With the word check but no name in it: idle like every false alarm.
  const y = setup({texts: ['and now the weather']});
  y.msg(wake);
  shout(y, 1000);
  await settle();
  assert.deepEqual([y.asked, y.spoken], [[], []]);
  assert.equal(y.s.state(), 'idle');
  y.s.stop();
});

// Step 39: an order is over only after a longer quiet; a question goes on at once.
const put = async (x, p, n) => {
  for (let i = 0; i < n; i++) { x.conn.emit('sound', p); await settle(); await x.c.go(60); }
};

test('step 39: a thinking pause does not cut an order; spoken on is heard again', async () => {
  const x = setup({texts: ['Lumos, pay all my due payments', 'Lumos, pay all my due payments except the couch loan'],
    settings: {followUp: false}});
  x.msg(wake);
  await put(x, QUIET, 4); await put(x, LOUD, 10); await put(x, QUIET, 16);
  assert.deepEqual(x.asked, [], 'the first half is carried out');
  assert.equal(x.s.state(), 'thinking');
  await put(x, LOUD, 10); await put(x, QUIET, 40);
  assert.deepEqual(x.asked.map(a => a.t), ['pay all my due payments except the couch loan']);
  assert.equal(x.heard.length, 2);
  assert.ok(x.heard[1] > x.heard[0] + 9 * 1920, 'all pieces are heard again');
  x.s.stop();
  assert.equal(x.c.timers.size, 0);
});

test('step 39: an order without more words is heard once and asked after the quiet', async () => {
  const x = setup({texts: ['Lumos, pay 1'], settings: {followUp: false}});
  x.msg(wake);
  await put(x, QUIET, 4); await put(x, LOUD, 10); await put(x, QUIET, 24);
  assert.deepEqual(x.asked, [], 'too early');
  await put(x, QUIET, 5);
  assert.deepEqual(x.asked.map(a => a.t), ['pay 1']);
  assert.equal(x.heard.length, 1, 'the text that is there is used');
  x.s.stop();
  assert.equal(x.c.timers.size, 0);
});

test('step 39: an order when no sound comes any more', async () => {
  const x = setup({texts: ['Lumos, pay 1'], settings: {followUp: false}});
  x.msg(wake);
  await put(x, QUIET, 4); await put(x, LOUD, 10); await put(x, QUIET, 12);
  await x.c.go(700);
  assert.deepEqual(x.asked, [], 'the timer is not yet due');
  await x.c.go(600);
  assert.deepEqual(x.asked.map(a => a.t), ['pay 1'], 'he waits for ever');
  x.s.stop();
  assert.equal(x.c.timers.size, 0);
});

test('step 39: a question is asked at once, without waiting', async () => {
  const x = setup({texts: ['Lumos, how warm is it'], settings: {followUp: false}});
  x.msg(wake);
  await put(x, QUIET, 4); await put(x, LOUD, 10); await put(x, QUIET, 12);
  assert.deepEqual(x.asked.map(a => a.t), ['how warm is it']);
  assert.equal(x.heard.length, 1);
  x.s.stop();
  assert.equal(x.c.timers.size, 0);
});

test('step 39: interrupted while he waits', async () => {
  for (const m of [{type: 'abort'}, wake]) {
    const x = setup({texts: ['Lumos, pay 1'], settings: {followUp: false}});
    x.msg(wake);
    await put(x, QUIET, 4); await put(x, LOUD, 10); await put(x, QUIET, 14);
    x.msg(m);
    await x.c.go(m === wake ? 100 : 5000);
    assert.deepEqual(x.asked, [], 'nothing is asked after the interruption');
    assert.equal(x.s.state(), m === wake ? 'listening' : 'idle');
    if (m !== wake) assert.equal(x.c.timers.size, 0);
    x.s.stop();
    assert.equal(x.c.timers.size, 0, 'a timer is left');
  }
});

test('step 39: a tail cut off says too long and nothing is asked', async () => {
  const x = setup({texts: ['Lumos, pay all my bills', 'Lumos, pay all my bills and so on'],
    settings: {followUp: false}});
  x.msg(wake);
  await put(x, QUIET, 4); await put(x, LOUD, 10); await put(x, QUIET, 14);
  assert.equal(x.s.state(), 'thinking');
  for (let i = 0; i < 50; i++) { await put(x, LOUD, 18); await put(x, QUIET, 4); }
  await x.c.go(3000);
  assert.deepEqual(x.asked, [], 'a request that was cut off is carried out');
  assert.match(x.spoken.join(' '), /too long/i);
  assert.equal(x.s.state(), 'idle');
  x.s.stop();
  assert.equal(x.c.timers.size, 0);
});

test('step 39: writing down fails the second time', async () => {
  const x = setup({texts: ['Lumos, pay 1', new Error('no service')], settings: {followUp: false}});
  x.msg(wake);
  await put(x, QUIET, 4); await put(x, LOUD, 10); await put(x, QUIET, 14);
  await put(x, LOUD, 8); await put(x, QUIET, 34);
  await x.c.go(3000);
  assert.deepEqual(x.asked, []);
  assert.match(x.spoken.join(' '), /went wrong/);
  assert.equal(x.s.state(), 'idle');
  x.s.stop();
  assert.equal(x.c.timers.size, 0);
});

test('spoken on after a noise in the pause: all pieces are heard again', async () => {
  const heard = [], asked = [], conn = new (await import('node:events')).EventEmitter();
  conn.screen = {settings: {}}; conn.send = () => {}; conn.sound = () => {};
  const texts = ['Lumos, pay all', 'Lumos, pay all', 'Lumos, pay all except the loan'];
  const s = createSession({connection: conn, hear: async b => { heard.push(b.length); return texts.shift(); }, speak: async () => Buffer.alloc(0), answer: async t => { asked.push(t); return ''; }, codec: {decode: v => { const a = new Int16Array(960).fill(v > 1 ? 0 : v * 6000); if (v > 1) a[0] = 950; return a; }, encode: () => Buffer.alloc(1)}});
  const put = async (v, n) => { for (let i = 0; i < n; i++) { conn.emit('sound', v); await new Promise(r => setImmediate(r)); } };
  conn.emit('message', {type: 'listen', state: 'detect'});
  await put(0, 5); await put(1, 10); await put(0, 7); await put(2, 1); await put(0, 8); await put(1, 10); await put(0, 40);
  assert.deepEqual(asked, ['pay all except the loan']);
  assert.ok(heard.at(-1) >= 60 * 1920, 'the beginning is missing: ' + heard.map(n => n / 1920));
  s.stop();
});

// --- Step 44: the feeling that fits the answer ---------------------------------
const emos = x => x.sent.filter(m => m.type === 'llm').map(m => m.emotion);

test('step 44: the feeling goes out right after talking, only the first one', async () => {
  const x = setup({texts: ["Lumos, what's the weather?"], answer: async (t, a) => {
    a.onMood('happy');
    a.onMood('excited'); // only the first feeling of a question counts
    return 'One. Two three.';
  }});
  x.msg(wake);
  await x.say();
  await x.c.go(3000);
  const e = emos(x);
  const at = e.indexOf('talking');
  assert.ok(at >= 0, 'he talks');
  assert.equal(e[at + 1], 'happy', 'the feeling follows the talking state');
  assert.equal(e.filter(v => v === 'happy').length, 1);
  assert.equal(e.includes('excited'), false, 'the second feeling is ignored');
  x.s.stop();
});

test('step 52: a word the screen can not show is ignored and does not take the place', async () => {
  const x = setup({texts: ["Lumos, what's the weather?"], shows: n => n === 'happy',
    answer: async (t, a) => {
      a.onMood('wave'); // not on the screen: ignored
      a.onMood('excited'); // still ignored, moodTaken stayed false
      a.onMood('happy'); // shown: this one counts
      return 'One. Two three.';
    }});
  x.msg(wake);
  await x.say();
  await x.c.go(3000);
  const e = emos(x);
  const at = e.indexOf('talking');
  assert.ok(at >= 0, 'he talks');
  assert.equal(e[at + 1], 'happy', 'the shown feeling follows the talking state');
  assert.equal(e.includes('wave'), false);
  assert.equal(e.includes('excited'), false);
  x.s.stop();
});

test('step 52: without a shows option every word is sent, as before', async () => {
  const x = setup({texts: ["Lumos, what's the weather?"], answer: async (t, a) => {
    a.onMood('sorry');
    return 'One. Two three.';
  }});
  x.msg(wake);
  await x.say();
  await x.c.go(3000);
  const e = emos(x);
  assert.equal(e[e.indexOf('talking') + 1], 'sorry', 'the default shows everything');
  x.s.stop();
});

test('step 44: an interruption forgets the waiting feeling', async () => {
  const x = setup({texts: ["Lumos, what's the weather?", 'Lumos, and the sun?'], answer: async (t, a) => {
    if (t === "what's the weather?") { a.onMood('sorry'); return new Promise(() => {}); }
    return 'Sunny.';
  }});
  x.msg(wake);
  await x.say();
  assert.equal(x.asked.length, 1, 'the first question is asked');
  x.msg({type: 'abort'}); // the interruption forgets the waiting feeling
  assert.equal(x.s.state(), 'idle');
  x.msg(wake); // a new question
  await x.say();
  await x.c.go(3000);
  const e = emos(x);
  assert.equal(e.includes('sorry'), false, 'the waiting feeling is forgotten');
  assert.ok(e.includes('talking'), 'the new answer is talked');
  x.s.stop();
});

test('step 44: a failure forgets the waiting feeling', async () => {
  const x = setup({texts: ["Lumos, what's the weather?"], answer: async (t, a) => {
    a.onMood('sorry');
    throw new Error('no');
  }});
  x.msg(wake);
  await x.say();
  await x.c.go(3000);
  assert.equal(emos(x).includes('sorry'), false, 'the failure forgets the feeling');
  assert.match(x.spoken.join(' '), /went wrong/, 'the failure is spoken');
  assert.equal(x.s.state(), 'idle');
  x.s.stop();
});

// Step 46: the conversation waits for the second check of the word.
const fake = () => {
  const all = [], open = () => {
    let ok;
    const k = {fed: 0, ended: 0, stopped: 0,
      result: new Promise(r => { ok = r; }),
      feed: s => { k.fed += s.length; },
      end: () => { k.ended++; },
      stop: () => { k.stopped++; ok(null); },
      say: v => ok(v)};
    all.push(k);
    return k;
  };
  return {all, wake: open};
};
const louds = async (x, n = 6) => { for (let i = 0; i < n; i++) x.conn.emit('sound', LOUD); await settle(); };

test('step 46: a detect opens one check; the screen stays still until the result', async () => {
  const f = fake();
  let listens = 0;
  const x = setup({texts: ['Lumos, how are you?'], wake: f.wake, onListen: () => { listens++; }});
  x.msg(wake);
  await louds(x);
  assert.deepEqual(x.states(), [], 'nothing is sent before the result');
  assert.equal(listens, 0, 'onListen waits for the result');
  assert.equal(f.all.length, 1, 'one check is opened');
  assert.equal(f.all[0].fed, 6 * 960, 'every decoded piece goes to the check');
  f.all[0].say(true);
  await settle();
  assert.deepEqual(x.states(), ['listening'], 'listening is sent once');
  assert.equal(listens, 1);
  await x.say();
  await x.c.go(100);
  assert.equal(x.asked[0]?.t, 'how are you?', 'the question is asked after the hearing');
  x.s.stop();
});

test('step 46: no sound goes to hear before the result, also not in a pause; the end waits for it', async () => {
  const f = fake();
  const x = setup({texts: ['Lumos, how are you?'], wake: f.wake});
  x.msg(wake);
  await x.say(); // a whole utterance while the result is open
  assert.deepEqual(x.heard, [], 'no sound goes to hear while the result is open');
  assert.deepEqual(x.states(), []);
  for (let i = 0; i < 20; i++) x.conn.emit('sound', QUIET);
  await settle();
  assert.ok(f.all[0].ended >= 1, 'the check is told that the sound is over');
  assert.deepEqual(x.heard, []);
  f.all[0].say(true);
  await settle();
  assert.equal(x.asked[0]?.t, 'how are you?', 'the endpoint comes back and the evaluate follows');
  x.s.stop();
});

test('step 46: false ends the listening with the word idle and nothing is heard', async () => {
  const f = fake();
  const x = setup({texts: ['Lumos, pay all.'], wake: f.wake});
  x.msg(wake);
  await louds(x);
  f.all[0].say(false);
  await settle();
  assert.deepEqual(x.states(), ['idle'], 'the screen needs the word idle to stop sending');
  await x.say();
  await x.c.go(60000);
  assert.deepEqual([x.heard, x.asked, x.spoken], [[], [], []]);
  assert.deepEqual(x.states(), ['idle']);
  x.msg(wake);
  await settle();
  assert.equal(f.all.length, 2, 'the next call is checked again');
  assert.deepEqual(x.states(), ['idle'], 'the new check sends nothing yet');
  x.s.stop();
});

test('step 46: a listen stop while the result is open waits for it and gets no tail', async () => {
  const f = fake();
  const x = setup({texts: ['Lumos, pay the bill'], wake: f.wake});
  x.msg(wake);
  await louds(x);
  x.msg({type: 'listen', state: 'stop'});
  await settle();
  assert.ok(f.all[0].ended >= 1, 'the check is told the sound is over');
  assert.deepEqual(x.states(), [], 'nothing is sent while the result is open');
  f.all[0].say(true);
  await settle();
  assert.equal(x.asked[0]?.t, 'pay the bill', 'the evaluate follows the result without a tail');
  assert.deepEqual(x.states().slice(0, 2), ['listening', 'thinking']);
  x.s.stop();
});

test('step 46: with a sure check the text decides as well; one word is only his name', async () => {
  const go = async (value, text) => {
    const f = fake();
    const x = setup({texts: [text], wake: f.wake});
    x.msg(wake);
    await louds(x);
    f.all[0].say(value);
    await settle();
    await x.say();
    await x.c.go(1500);
    x.s.stop();
    return x;
  };
  assert.equal((await go(true, 'The most how are you?')).asked[0]?.t, 'The most how are you?');
  const n = await go(true, 'Lubos.');
  assert.equal(n.asked.length, 0);
  assert.ok(n.spoken.includes('Yes?'), 'one unknown word is only his name');
  // Two words that sound like his name (heard on the real screen, 2026-12-29).
  for (const text of ['Le Mont.', 'Blue Mouse', 'Lou Moss?', 'The Mont', 'The Mo', 'The mot.']) { const m = await go(true, text); assert.equal(m.asked.length, 0, text); assert.ok(m.spoken.includes('Yes?'), text); }
  for (const text of ['Lights off.', 'Play music.', 'Blue Mouse, can you hear me?']) assert.equal((await go(true, text)).asked[0]?.t, text);
  assert.equal((await go(null, 'The most how are you?')).asked.length, 0);
  assert.equal((await go(null, 'Lumos, how are you?')).asked[0]?.t, 'how are you?');
});

test('step 46: the sure check holds also in the tail where the name is looked again', async () => {
  const f = fake();
  const x = setup({texts: ['pay the bill', 'still no name here'], wake: f.wake});
  x.msg(wake);
  await louds(x);
  f.all[0].say(true);
  await settle();
  await x.say(); // the request; the tail waits for more words
  for (let i = 0; i < 6; i++) x.conn.emit('sound', LOUD); // he speaks on
  await settle();
  await x.c.go(2000); // the tail ends and the text is heard again
  assert.equal(x.asked[0]?.t, 'still no name here', 'the second hearing counts as woken with a sure check');
  x.s.stop();
});

test('step 46 rule 7: a new detect, a tap, abort, close and stop end the check', async () => {
  const f = fake();
  const x = setup({wake: f.wake});
  x.msg(wake);
  await louds(x);
  x.msg(wake); // a new detect
  await settle();
  assert.ok(f.all[0].stopped, 'a new detect ends the old check');
  f.all[0].say(true);
  await settle();
  assert.deepEqual(x.states(), [], 'the stopped result is ignored');
  x.msg(tap); // a tap
  await settle();
  assert.ok(f.all[1].stopped, 'a tap ends the check');
  assert.deepEqual(x.states(), ['listening'], 'the tap listens without a check');
  x.msg({type: 'abort'});
  await settle();
  assert.equal(x.s.state(), 'idle');
  x.msg(wake);
  await settle();
  assert.equal(f.all.length, 3);
  x.conn.emit('close');
  await settle();
  assert.ok(f.all[2].stopped, 'the end of the connection ends the check');
  const y = setup({wake: f.wake});
  y.msg(wake);
  await settle();
  y.s.stop();
  assert.ok(f.all[3].stopped, 'stop() ends the check');
});

test('step 46 rule 7: the endpoint result nothing and the 8 s of silence end the check', async () => {
  const f = fake();
  const x = setup({wake: f.wake});
  x.msg(wake);
  for (let i = 0; i < 110; i++) x.conn.emit('sound', QUIET); // nobody spoke: startMs 6000
  await settle();
  assert.ok(f.all[0].stopped, 'the endpoint result nothing ends the check');
  assert.deepEqual(x.states(), ['idle']);
  const y = setup({wake: f.wake});
  y.msg(wake);
  await louds(y);
  await y.c.go(9000);
  assert.equal(y.s.state(), 'idle');
  assert.ok(f.all[1].stopped, 'the 8 s of silence end the check');
  assert.deepEqual(y.states(), ['idle']);
  y.s.stop();
});

test('a movement with a sound of its own: at the beginning both at once, later the movement waits until the sound is heard', async () => {
  const fx = new Int16Array(24000).fill(700), asks = [];
  const early = setup({texts: ["Lumos, what's the weather?"], soundOf: w => { asks.push(w); return w === 'hiccup' ? fx : null; }, answer: async (t, a) => { a.onMood('hiccup'); return 'One. Two three.'; }});
  early.msg(wake); await early.say(); await early.c.go(3000); const e = emos(early); assert.equal(e[e.indexOf('talking') + 1], 'hiccup'); assert.deepEqual(asks, ['hiccup']); early.s.stop();
  let give; const when = [], late = setup({texts: ["Lumos, what's the weather?"], soundOf: () => fx, answer: (t, a) => new Promise(r => { a.onText('This is a long first sentence. '); give = () => { when.push(late.c.now()); a.onMood('hiccup'); }; late.c.later(() => r('This is a long first sentence. And more.'), 5000); })});
  late.msg(wake); await late.say(); for (let i = 0; i < 100 && !emos(late).includes('talking'); i += 1) await late.c.go(20);
  give(); const now = emos(late).includes('hiccup'); await late.c.go(600); assert.equal(now, false, 'not before its sound'); assert.ok(emos(late).includes('hiccup'), 'with its sound'); late.s.stop();
});

test('he rings by himself: the sound and the movement together, then he rests and does not listen; who calls him interrupts it', async () => {
  const fx = new Int16Array(24000 * 2).fill(700), x = setup({texts: ["Lumos, what's the weather?"], soundOf: w => w === 'alarm' ? fx : null, settings: {followUp: true}});
  assert.equal(x.s.ring('ball'), false, 'nothing to hear'); assert.equal(x.sent.length, 0);
  assert.equal(x.s.ring('alarm'), true); assert.equal(x.s.ring('alarm'), false, 'not twice at once'); await x.c.go(500);
  assert.deepEqual(x.sent.map(m => m.type + ':' + (m.state ?? m.emotion)), ['llm:talking', 'llm:alarm', 'tts:start']); assert.equal(x.spoken.length, 0, 'no word');
  await x.c.go(3000); assert.deepEqual(x.states(), ['talking', 'alarm', 'idle'], 'no listening after it, although followUp is on'); assert.equal(x.sent.filter(m => m.state === 'stop').length, 1); assert.equal(x.s.state(), 'idle');
  assert.equal(x.s.ring('alarm'), true); await x.c.go(300); x.msg(wake); assert.equal(x.s.state(), 'listening'); await x.say(); await x.c.go(3000); assert.ok(x.asked.length === 1, 'the question is asked as always');
  assert.equal(x.s.ring('alarm'), false, 'never while he listens or talks'); x.s.stop(); assert.equal(x.s.ring('alarm'), false);
});

test('his name never switches him off: while he listens on after an answer it is a call (2026-12-29)', async () => {
  for (const name of ['Lumos.', 'Lumos?', 'Le Mont.', 'The mot.']) {
    const x = setup({texts: ['Lumos, what time is it', name, 'and in Tokyo']});
    x.msg(wake); await x.say(); await x.c.go(3000);
    assert.equal(x.s.state(), 'listening', 'he listens on after the answer');
    const before = x.spoken.length;
    await x.say(); await x.c.go(2000);
    assert.deepEqual(x.spoken.slice(before), ['Yes?'], name); assert.equal(x.s.state(), 'listening', name);
    await x.say(); assert.equal(x.asked.at(-1).t, 'and in Tokyo', name); x.s.stop();
  }
  // An answer that only looks a little like it stays an answer, and thanks still ends it.
  const y = setup({texts: ['Lumos, ask me something', 'The moon.', 'thank you']});
  y.msg(wake); await y.say(); await y.c.go(3000); await y.say(); assert.equal(y.asked.at(-1).t, 'The moon.'); await y.c.go(3000); await y.say(); assert.equal(y.s.state(), 'idle');
});

test('a noise without words does not end the listening, but it does not go on for ever', async () => {
  const x = setup({texts: ['Lumos.', '', '', 'what time is it', '', '', '']});
  x.msg(wake); await x.say(); await x.c.go(2000); assert.deepEqual(x.spoken, ['Yes?']);
  await x.say(); assert.equal(x.s.state(), 'listening', 'one noise'); await x.say(); assert.equal(x.s.state(), 'listening', 'two');
  await x.say(); assert.equal(x.asked[0].t, 'what time is it'); await x.c.go(3000); assert.equal(x.s.state(), 'listening');
  await x.say(); await x.say(); assert.equal(x.s.state(), 'listening', 'counted anew after a request'); await x.say(); assert.equal(x.s.state(), 'idle', 'the third one ends it');
});

test('said while he listens on, his name is known by its sound, also when there is no text for it', async () => {
  const go = async (text, value) => {
    const f = fake(), x = setup({texts: ['Lumos, what time is it', text, 'and in Tokyo'], wake: f.wake});
    x.msg(wake); await louds(x); f.all[0].say(true); await settle(); await x.say(); await x.c.go(3000);
    assert.equal(x.s.state(), 'listening'); const n = x.spoken.length;
    await x.say(); assert.equal(f.all.length, 2, 'the sound is asked'); assert.ok(f.all[1].fed > 0 && f.all[1].fed <= 43 * 960 && f.all[1].ended === 1);
    f.all[1].say(value); await settle(); await x.c.go(2000); return {x, said: x.spoken.slice(n)};
  };
  for (const text of ['', 'Hmm.', 'The boss']) { const {x, said} = await go(text, true); assert.deepEqual(said, ['Yes?'], text); assert.equal(x.s.state(), 'listening'); x.s.stop(); }
  const no = await go('', false); assert.deepEqual(no.said, []); assert.equal(no.x.s.state(), 'listening', 'a noise: he listens on'); no.x.s.stop();
  const answer = await go('The mot.', false); assert.equal(answer.x.asked.at(-1).t, 'The mot.', 'the sound says it was not his name'); answer.x.s.stop();
});

test('"Lumos" while he talks interrupts him: he stops at once and listens', async () => {
  const go = async text => {
    const o = fake(), x = setup({texts: ['Lumos, tell me a story', text, 'what time is it'], wakeOver: o.wake, answer: async (t, a) => { const s = asks++ ? 'It is five.' : 'One long sentence here. Another long sentence here. And a third one.'; a.onText(s + ' '); return s; }});
    let asks = 0; x.msg(wake); await x.say(); await x.c.go(300); assert.equal(x.s.state(), 'talking');
    for (let i = 0; i < 40; i++) x.conn.emit('sound', QUIET); assert.equal(o.all.length, 1); assert.ok(o.all[0].fed >= 40 * 960, 'the sound is listened to');
    for (let i = 0; i < 8; i++) x.conn.emit('sound', LOUD); o.all[0].say(true); await settle();
    assert.equal(x.s.state(), 'listening'); assert.deepEqual(x.sent.filter(m => m.type === 'tts').at(-1), {type: 'tts', state: 'stop', now: true}); return {x, o};
  };
  const quiet = async x => { for (let i = 0; i < 14; i++) x.conn.emit('sound', QUIET); await settle(); await x.c.go(1500); };
  let {x} = await go('light travels, Lumos?'); await quiet(x); assert.equal(x.spoken.at(-1), 'Yes?', 'only his name, his own words in front do not count'); assert.equal(x.s.state(), 'listening'); await x.say(); assert.equal(x.asked.at(-1).t, 'what time is it'); x.s.stop();
  ({x} = await go('and the farther the light')); await quiet(x); assert.equal(x.spoken.at(-1), 'Yes?', 'no name in the text: his own words are never asked'); x.s.stop();
  ({x} = await go('Lumos, stop.')); await quiet(x); assert.equal(x.s.state(), 'idle'); x.s.stop();
});

test('he does not call himself: with his own name in his answer nobody listens for it, and afterwards the check ends', async () => {
  const o = fake(), x = setup({texts: ['Lumos, who are you'], wakeOver: o.wake, answer: async (t, a) => { a.onText('I am Lumos, your robot. Nice, is it? '); return 'I am Lumos, your robot. Nice, is it?'; }});
  x.msg(wake); await x.say(); await x.c.go(100); for (let i = 0; i < 10; i++) x.conn.emit('sound', LOUD); assert.equal(o.all.filter(k => k.fed > 30 * 960).length, 0); x.s.stop();
  const p = fake(), y = setup({texts: ['Lumos, hello there'], wakeOver: p.wake}); y.msg(wake); await y.say(); await y.c.go(100); for (let i = 0; i < 5; i++) y.conn.emit('sound', QUIET); await y.c.go(3000);
  assert.equal(y.s.state(), 'listening'); assert.ok(p.all.at(-1).stopped >= 1, 'it is stopped when he has finished'); y.s.stop();
});

test('he can say something without a conversation: nobody is asked, and afterwards he rests', async () => {
  const x = setup({}); assert.equal(x.s.say([]), false); assert.equal(x.s.say(['One sentence.', 'And another one.']), true); await x.c.go(100); assert.equal(x.s.state(), 'talking'); assert.equal(x.s.say(['No.']), false, 'one at a time');
  await x.c.go(4000); assert.deepEqual(x.spoken, ['One sentence.', 'And another one.']); assert.equal(x.s.state(), 'idle'); assert.equal(x.asked.length, 0); assert.equal(x.heard.length, 0); x.s.stop(); assert.equal(x.s.say(['No.']), false);
});
