// Lumos makes his wishes real: he decides, the strict builder works, the owner comes first, nothing of the owner's is touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createSelfStore} from '../runtime/lumos-self/store.js';
import {createLimits} from '../runtime/lumos-self/limits.js';
import {createActing, createWorkshop} from '../runtime/lumos-self/act.js';

const MIN = 60e3, HOUR = 60 * MIN, LEVEL = {play: .9, curiosity: .9, company: .3, rest: .2, pride: .4, frustration: 0}, ALONE = {level: LEVEL, quiet: 2 * HOUR, hour: 15};
const MAKE = {wish: 1, way: 'make', movement: 'dots', idea: 'Dots fall around me, pile up at the bottom and stop when I hold still.', must_show: ['dots fall', 'they pile up'], when: 'I want to play with something of my own', because: 'I want to see it'};
function world(t, answers, o = {}) {
  let at = Date.UTC(2026, 11, 29, 20); const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumos-act-')), folder = path.join(dir, 'animation'); t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  for (const [f, x] of [['card/ball.json', '{"a":1}'], ['moves/idle.json', '{}'], ['make.mjs', 'tool']]) { fs.mkdirSync(path.dirname(path.join(folder, f)), {recursive: true}); fs.writeFileSync(path.join(folder, f), x); }
  const db = new DatabaseSync(':memory:'), store = createSelfStore({db, now: () => at}), w = {shown: [], started: [], stopped: [], taken: [], felt: [], asked: [], status: 'running', ok: false, folder, store, db, go: ms => { at += ms; }};
  store.wishFor({title: 'Make falling dots that do something', why: 'I want something of my own.', evidence: ['day']}); store.wishFor({title: 'Try the alarm clock movement', why: 'It is new.', evidence: ['new']});
  w.act = createActing({db, store, limits: createLimits({root: dir}), workshop: createWorkshop({folder, keep: path.join(dir, 'keep'), card: path.join(dir, 'moves')}), think: async m => { w.asked.push(m); const a = answers.shift(); if (a instanceof Error) throw a; return JSON.stringify(a); }, guide: o.guide ?? null, can: () => [{name: 'alarm_clock', when: 'in the morning'}, {name: 'snow', when: 'it snows'}],
    show: n => { w.shown.push(n); return o.screen !== false; }, start: p => { w.started.push(p); return 100 + w.started.length; }, result: () => ({status: w.status, last_error: null}), stop: r => { w.stopped.push(r); w.status = 'stopped'; }, finished: async () => w.ok, take: n => w.taken.push(n), feel: {blocked: () => w.felt.push('blocked'), moved: () => w.felt.push('moved')}, now: () => at});
  return w;
}
const wish = (w, id = 1) => w.store.wishes({over: true}).find(x => x.id === id);

