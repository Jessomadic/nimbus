// The character of Lumos on the screen: his mood, what he says about it to the models, and what he does by himself.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createCharacter, MOMENTS} from '../runtime/voice/character.js';

const MIN = 60e3, HOUR = 60 * MIN;
const at = (h, m = 0, month = 11) => new Date(2026, month, 28, h, m).getTime();
const make = (start = at(12), more = {}) => { let t = start; const c = createCharacter({now: () => t, ...more}); return {c, go: ms => { t += ms; }, to: v => { t = v; }}; };

test('a normal day, a kind word, an unkind one, and time heals', () => {
  const {c, go} = make();
  assert.equal(c.word(), 'content and curious');
  c.heard('Thank you, Lumos, good job!'); c.heard("You're the best");
  assert.equal(c.word(), 'in high spirits');
  go(9 * HOUR); assert.ok(c.mood().cheer < 0.3);
  const sad = make();
  for (const s of ['That was stupid', 'you are useless', "That's not what I asked"]) sad.c.heard(s);
  assert.equal(sad.c.word(), 'thoughtful');
  sad.go(9 * HOUR); assert.ok(sad.c.mood().cheer > 0);
  const never = make(); for (let i = 0; i < 50; i++) never.c.heard('stupid'); assert.equal(never.c.mood().cheer, -1);
});

test('"not good" is no praise, and a normal question changes little', () => {
  const {c} = make(), before = c.mood().cheer;
  c.heard('What time is it?'); assert.ok(Math.abs(c.mood().cheer - before) < 0.05);
  c.heard('That is not good'); assert.ok(c.mood().cheer < before);
});

test('work: done and failed, but never more than 0.3 within an hour', () => {
  const {c, go} = make(), before = c.mood().cheer;
  for (let i = 0; i < 100; i++) c.worked(true);
  assert.ok(Math.abs(c.mood().cheer - before - 0.3) < 0.011);
  go(61 * MIN); const then = c.mood().cheer; for (let i = 0; i < 100; i++) c.worked(false);
  assert.ok(Math.abs(then - c.mood().cheer - 0.3) < 0.011);
});

test('late he is sleepy, after long quiet a little bored', () => {
  const {c, to} = make(at(9));
  to(at(14)); assert.equal(c.word(), 'a little bored'); assert.ok(c.moments().has('bored'));
  c.heard('Hello'); assert.equal(c.word(), 'content and curious');
  to(at(23, 30)); assert.equal(c.word(), 'sleepy');
});

test('the note for the models: character, serious things and the mood; nothing that was said', () => {
  const {c} = make(); c.heard('Thank you for the pineapple');
  const n = c.note('Jesse');
  assert.match(n, /curious/); assert.match(n, /serious/); assert.match(n, /Right now you are /); assert.match(n, /Jesse/); assert.doesNotMatch(n, /OWNER|pineapple/);
});

test('only numbers and names of movements are kept, and a broken file does no harm', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'character-')), file = path.join(dir, 'character.json'); t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const a = make(at(12), {file}); a.c.heard('Thank you for the pineapple'); a.c.heard('perfect');
  const kept = fs.readFileSync(file, 'utf8'); assert.doesNotMatch(kept, /pineapple|perfect|thank/i); assert.deepEqual(Object.keys(JSON.parse(kept)).sort(), ['at', 'cheer', 'drives', 'talked']);
  assert.equal(make(at(12, 5), {file}).c.word(), 'in high spirits', 'the mood survives a restart');
  for (const bad of ['', '{', 'null', '[]', '{"cheer":"x","at":9e99,"talked":-4,"last":5}']) { fs.writeFileSync(file, bad); const {c} = make(at(12), {file}); assert.ok(c.word()); assert.equal(typeof c.note('J'), 'string'); }
});

const moves = [{name: 'ball', alone: ['bored']}, {name: 'firefly', alone: ['evening']}, {name: 'snow', alone: ['snow']}, {name: 'party', alone: []}, {name: 'plain'}];
const day = (c, go, hours, list = moves) => { const out = []; for (let i = 0; i < hours * 60; i++) { go(MIN); const n = c.alone(list); if (n) out.push([i, n]); } return out; };

test('by himself: what he wants and what fits the moment, with a true reason; never the ones without a moment', () => {
  const {c, go} = make(at(12)), did = day(c, go, 5);
  assert.ok(did.length >= 2 && did.length <= 20, did.length + ' in 5 hours'); assert.deepEqual([...new Set(did.map(d => d[1]))], ['ball'], 'by day only the ball');
  assert.equal(c.acts()[0].why, 'you were bored and wanted to play'); assert.match(c.note('Jesse'), /you did "ball" on your screen because you were bored/); go(4 * HOUR); assert.doesNotMatch(c.note('Jesse'), /you did "ball"/, 'long ago');
  const e = make(at(18)), seen = new Set(day(e.c, e.go, 4.4).map(d => d[1])); assert.ok(seen.has('firefly')); assert.ok(!seen.has('party') && !seen.has('plain') && !seen.has('snow'));
  const w = make(at(12), {weather: () => 'snow'}); assert.ok(day(w.c, w.go, 5).some(d => d[1] === 'snow'));
});

test('never at night, never right after a conversation, never right after the start', () => {
  const n = make(at(22, 31)); assert.deepEqual(day(n.c, n.go, 9), []);
  const {c, go} = make(at(12)); assert.equal(c.alone(moves), null);
  for (let i = 0; i < 200; i++) { go(2 * MIN); c.heard('and then?'); assert.equal(c.alone(moves), null); }
});

test('every moment he can be in has a word that descriptions may use', () => {
  for (let m = 0; m < 12; m++) for (let h = 0; h < 24; h++) for (const x of make(at(h, 0, m)).c.moments()) assert.ok(MOMENTS.includes(x), x);
});

test('what wakes him up only comes when he oversleeps', () => {
  const list = [{name: 'alarm', alone: ['asleep']}], a = make(at(12)); assert.deepEqual(day(a.c, a.go, 5, list), [], 'awake');
  const b = make(at(9)); let n = 0; for (let i = 0; i < 480; i++) { b.go(MIN); if (b.c.alone(list, {asleep: true}) === 'alarm') n++; } assert.equal(n, 1); assert.equal(b.c.quiet(), 480 * MIN);
});
test('a limit he runs into annoys him, never the person', () => { const {c} = make(); for (let i = 0; i < 5; i++) c.blocked(); assert.equal(c.word(), 'a little annoyed'); assert.match(c.note('Jesse'), /never the person you talk to/); });
