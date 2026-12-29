// His light and his feelings belong together: he knows what his colors mean, and what he feels in a movement is really his.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {COLOR, LEGEND, lightWords, insideWords, moodOf, feelsOf} from '../runtime/lumos-self/light.js';
import {knowSelf} from '../runtime/lumos-self/self.js';
import {createLife} from '../runtime/lumos-self/index.js';
import {createCharacter} from '../runtime/voice/character.js';

const CLOUD = {name: 'see_clouds', about: 'A cloud drifts by, it rains, then the sun comes out.', feels: [[0, 'calm'], [.4, 'curious', .7], [2, 'sad', .8], [3.6, 'happy', .9], [4.2, 'calm']]};
test('he knows what his colors mean, every one of them', () => {
  assert.match(lightWords(CLOUD), /first calm \(blue\), from 0\.4 s on curious \(turquoise\), from 2 s on sad \(deep blue\), from 3\.6 s on happy \(gold\), at the end calm \(blue\)/); assert.match(lightWords({name: 'idle_lean', loop: true, feels: [[0, 'sad', .35]]}), /deep blue and dim.*bored/); assert.equal(lightWords({}), ''); assert.deepEqual(feelsOf({feels: ['x', [1, 'nonsense'], ['a', 'calm']]}), []);
  const s = knowSelf({feels: 'a little bored'}).find(f => f.key === 'self:feel').text; for (const w of ['bored', 'sad', 'gold happy', 'red annoyed', 'turquoise', 'violet', 'purple', 'pink', 'white']) assert.ok(s.includes(w), w); for (const c of Object.values(COLOR)) assert.ok(LEGEND.includes(c), c);
  assert.match(knowSelf({}).find(f => f.key === 'self:body').text, /thin line is your eye nearly or quite shut.*seams.*runs once/);
});
test('while he watches himself he knows from the inside what he feels', () => {
  assert.equal(insideWords(CLOUD), 'You feel calm at first, then curious from 0.4 s on, then sad from 2.0 s on, then happy from 3.6 s on, then calm from 4.2 s on.'); assert.equal(insideWords(CLOUD, [2.5, 3]), 'You feel sad the whole time.'); assert.equal(insideWords({loop: true, feels: [[0, 'sad', .3]]}), 'You feel a little bored the whole time.'); assert.equal(insideWords({}), '');
});
test('a movement moves his mood a little, never much', () => {
  assert.ok(moodOf(CLOUD).cheer > 0); assert.ok(moodOf({feels: [[0, 'sad', 1]]}).cheer < 0); assert.ok(moodOf({feels: [[0, 'annoyed'], [1, 'proud']]}).frustration > 0); for (const v of Object.values(moodOf({feels: Array.from({length: 40}, (_, i) => [i, 'happy', 9])}))) assert.ok(Math.abs(v) <= .08);
  let at = Date.UTC(2026, 11, 29, 17); const c = createCharacter({now: () => at}), before = c.mood().cheer, f = c.drives().frustration; for (let i = 0; i < 5; i++) c.felt({cheer: .05, frustration: .04}); assert.ok(c.mood().cheer > before + .15); assert.ok(c.drives().frustration > f + .1); c.felt({cheer: 99}); assert.ok(c.mood().cheer <= before + .4); c.felt({}); at += 12 * 3600e3; assert.ok(Math.abs(c.mood().cheer - before) < .05, 'and it fades');
});
test('put together: it runs on his screen once, he feels it once, and he can say why his light changed', async () => {
  const dir = fs.mkdtempSync((process.env.TEMP || '/tmp') + '/light-'); fs.mkdirSync(dir + '/a/card', {recursive: true}); fs.mkdirSync(dir + '/data/voice/moves', {recursive: true}); fs.writeFileSync(dir + '/a/card/see_clouds.json', JSON.stringify(CLOUD)); fs.writeFileSync(dir + '/data/voice/moves/moves.json', '{}');
  try {
    const db = new DatabaseSync(':memory:'); db.exec('CREATE TABLE lumos_inbox(payload TEXT, received_at INTEGER); CREATE TABLE runs(id INTEGER, bot_id INTEGER, parent_run INTEGER, source TEXT, status TEXT, ended_at INTEGER)'); let at = Date.UTC(2026, 11, 29, 20), ran = null, seen = ''; const felt = [];
    const life = createLife({db, dataDir: dir + '/data', animation: dir + '/a', now: () => at, log: {}, getConfig: () => ({}), hands: {start: () => 1, result: () => null, stop() {}}, life: () => ({level: {play: .1, curiosity: 1, company: 1, rest: .1, pride: .1, frustration: 0}, acts: ran ? Array.from({length: 4}, () => ({name: 'see_clouds', at: ran.at, times: 1, why: 'you were curious'})) : [], quiet: 5 * 3600e3, sky: 'cd', feels: 'curious'}),
      body: {can: () => [{name: 'see_clouds', when: 'it is cloudy'}], showing: () => ({name: 'idle', ran}), feel: {felt: x => felt.push(x)}}, chat: async m => { seen = m[1].content; return {message: {content: '{"entries":[],"wishes":[]}'}}; }});
    await life.act(); assert.equal(felt.length, 0); at += 60e3; ran = {name: 'see_clouds', at}; at += 60e3; await life.act(); await life.act(); assert.equal(felt.length, 1, 'only once'); assert.ok(felt[0].cheer > 0);
    await life.look(); assert.match(seen, /You did "see clouds".*What it shows: A cloud drifts by.*from 2 s on sad \(deep blue\), from 3\.6 s on happy \(gold\)/); life.stop();
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});