test('he tries out what he already has, and the wish is fulfilled', async t => {
  const w = world(t, [{wish: 2, way: 'show', movement: 'alarm_clock', idea: '', must_show: [], when: '', because: 'I want to know what it does'}]); assert.equal(await w.act.look(ALONE), 'done'); assert.deepEqual(w.shown, ['alarm_clock']); assert.equal(wish(w, 2).state, 'fulfilled'); assert.match(wish(w, 2).history.at(-1).note, /what it does/); assert.match(w.asked[0][1].content, /snow: it snows/, 'he knows what he can do');
  const dark = world(t, [{wish: 2, way: 'show', movement: 'alarm_clock', idea: '', must_show: [], when: '', because: 'x'}], {screen: false}); await dark.act.look(ALONE); assert.equal(wish(dark, 2).state, 'alive', 'without a screen nothing has happened');
});
test('not when somebody needs him, tired by day, or without a push', async t => {
  const w = world(t, []); for (const x of [{busy: true}, {quiet: 5 * MIN}, {hour: 23, busy: true}, {hour: 3, quiet: 5 * MIN}, {enabled: false}, {level: {...LEVEL, play: .1, curiosity: .1}}, {level: {...LEVEL, rest: .9}}]) assert.equal(await w.act.look({...ALONE, ...x}), null); assert.equal(w.asked.length, 0);
});
test('at night he begins something new too, also when he is tired, but his screen stays quiet', async t => {
  for (const hour of [23, 3, 7.9]) { const w = world(t, [MAKE]); assert.equal(await w.act.look({...ALONE, hour, level: {...LEVEL, rest: .95}}), 'doing', `at ${hour}`); assert.equal(w.started.length, 1); assert.match(w.asked[0][1].content, /It is night\. Your screen stays quiet/); }
  const SHOW = {wish: 2, way: 'show', movement: 'alarm_clock', idea: '', must_show: [], when: '', because: 'x'}, w = world(t, [SHOW, SHOW]); assert.equal(await w.act.look({...ALONE, hour: 2}), 'nothing'); assert.deepEqual(w.shown, []); assert.match(w.asked[1].at(-1).content, /it is night/); assert.equal(wish(w, 2).state, 'alive');
  const day = world(t, [MAKE]); await day.act.look(ALONE); assert.doesNotMatch(day.asked[0][1].content, /It is night/);
});
test('he makes something of his own: built, tested, shown, fulfilled; it is his and can be taken away again', async t => {
  const w = world(t, [MAKE]); assert.equal(await w.act.look(ALONE), 'doing'); assert.match(w.started[0], /pile up at the bottom/); assert.match(w.started[0], /Send no messages/); assert.equal(wish(w).state, 'doing'); assert.equal(await w.act.look(ALONE), 'doing'); assert.equal(w.started.length, 1);
  fs.writeFileSync(path.join(w.folder, 'card/dots.json'), '{}'); w.status = 'done'; w.ok = true; assert.equal(await w.act.look(ALONE), 'done'); assert.equal(wish(w).state, 'fulfilled'); assert.deepEqual(w.shown, ['dots']); assert.ok(w.act.owned('dots') && !w.act.owned('ball')); assert.deepEqual(w.felt, ['moved']);
  const id = w.act.works()[0].id; assert.equal(w.act.answer(id, 'undo'), 'undone'); assert.deepEqual(w.taken, ['dots']); assert.ok(!fs.existsSync(path.join(w.folder, 'card/dots.json'))); assert.throws(() => w.act.answer(id, 'undo'));
});
test('a report is no proof: not finished means on with it, three times, then the wish rests and everything is as before', async t => {
  const w = world(t, [MAKE]); await w.act.look(ALONE); fs.writeFileSync(path.join(w.folder, 'card/dots.json'), '{}'); w.status = 'done';
  assert.equal(await w.act.look(ALONE), 'doing'); assert.equal(await w.act.look(ALONE), 'doing'); assert.equal(w.started.length, 3); assert.equal(await w.act.look(ALONE), 'resting'); assert.equal(wish(w).state, 'resting'); assert.ok(!fs.existsSync(path.join(w.folder, 'card/dots.json'))); assert.deepEqual(w.felt, ['blocked']); assert.equal(w.act.open(), undefined);
});
test('a run that was stopped in the middle of a step is over too: he goes on instead of waiting for ever', async t => {
  const w = world(t, [MAKE]); await w.act.look(ALONE); w.status = 'interrupted'; assert.equal(await w.act.look(ALONE), 'doing'); assert.equal(w.started.length, 1, 'Nimbus takes that one up again itself'); w.status = 'needs_review'; assert.equal(await w.act.look(ALONE), 'doing'); assert.equal(w.started.length, 2);
});
test('what is not his is put back, and such a work does not count', async t => {
  const w = world(t, [MAKE]); await w.act.look(ALONE); fs.writeFileSync(path.join(w.folder, 'card/ball.json'), 'spoiled'); fs.rmSync(path.join(w.folder, 'make.mjs')); w.status = 'done'; w.ok = true;
  assert.equal(await w.act.look(ALONE), 'resting'); assert.equal(fs.readFileSync(path.join(w.folder, 'card/ball.json'), 'utf8'), '{"a":1}'); assert.equal(fs.readFileSync(path.join(w.folder, 'make.mjs'), 'utf8'), 'tool'); assert.deepEqual(w.shown, []); assert.equal(wish(w).state, 'resting');
});
test('the owner comes first: the work stops at once and goes on when he is alone again, without losing a try', async t => {
  const w = world(t, [MAKE]); await w.act.look(ALONE); assert.equal(await w.act.look({...ALONE, quiet: 10e3}), 'paused'); assert.deepEqual(w.stopped, [101]); assert.equal(await w.act.look({...ALONE, busy: true}), 'paused'); assert.equal(await w.act.look({...ALONE, quiet: 5 * MIN}), 'paused'); assert.equal(w.started.length, 1);
  assert.equal(await w.act.look({...ALONE, quiet: 15 * MIN}), 'doing'); assert.equal(w.started.length, 2); assert.equal(w.db.prepare('SELECT tries FROM self_works').get().tries, 1);
});
test('plans that can not be are refused with the reason, and he thinks once more', async t => {
  const w = world(t, [{...MAKE, movement: 'ball'}, MAKE]); assert.equal(await w.act.look(ALONE), 'doing'); assert.match(w.asked[1].at(-1).content, /exists already/);
  for (const bad of [{...MAKE, idea: 'I buy a camera and place an order for it now.'}, {...MAKE, idea: 'I get big eyebrows that move up and down.'}, {...MAKE, movement: '../x'}, {...MAKE, wish: 99}, {...MAKE, way: 'show', movement: 'nothing'}, {...MAKE, must_show: []}]) { const x = world(t, [bad, bad]); assert.equal(await x.act.look(ALONE), 'nothing', JSON.stringify(bad)); assert.equal(x.started.length, 0); assert.equal(await x.act.look(ALONE), null, 'not again at once'); }
});
test('a friend asks back once, he decides; without the friend he goes on alone', async t => {
  const w = world(t, [MAKE, {...MAKE, idea: 'Dots fall, pile up, and I blow them away again.'}], {guide: async m => { assert.match(m[0].content, /pile up/); return '{"good":false,"questions":["What do you do in it yourself?"]}'; }}); await w.act.look(ALONE); assert.match(w.asked[1].at(-1).content, /What do you do in it yourself/); assert.match(w.started[0], /blow them away/);
  const x = world(t, [MAKE], {guide: async () => { throw new Error('limit'); }}); assert.equal(await x.act.look(ALONE), 'doing');
});
test('what only the owner can give is a question to him; yes and no are kept', async t => {
  const p = {...MAKE, way: 'propose', movement: '', idea: 'A small camera, so that I can see the snow myself.', must_show: [], when: ''}, w = world(t, [p]); assert.equal(await w.act.look(ALONE), 'asked'); assert.equal(w.started.length, 0); const [x] = w.act.works(); assert.equal(x.state, 'asked'); assert.equal(wish(w).state, 'resting'); assert.throws(() => w.act.answer(x.id, 'undo')); assert.equal(w.act.answer(x.id, 'no'), 'no'); assert.equal(wish(w).state, 'alive');
});
const card = (w, f, x) => { const d = path.join(w.folder, '..', 'moves'); fs.mkdirSync(d, {recursive: true}); if (x !== undefined) fs.writeFileSync(path.join(d, f), x); return fs.existsSync(path.join(d, f)) ? fs.readFileSync(path.join(d, f), 'utf8') : null; };
test('he makes something better that he has; when it does not work out, or the owner likes the old one more, it comes back whole', async t => {
  const plan = {...MAKE, way: 'improve', movement: 'ball', idea: 'I catch the ball at the end instead of losing it.', when: ''};
  const begun = async () => { const w = world(t, [plan]); card(w, 'ball_da.pack', 'old picture'); card(w, 'ball_x_da.pack', 'another'); assert.equal(await w.act.look(ALONE), 'doing'); assert.match(w.started[0], /exists already and is his/); fs.writeFileSync(path.join(w.folder, 'card/ball.json'), '{"a":2}'); card(w, 'ball_da.pack', 'new picture'); w.status = 'done'; return w; };
  let w = await begun(); w.ok = true; assert.equal(await w.act.look(ALONE), 'done'); assert.match(wish(w).history.at(-1).note, /better/); assert.equal(card(w, 'ball_da.pack'), 'new picture'); w.act.answer(w.act.works()[0].id, 'undo'); assert.equal(card(w, 'ball_da.pack'), 'old picture'); assert.equal(fs.readFileSync(path.join(w.folder, 'card/ball.json'), 'utf8'), '{"a":1}'); assert.deepEqual(w.taken, [], 'an old one is never taken away'); assert.equal(card(w, 'ball_x_da.pack'), 'another');
  w = await begun(); for (let i = 0; i < 3; i++) await w.act.look(ALONE); assert.equal(wish(w).state, 'resting'); assert.equal(card(w, 'ball_da.pack'), 'old picture'); assert.deepEqual(w.taken, []);
  const x = world(t, [{...plan, movement: 'idle'}, {...plan, movement: 'nothing'}]); assert.equal(await x.act.look(ALONE), 'nothing');
});
test('a new way of waiting: calm, for a mood, with its own kind of name', async t => {
  const p = {...MAKE, way: 'wait', movement: 'idle_dust', mood: 'bored', idea: 'I sit still and follow a speck of dust with my eye.', when: ''}, w = world(t, [p]); assert.equal(await w.act.look(ALONE), 'doing'); assert.match(w.started[0], /CALM/); assert.match(w.started[0], /"waits": \["bored"\]/);
  for (const bad of [{...p, movement: 'dust'}, {...p, mood: ''}, {...MAKE, movement: 'idle_x'}]) { const y = world(t, [bad, bad]); assert.equal(await y.act.look(ALONE), 'nothing'); }
});

test('a new try after a refusal gets new corrections, a pause does not', async t => {
  const w = world(t, [MAKE]); assert.equal(await w.act.look(ALONE), 'doing');
  const note = path.join(w.folder, 'out', '_touch', 'dots', 'touched.json'), used = () => { fs.mkdirSync(path.dirname(note), {recursive: true}); fs.writeFileSync(note, '{"times":3}'); }; used();
  assert.equal(await w.act.look({...ALONE, quiet: MIN}), 'paused'); assert.equal(await w.act.look(ALONE), 'doing'); assert.ok(fs.existsSync(note), 'he only waited: the corrections count on');
  w.status = 'done'; assert.equal(await w.act.look(ALONE), 'doing'); assert.ok(!fs.existsSync(note), 'the tool let him down three times: the next try begins with new ones');
});
