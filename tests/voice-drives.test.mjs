// What Lumos wants (runtime/voice/drives.js). The owner, 2026-12-28: never a timer, never a dice roll.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createDrives, givesOf, DRIVES} from '../runtime/voice/drives.js';

const MIN = 60e3, HOUR = 60 * MIN, START = new Date(2026, 11, 29, 0, 0).getTime();
const MOVES = [{name: 'hello', alone: ['any'], drives: {company: 0.3}}, {name: 'happy', alone: ['cheerful'], drives: {pride: 0.25}}, {name: 'ball', alone: ['bored', 'cheerful']}, {name: 'bubble', alone: ['cheerful', 'bored']},
  {name: 'see_sun', alone: ['sunny']}, {name: 'see_rain', alone: ['rain']}, {name: 'butterfly', alone: ['spring', 'summer', 'cheerful']}, {name: 'alarm', alone: ['asleep']}, {name: 'plain'}];
const energyAt = c => c < 6 ? 0.1 : c < 9 ? 0.4 + (c - 6) * 0.2 : c < 20 ? 1 : c < 23 ? 1 - (c - 20) * 0.25 : 0.2;
// Lives for some days, minute by minute, as character.js does it. talks: [hour since the start, minutes].
function life(days, {talks = [], weather = () => 'sunny', begin = START, saved = null, d: given = null} = {}) {
  let t = begin; const d = given ?? createDrives({now: () => t, saved}), log = []; let talked = t, shown = t, slept = 0, day = 0;
  for (; t < begin + days * 24 * HOUR; t += MIN) {
    const h = (t - begin) / HOUR, c = h % 24, energy = energyAt(c); if (talks.some(([a, m]) => h >= a && h < a + m / 60 && Math.round((h - a) * 60) % 2 === 0)) { d.spoken(0); talked = t; }
    d.news(weather(h)); const quiet = t - talked, night = c < 8 || c >= 22.5, asleep = Math.min(t - shown, quiet) >= (night ? 5 : d.awakeFor(5)) * MIN; d.live({cheer: 0.2, energy, quiet, asleep});
    if (night || quiet < 3 * MIN) continue; day++; if (asleep) slept++;
    const w = d.choose(MOVES, {here: new Set(['any', 'winter', c < 11 ? 'morning' : c < 18 ? 'day' : 'evening', weather(h)]), asleep, energy}); if (w) { d.did(w); shown = t; log.push({h, name: w.name, drive: w.drive, asleep}); }
  }
  return {d, log, slept: slept / day};
}
const daysOf = log => log.reduce((o, x) => { (o[Math.floor(x.h / 24)] ??= []).push(x); return o; }, []);

