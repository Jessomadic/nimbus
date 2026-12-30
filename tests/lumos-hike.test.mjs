// A research hike: he really goes, from question to question, and comes back with what he understood (runtime/lumos-self/hike.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createSelfStore} from '../runtime/lumos-self/store.js';
import {createHike, goesOff} from '../runtime/lumos-self/hike.js';
import {createLookup} from '../runtime/lumos-self/lookup.js';
import {createLimits} from '../runtime/lumos-self/limits.js';
import {createQuick} from '../runtime/voice/quick.js';
import {answerHimself} from '../runtime/lumos-self/answer.js';

const PAGE = 'The moon pulls on the water of the sea and makes a bulge on the side that faces it. On the far side there is a second bulge because the water there is pulled less than the earth itself. '.repeat(3);
const Q = (question, query, because = 'It grew out of what I read.') => ({question, query, because});
function world({say, search = async () => [{url: 'https://museum.example.org/tides', title: 'Tides', snippet: 'About tides'}], page = PAGE} = {}) {
  let t = new Date(2026, 11, 29, 20).getTime(); const db = new DatabaseSync(':memory:'), now = () => t, store = createSelfStore({db, now}), told = [], thoughts = [], searched = [];
  const think = async (m, schema, signal) => { signal?.throwIfAborted(); const text = m.map(x => x.content).join('\n'); thoughts.push(text);
    if (/guard the privacy/.test(text)) return '{"private": false, "why": ""}'; if (/Which of them would you like to read/.test(text)) return '{"pages": [1]}';
    if (/PAGE \(/.test(text)) return JSON.stringify({found: [{text: 'The moon makes a bulge in the sea on the side that faces it.', quote: 'makes a bulge on the side that faces it'}], read_on: false, enough: true}); return JSON.stringify(await say(text, thoughts)); };
  const hike = createHike({db, store, think, now, tell: m => told.push(m)}), lookup = createLookup({db, store, hike, limits: createLimits({root: 'F:/x'}), think, search: async q => { searched.push(q); return search(q); }, read: async () => page, heard: () => ['go learn how the tides of the sea work'], now});
  return {db, store, hike, lookup, told, thoughts, searched, go: async () => { lookup.look({quiet: 60e3, enabled: true}); for (let i = 0; i < 400 && lookup.busy(); i++) await new Promise(r => setTimeout(r, 2)); }};
}
const HOME = {learned: [{text: 'There are two bulges, because the pull of the moon is not the same on both sides of the earth.', based_on: [1, 2]}, {text: 'Emma showed me the sea in Boston.', based_on: [1]}], open: 'Why are there places with only one tide a day?', story: 'I wanted to know why the sea comes twice a day, and I believed the moon simply lifts it. It is the difference that counts, on the near side and on the far side. I still wonder about places with only one tide.', feeling: 'satisfied'};
const guide = text => /Choose|Name the one thing|Name\b.*one thing/.test(text) && /"topic"/.test(text) ? {topic: 'why there are two tides a day', why: 'One moon and two tides do not fit together for me.', first: Q('What does the moon do to the sea?', 'moon pull sea tides')} : /You think you have understood it/.test(text) ? {explanation: 'The moon pulls differently on both sides.', hard: [/QUESTION 3/.test(text) ? {...Q('Is that all?', 'is that all'), known: true} : {...Q('Why is there a bulge on the far side?', 'tidal bulge far side reason'), known: false}]} : /YOUR WHOLE WAY/.test(text) ? HOME
  : /QUESTION 2/.test(text) ? {understood: 'The pull is not the same everywhere.', next: Q('x', 'y'), enough: true} : {understood: 'The moon lifts the sea.', next: Q('Why does the sea rise twice and not once a day?', 'why two high tides a day'), enough: false};

test('he goes from question to question, tries himself, and comes back with what he understood', async () => {
  const w = world({say: guide}); assert.equal(w.hike.open(), null); const h = w.hike.send({words: 'go research something that interests you'}); assert.equal(h.state, 'waiting'); assert.match(w.hike.lines()[0], /about to set off/); assert.equal(w.hike.send({words: 'go on, research something'}).already, true, 'not two at once');
  await w.go(); const [d] = w.hike.recent(1); assert.equal(d.state, 'done'); assert.equal(d.topic, 'why there are two tides a day'); assert.equal(d.path.length, 3, 'the hard question sent him on once more'); assert.deepEqual(w.searched, ['moon pull sea tides', 'why two high tides a day', 'tidal bulge far side reason']);
  assert.equal(d.learned.length, 1, 'what is invented does not stay'); assert.deepEqual(d.learned[0].on, ['look:1', 'look:2']); assert.match(d.open, /one tide a day/); assert.equal(w.told.length, 1); assert.equal(w.store.diary()[0].session, 'hike:1'); assert.equal(w.db.prepare('SELECT count(*) n FROM self_links').get().n, 2, 'one question led to the next');
  assert.match(w.hike.lines()[0], /came back from a research hike/); assert.match(w.hike.lines()[0], /two bulges/); await w.go(); assert.equal(w.hike.recent().length, 1);
});
test('somebody needs him: he rests, and goes on where he was', async () => {
  let hold = null; const w = world({say: async (t) => { if (/YOUR WAY SO FAR/.test(t) && !hold) await new Promise((ok, no) => { hold = no; setTimeout(ok, 40); }); return guide(t); }}); w.hike.send({words: 'go learn about tides', about: 'tides'});
  w.lookup.look({quiet: 60e3, enabled: true}); await new Promise(r => setTimeout(r, 25)); w.lookup.look({quiet: 1000, enabled: true}); for (let i = 0; i < 100 && w.lookup.busy(); i++) await new Promise(r => setTimeout(r, 2)); assert.equal(w.hike.open().state, 'walking'); assert.match(w.hike.lines()[0], /are on a research hike right now/); await w.go(); assert.equal(w.hike.recent(1)[0].state, 'done');
});
test('the subject the owner gave him he may search for, other words of his not; without any answer he comes back and says so', async () => {
  const w = world({say: t => /"topic"/.test(t) ? {topic: 'tides', why: 'I want to know it.', first: Q('How do the tides of the sea work?', 'how the tides of the sea work')} : guide(t)}); w.hike.send({words: 'go learn how the tides of the sea work', about: 'the tides of the sea'}); await w.go(); assert.equal(w.searched[0], 'how the tides of the sea work');
  let n = 0; const none = world({say: t => /"topic"/.test(t) ? guide(t) : {understood: '', next: Q(`Is there an answer number ${++n}?`, `answer number ${'abcdefgh'[n]} tides`), enough: false}, search: async () => []}); none.hike.send({words: 'go research something that interests you'}); await none.go(); assert.equal(none.hike.recent(1)[0].state, 'nothing'); assert.equal(none.hike.recent(1)[0].path.length, 4); assert.equal(none.told.length, 0);
});
test('sent off by voice and by text: he really goes and tells no fun fact', async () => {
  for (const t of ['go research something that interests you', 'Lumos, go learn about something you like', 'Take a research hike', 'why don\'t you explore whatever you want']) assert.ok(goesOff(t), t); for (const t of ['What did you learn today?', 'research the best price for tires', 'tell me something interesting', 'go to the store']) assert.ok(!goesOff(t), t);
  const {subject} = await import('../runtime/lumos-self/hike.js'); for (const [w, a, s] of [['Go research something that interests you.', 'desert beetles', ''], ['Take some time and dig into something new.', 'fog beetles', ''], ['Go learn about volcanoes.', 'volcanoes', 'volcanoes'], ['Do some research on how octopuses think.', 'how octopuses think', 'how octopuses think'], ['go learn about the deep sea', '', '']]) assert.equal(subject(w, a), s, w);
  const sent = [], quick = createQuick({order: () => ['x'], turns: {x: async ({tools, callTool}) => { assert.ok(tools.some(x => x.function.name === 'research_hike')); await callTool('research_hike', {about: 'volcanoes', say: 'Off I go!'}); return ''; }}, context: () => ({owner: 'Jesse', now: 'now', recent: []}), hike: x => { sent.push(x); return x.say; }});
  assert.equal(await quick('go learn about volcanoes', {live: {}}), 'Off I go!'); assert.deepEqual(sent, [{words: 'go learn about volcanoes', about: 'volcanoes', say: 'Off I go!'}]);
  const off = []; assert.equal(await answerHimself({text: 'go learn about volcanoes', life: '', think: async () => '{"task": false, "text": "", "hike": "volcanoes"}', setOff: a => { off.push(a); return 'on my way'; }}), 'on my way'); await answerHimself({text: 'go learn something', life: '', think: async () => '{"task": false, "text": "", "hike": "whatever interests me"}', setOff: a => { off.push(a); return 'on my way'; }}); assert.deepEqual(off, ['volcanoes', '']);
});
