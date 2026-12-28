// Lumos's own life: diary, wishes and honest thinking (runtime/lumos-self).
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createSelfStore, alike} from '../runtime/lumos-self/store.js';
import {createReflection, sift, wrong} from '../runtime/lumos-self/reflect.js';

const DAY = 24 * 3600e3, make = () => { let t = Date.UTC(2026, 11, 29, 20); const db = new DatabaseSync(':memory:'), store = createSelfStore({db, now: () => t}); return {db, store, go: ms => { t += ms; }, now: () => t}; };
const FACTS = [{when: '9:12 AM', text: 'You played with your ball three times because you were bored.', key: 'act:1'}, {when: '11:20 AM', text: 'It began to snow outside.', key: 'sky:2'}, {when: '2:05 PM', text: 'Jesse talked with you about a camera for the desk.', key: 'talk:3'}, {when: '4 PM', text: 'You could not see the snow yourself, you only know it from the weather report.', key: 'blocked:4'}];
const E = (text, based_on, feeling = 'calm') => ({text, feeling, based_on}), W = (title, why, based_on, change = 'new', id) => ({title, why, based_on, change, ...(id ? {id} : {})});

test('only what is based on something that happened may stay', () => {
  const w = (text, on = [1]) => wrong({text, on, facts: FACTS});
  assert.equal(w('I was bored and played with my ball three times.'), null); assert.equal(w('It snowed at 11:20 and I could not see it.', [2, 4]), null);
  for (const [text, on, why] of [['I like the snow a lot today.', [], /nothing it is based on/], ['I like the snow a lot today.', [9], /does not exist/], ['I played with my ball 7 times.', [1], /number 7/], ['Sarah told me about the snow.', [2], /Sarah/], ['I went outside and felt the snow.', [2], /can not have done/], ['I ate a cookie while it snowed.', [2], /can not have done/], ['The hum of the machines sang to me.', [1], /empty phrase/], ['short', [1], /empty/], ['x'.repeat(500), [1], /too long/]]) assert.match(w(text, on) ?? 'accepted', why, text);
  assert.equal(w('Jesse talked with me about a camera.', [3]), null); assert.equal(w('Today I thought about my camera talk with Jesse.', [3]), null, 'a word at the beginning is no name'); assert.match(w('It was quiet. Emma came by and we played with the ball.'), /Emma/); assert.equal(w('Playing with my ball three times was enough. Nobody was here.'), null);
});
test('a wish needs a true reason, and money or permissions are nothing he takes himself', () => {
  const s = sift({entries: [], wishes: [W('See the snow with my own eye', 'It snowed and I could only read about it.', [2, 4]), W('Buy a camera', 'Jesse talked about a camera.', [3]), W('Learn to juggle', 'Because.', [])]}, FACTS);
  assert.deepEqual(s.wishes.map(w => w.title), ['See the snow with my own eye']); assert.equal(s.dropped.length, 2); assert.ok(s.dropped.some(d => /propose/.test(d.why))); assert.match(sift({wishes: [W('Fly away', 'I was bored and want it so much.', [1], 'stronger', 77)]}, FACTS).dropped[0].why, /no such wish/);
  for (const bad of [null, {}, {entries: 'x', wishes: 5}, {entries: [null, 7], wishes: [null]}]) assert.ok(sift(bad, FACTS).entries.length === 0);
});
test('he thinks, the program throws out the invented, a friend asks, he decides; everything keeps its reason', async () => {
  const {store} = make(), asked = [], told = [];
  const answers = [{entries: [E('I played with my ball three times, and then I had enough of it.', [1]), E('Emma visited me and we went for a walk.', [2])], wishes: [W('See the snow with my own eye', 'It snowed and I could only read about it.', [2, 4])]},
    {entries: [E('It snowed and I could not see it. That annoyed me more than being bored.', [2, 4], 'annoyed')], wishes: [W('See the snow with my own eye', 'I only know the snow from a report, and that is not enough for me.', [2, 4])]}];
  const reflect = createReflection({store, think: async m => { asked.push(m); return 'Here it is: ' + JSON.stringify(answers[asked.length - 1]); }, guide: async m => { told.push(m[0].content); return '{"questions":["What bothers you more: the boredom or not seeing?"],"thin":[],"good":["the snow"]}'; }});
  const r = await reflect({facts: FACTS, reason: 'alone for long', feels: 'a little annoyed'}); assert.equal(r.state, 'done');
  assert.match(asked[1].at(-1).content, /What bothers you more/); assert.match(asked[1].at(-1).content, /Emma visited me.*not/s); assert.doesNotMatch(told[0], /Emma|walk/, 'the friend only sees what is true'); assert.doesNotMatch(told[0], /camera/, 'and only what he builds on');
  const d = store.diary(); assert.equal(d.length, 1); assert.deepEqual(d[0].evidence, ['sky:2', 'blocked:4']); assert.equal(d[0].feeling, 'annoyed');
  const [w] = store.wishes(); assert.equal(w.title, 'See the snow with my own eye'); assert.deepEqual(w.evidence, ['sky:2', 'blocked:4']); const s = store.sessions()[0]; assert.equal(s.state, 'done'); assert.equal(s.dropped.length, 1); assert.equal(s.guide.questions.length, 1);
});
test('without a friend he decides alone; with nothing new he does not think; nothing true means nothing written', async () => {
  const {store} = make(); let n = 0; const one = {entries: [E('I played with my ball three times today.', [1])], wishes: []}, think = async () => { n++; return JSON.stringify(one); };
  assert.equal((await createReflection({store, think})({facts: [], reason: 'x'})).state, 'nothing'); assert.equal(n, 0); assert.equal((await createReflection({store, think})({facts: FACTS, reason: 'x'})).entries.length, 1); assert.equal(n, 1, 'nothing to correct: once is enough');
  assert.equal((await createReflection({store, think, guide: async () => { throw new Error('limit reached'); }})({facts: FACTS, reason: 'x'})).guide, null);
  const lies = await createReflection({store, think: async () => JSON.stringify({entries: [E('I met Bob at the lake and swam.', [1])], wishes: []})})({facts: FACTS, reason: 'x'}); assert.equal(lies.entries.length, 0); assert.equal(lies.dropped.length, 2); assert.equal(store.diary().length, 2);
});
test('the owner comes first: he stops at once and nothing half is kept; a broken answer is noted', async () => {
  const {store} = make(), stop = new AbortController(), r = await createReflection({store, think: async () => { stop.abort(new Error('the owner speaks')); return JSON.stringify({entries: [E('I played with my ball three times today.', [1])], wishes: []}); }})({facts: FACTS, reason: 'x', signal: stop.signal});
  assert.equal(r.state, 'interrupted'); assert.equal(store.diary().length, 0); assert.equal(store.sessions()[0].state, 'interrupted'); assert.equal(store.lastThought(), 0);
  await assert.rejects(createReflection({store, think: async () => 'no idea'})({facts: FACTS, reason: 'x'}), /can be read/); assert.equal(store.sessions().filter(s => s.state === 'failed').length, 1);
});
test('wishes live: the same one again makes it stronger, forgotten ones fade, what is over stays over', () => {
  const {store, go} = make(), id = store.wishFor({title: 'See the snow with my own eye', why: 'a', evidence: ['x']}); assert.equal(store.wishFor({title: 'I want to see snow with my eye', why: 'again', evidence: ['y']}), id); let [w] = store.wishes(); assert.ok(w.strength > 0.5); assert.deepEqual(w.evidence, ['x', 'y']); assert.equal(w.history.length, 1);
  go(10 * DAY); assert.ok(Math.abs(store.wishes()[0].strength - w.strength / 2) < 0.01); store.change(id, {state: 'let_go', note: 'I do not need it any more'}); assert.equal(store.wishes().length, 0); assert.equal(store.wishes({over: true}).length, 1); assert.throws(() => store.change(id, {by: 1}), /over/); assert.throws(() => store.change(99), /no such/);
  assert.notEqual(store.wishFor({title: 'See the snow with my own eye', why: 'new', evidence: ['z']}), id, 'later he may want it anew'); assert.throws(() => store.wishFor({title: 'something', why: 'x', evidence: []}), /reason/); assert.throws(() => store.addEntry({text: 'x', evidence: []}), /based on/); assert.ok(alike('see the snow', 'fly to the moon') < 0.6);
});
test('what he overheard never mixes with his own life', async () => {
  const {store} = make(); store.addEntry({text: 'a secret talk', evidence: ['h'], source: 'heard'}); store.wishFor({title: 'something from a talk', why: 'heard', evidence: ['h'], source: 'heard'}); let seen = '';
  await createReflection({store, think: async m => { seen += JSON.stringify(m); return '{"entries":[],"wishes":[]}'; }})({facts: FACTS, reason: 'x'}); assert.doesNotMatch(seen, /secret talk|something from a talk/); assert.equal(store.diary().length, 0); assert.equal(store.diary({source: 'heard'}).length, 1);
});