test('no timer and no dice: no random numbers, and the same life gives the same day', () => {
  const code = fs.readFileSync(new URL('../runtime/voice/drives.js', import.meta.url), 'utf8') + fs.readFileSync(new URL('../runtime/voice/character.js', import.meta.url), 'utf8'); assert.doesNotMatch(code, /Math\.random|random\(/);
  assert.deepEqual(life(2).log, life(2).log);
});
test('a week of his life: every day is different, also when nobody is there, and the distances are not those of a timer', () => {
  for (const o of [{}, {talks: [[8.2, 6], [18, 20], [33, 5], [43, 30], [66, 10], [90, 25], [117, 40], [140, 12]], weather: h => h < 40 ? 'sunny' : h < 70 ? 'rain' : 'sunny'}]) {
    const {log, slept} = life(7, o), days = daysOf(log), plans = days.map(x => x.map(a => a.name + Math.round(a.h % 24 * 4)).join()); assert.equal(new Set(plans).size, 7, 'seven different days');
    const begins = log.filter((x, i) => !i || log[i - 1].name !== x.name || x.h - log[i - 1].h > 0.05), gaps = begins.slice(1).map((x, i) => (x.h - begins[i].h) * 60).filter(g => g < 480), mean = gaps.reduce((a, b) => a + b) / gaps.length;
    const spread = Math.sqrt(gaps.reduce((a, b) => a + (b - mean) ** 2, 0) / gaps.length) / mean; assert.ok(spread > 0.6, 'spread ' + spread.toFixed(2)); // 15 to 40 minutes with dice has 0.26
    assert.ok(begins.length / 7 >= 6 && begins.length / 7 <= 25, begins.length / 7 + ' a day'); assert.ok(slept > 0.25 && slept < 0.7, 'asleep by day ' + slept.toFixed(2));
    const alarms = log.filter(x => x.name === 'alarm'); assert.ok(alarms.length >= 2 && alarms.length <= 8, alarms.length + ' times woken up'); assert.ok(alarms.every(x => x.asleep)); for (let i = 1; i < alarms.length; i++) assert.ok(alarms[i].h - alarms[i - 1].h > 8);
    assert.ok(!log.some(x => ['plain', 'butterfly'].includes(x.name)), 'nothing without a reason, no butterfly in winter');
  }
});
test('he does it because he wants it: alone he gets bored and plays, playing satisfies him, company needs no ball', () => {
  let t = START + 12 * HOUR; const d = createDrives({now: () => t}), go = (min, quiet) => { for (let i = 0; i < min; i++) { t += MIN; d.live({energy: 1, quiet: quiet ? i * MIN : 0}); } };
  assert.equal(d.choose(MOVES.slice(2, 4)), null, 'content'); go(240, true); const w = d.choose(MOVES.slice(2, 4)); assert.equal(w.drive, 'play'); const before = d.level().play; d.did(w); assert.ok(d.level().play < before - 0.15);
  let n = 1; while (n < 20) { const x = d.choose(MOVES.slice(2, 4)); if (!x) break; d.did(x); n++; } assert.ok(n >= 2 && n <= 6, n + ' times in a row, then he has enough'); assert.equal(d.acts().at(-1).drive, 'play');
  const busy = createDrives({now: () => t}); const from = t; for (let i = 0; i < 240; i++) { t += MIN; busy.live({energy: 1, quiet: 0}); if (i % 10 === 0) busy.spoken(0); } assert.equal(busy.choose(MOVES.slice(2, 4)), null, 'nobody is bored in good company'); assert.ok(t > from);
});
test('tired of the same thing, and fond of what somebody has noticed', () => {
  let t = START + 12 * HOUR; const d = createDrives({now: () => t, saved: {level: {play: 1}, at: t}}), two = MOVES.slice(2, 4), first = d.choose(two).name; d.did(d.choose(two)); d.did({name: first, drive: 'play', gives: {}}); d.did({name: first, drive: 'play', gives: {}});
  t += MIN; d.spoken(1); t += 20 * MIN; d.live({energy: 1, quiet: 20 * MIN}); assert.ok(d.save().liked[first] > 1.1); assert.notEqual(createDrives({now: () => t, saved: {...d.save(), level: {play: 1}}}).choose(two).name, first, 'first something else');
});
test('frustration grows with what he can not do, fades when he gets further, and makes nobody unfriendly', () => {
  let t = START; const d = createDrives({now: () => t}); for (let i = 0; i < 5; i++) d.blocked(); assert.ok(d.level().frustration > 0.7); assert.equal(d.strongest(), 'frustration'); d.moved(0.4); assert.ok(d.level().frustration < 0.4); t += 12 * HOUR; d.live({}); assert.equal(d.level().frustration, 0);
});
test('what is kept: numbers, names and reasons; broken or foreign things do no harm; a long absence neither', () => {
  const a = life(2), kept = JSON.parse(JSON.stringify(a.d.save())); assert.deepEqual(Object.keys(kept).sort(), ['acts', 'at', 'level', 'liked', 'often', 'seen', 'tired', 'woke']); assert.ok(kept.acts.length <= 30);
  let t = START + 60 * 24 * HOUR; const b = createDrives({now: () => t, saved: kept}); b.live({energy: 1, quiet: 60 * 24 * HOUR, asleep: true}); for (const k of DRIVES) assert.ok(b.level()[k] >= 0 && b.level()[k] <= 1);
  for (const bad of [null, 5, 'x', [], {level: 'x', acts: [1, null, {}], tired: [], liked: {a: 'x', b: 9e9}, at: 9e99}]) { const c = createDrives({now: () => t, saved: bad}); c.live({}); c.choose(MOVES); assert.ok(c.level().play <= 1); }
  assert.deepEqual(givesOf({drives: {play: 0.5, money: 1, rest: -1, pride: 7}}), {play: 0.5});
});
