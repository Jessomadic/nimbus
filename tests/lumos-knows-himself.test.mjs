// Lumos knows what he can do, say, hear, feel and think, and waits in more than one way.
import test from 'node:test';
import assert from 'node:assert/strict';
import {knowSelf, createWaited} from '../runtime/lumos-self/self.js';
import {createCharacter} from '../runtime/voice/character.js';
import {gather, moved} from '../runtime/lumos-self/inner.js';
import {DatabaseSync} from 'node:sqlite';

const of = (l, k) => l.find(f => f.key === 'self:' + k);
test('he hears true things about himself, and that he always waits in the same way is something to think about', () => {
  const one = {can: [{name: 'ball'}, {name: 'alarm_clock'}], acts: [{name: 'ball'}], waiting: {minutes: {idle_bored: 280, idle: 20}, ways: 1}, feels: 'a little bored', sessions: [{state: 'done', dropped: [1, 2]}, {state: 'failed'}], works: [{state: 'done'}]}, s = knowSelf(one);
  assert.match(of(s, 'do').text, /ball, alarm clock.*not done by yourself lately: alarm clock/); assert.match(of(s, 'wait').text, /5 hours.*93 percent.*"idle bored".*only this one way/); assert.ok(of(s, 'wait').weight > .5); assert.match(of(s, 'hear').text, /no camera/); assert.match(of(s, 'think').text, /once.*2 of your sentences/); assert.match(of(s, 'make').text, /1 real/); for (const k of ['say', 'feel']) assert.ok(of(s, k));
  assert.equal(of(knowSelf({...one, waiting: {minutes: {idle_bored: 280}, ways: 4}}), 'wait').weight, 0, 'with several ways it is only a fact'); assert.equal(of(knowSelf({}), 'wait'), undefined);
});
test('what he knows about himself reaches his thinking; alone it can be the reason, the rest can not', () => {
  const db = new DatabaseSync(':memory:'), base = {db, since: 0, now: Date.UTC(2026, 11, 29, 20)}, level = {curiosity: 1, company: 1, frustration: 0, pride: 0}, facts = w => gather({...base, self: knowSelf({can: [{name: 'ball'}], waiting: {minutes: {idle_bored: 300}, ways: w}})});
  assert.ok(facts(1).some(f => f.key === 'self:wait') && facts(1).every(f => typeof f.when === 'string')); assert.equal(moved({facts: facts(3), level, quiet: 4 * 3600e3, hour: 22}), null);
});
test('the minutes of waiting are counted per day', () => {
  let x = null, t = new Date(2026, 11, 29, 23, 58).getTime(); const w = createWaited({read: () => x, write: v => { x = v; }, now: () => t}); w.tick('idle_bored'); w.tick('idle_bored'); w.tick('ball'); w.tick(null); assert.deepEqual(w.today(), {idle_bored: 2}); t += 5 * 60e3; assert.deepEqual(w.today(), {}); w.tick('idle'); assert.deepEqual(w.today(), {idle: 1});
});
test('he goes to another way of waiting when he has had enough of one, and has each of them once before one comes again', () => {
  let t = new Date(2026, 11, 29, 14).getTime(); const c = createCharacter({now: () => t}), mood = {'content and curious': 'content', 'a little bored': 'bored'}[c.word()], more = ['idle_a', 'idle_b'].map(name => ({name, waits: [mood]})).concat({name: 'idle_other', waits: ['sleepy']});
  assert.equal(createCharacter({now: () => t}).waits(), mood === 'bored' ? 'idle_bored' : 'idle', 'without others as ever'); const seen = []; for (let i = 0; i < 24; i++) { const w = c.waits(more); if (seen.at(-1) !== w) seen.push(w); if (i < 3) assert.equal(seen.length, 1, 'not every minute'); t += 60e3; if (c.word() !== 'content and curious' && mood === 'content') break; }
  assert.ok(seen.length >= 3, String(seen)); assert.equal(new Set(seen.slice(0, 3)).size, 3); assert.ok(!seen.includes('idle_other')); assert.equal(c.ways(more).length, 3);
});
test('he is told what somebody else changed in his own work, once, and that he may see it another way', async () => {
  const {freshLessons} = await import('../runtime/lumos-self/self.js'), work = {name: 'dots_pile_up', state: 'done', at: 100, ended: 900}, lesson = {at: 500, changed: [{what: 'the last dot lands on the hill now', why: 'it looked forgotten', seen: '70'}], kept: ['how the dots fall'], rules: ['x']}, read = () => [{...lesson, at: 50, changed: [{what: 'OLD', why: 'OLD'}]}, lesson];
  const l = freshLessons([work, {...work, name: 'other', state: 'resting'}], 800, read), t = of(knowSelf({lessons: l}), 'learned:dots_pile_up'); assert.equal(l.length, 1); assert.match(t.text, /"dots pile up".*last dot lands.*because: it looked forgotten.*how the dots fall.*like your own way more/); assert.doesNotMatch(t.text, /OLD/, 'only what belongs to this work'); assert.ok(t.weight > 0 && t.weight < 1);
  assert.deepEqual(freshLessons([work], 950, read), [], 'he has thought about it already'); assert.deepEqual(freshLessons([work], 800, () => { throw new Error('no file'); }), []);
});
test('he knows what his movements show, not only their names', () => {
  const s = knowSelf({can: [{name: 'ball', about: 'He bounces a red ball on his head.'}, {name: 'hiccup'}], acts: []}).find(x => x.key === 'self:do').text; assert.match(s, /ball \(He bounces a red ball on his head\.\); hiccup\./); assert.match(s, /from the descriptions\)/); const eyes = knowSelf({eyes: true, can: Array.from({length: 14}, (_, i) => ({name: 'move_' + 'abcdefghijklmn'[i]})), acts: [{name: 'move_a'}], sessions: [{state: 'done', at: 2, dropped: [{text: 'I saw a fox.', why: 'he can not have done that'}]}, {state: 'done', at: 1, dropped: []}]}).map(x => x.text).join('\n'); assert.match(eyes, /watch your own screen while/); assert.match(eyes, /lately: .*move n\./, 'all of them'); assert.match(eyes, /"I saw a fox\." \(he can not have done that\)/);
  const db = new DatabaseSync(':memory:'), now = Date.UTC(2026, 11, 29, 20), f = gather({db, since: 0, now, acts: [{name: 'ball', at: now - 9e5, why: 'you were bored', about: 'He bounces a red ball on his head.'}], moves: [{name: 'idle_dust', at: now - 9e5, about: 'He watches a grain of dust float by.'}]}).map(x => x.text).join('\n');
  assert.match(f, /you were bored\. What it shows: He bounces a red ball/); assert.match(f, /"idle dust" \(He watches a grain of dust float by\.\)/);
});
