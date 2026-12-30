// Tests for runtime/voice/screens.js (Lumos Display, step 09).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {createScreens, createGuard} from '../runtime/voice/screens.js';

const A = {deviceId: 'aa:bb:cc:dd:ee:01', clientId: 'client-secret-number-one'};
const B = {deviceId: 'aa:bb:cc:dd:ee:02', clientId: 'client-secret-number-two'};

// A screen store with a clock the test moves by hand.
const make = () => {
  let at = 1000;
  const db = new DatabaseSync(':memory:');
  const s = createScreens({db, now: () => at});
  return {db, s, go: n => { at += n; }, again: () => createScreens({db, now: () => at})};
};

test('a new screen waits, the owner confirms, then it is known with a fresh key', () => {
  const {db, s, again} = make();
  const w = s.contact(A);
  assert.equal(w.state, 'waiting');
  assert.match(w.code, /^\d{6}$/);
  assert.equal(s.contact(A).code, w.code, 'the same screen gets the same code again');
  assert.equal(w.key, undefined);
  assert.deepEqual(s.waiting().map(x => [x.code, x.deviceId]), [[w.code, A.deviceId]]);
  assert.deepEqual(s.list(), []);
  const screen = s.approve(w.code, '  Desk  ');
  assert.equal(screen.name, 'Desk');
  assert.deepEqual(screen.settings, {volume: 70, brightness: 80, dimMinutes: 5, followUp: true, alone: true});
  assert.deepEqual(s.waiting(), []);
  assert.throws(() => s.approve(w.code), e => e.code === 'unknown_code');
  const k1 = s.contact({...A, firmware: '1.0'});
  assert.equal(k1.state, 'known');
  assert.match(k1.key, /^[0-9a-f]{64}$/);
  assert.equal(k1.screen.name, 'Desk');
  assert.equal(s.open(k1.key).id, screen.id);
  const k2 = s.contact(A);
  assert.notEqual(k2.key, k1.key, 'a new key replaces the old');
  assert.equal(s.open(k1.key), null, 'the old key is over');
  assert.equal(s.open(k2.key).id, screen.id);
  for (const bad of ['', null, undefined, 7, {}, k2.key + '0', k2.key.slice(1)]) assert.equal(s.open(bad), null);
  assert.equal(s.get(screen.id).firmware, '1.0', 'the firmware was saved');
  assert.ok(!JSON.stringify([s.list(), k1.screen]).includes('hash'), 'no hash leaves the file');
  const dump = JSON.stringify(db.prepare('SELECT * FROM voice_screens').all());
  assert.ok(!dump.includes(A.clientId) && !dump.includes(k2.key), 'neither the clientId nor the key is saved');
  const later = again();
  assert.equal(later.open(k2.key), null, 'keys do not outlive a restart');
  assert.equal(later.contact(A).state, 'known', 'the screen does');
});

test('a stranger with a known deviceId waits until the owner confirms; settings stay', () => {
  const {s} = make();
  const id = s.approve(s.contact(A).code, 'Desk').id;
  s.update(id, {settings: {volume: 30}});
  const key = s.contact(A).key;
  const w = s.contact({...A, clientId: 'somebody-else-entirely'});
  assert.equal(w.state, 'waiting');
  assert.ok(s.open(key), 'the real screen goes on');
  assert.equal(s.contact(A).state, 'known');
  const n = s.approve(w.code, 'New desk');
  assert.equal(n.settings.volume, 30, 'the settings stay');
  assert.equal(s.list().length, 1, 'the old row is replaced');
  assert.equal(s.contact(A).state, 'waiting', 'the old clientId is a stranger now');
  assert.equal(s.contact({...A, clientId: 'somebody-else-entirely'}).state, 'known');
});

test('codes: ten minutes, never the same twice, at most five', () => {
  const numbers = [4217, 4217, 4217, 99];
  let at = 1000;
  const db = new DatabaseSync(':memory:');
  const s = createScreens({db, now: () => at, codes: () => (numbers.length ? numbers.shift() : Math.floor(Math.random() * 1e6))});
  const a = s.contact(A);
  assert.equal(a.code, '004217');
  assert.equal(s.contact(B).code, '000099', 'a code that is in use is drawn again');
  at += 601;
  assert.deepEqual(s.waiting(), [], 'the codes are over');
  assert.throws(() => s.approve(a.code), e => e.code === 'unknown_code');
  for (let i = 0; i < 5; i++) assert.equal(s.contact({deviceId: 'dev-000' + i, clientId: 'x'.repeat(20) + i}).state, 'waiting');
  assert.equal(s.contact(A).state, 'full');
  const [first] = s.waiting();
  assert.equal(s.refuse(first.code), true);
  assert.equal(s.refuse(first.code), false);
  assert.equal(s.contact(A).state, 'waiting', 'a free slot lets a new screen in');
});

test('strange reports are refused', () => {
  const {s} = make();
  const bad = [
    {deviceId: 'x', clientId: 'y'.repeat(20)},
    {deviceId: 'aa:bb', clientId: 'short'},
    {deviceId: "a'; DROP TABLE", clientId: 'y'.repeat(20)},
    {deviceId: 'aa:bb:cc', clientId: 'y'.repeat(200)},
    {},
    {deviceId: 5, clientId: 6},
  ];
  for (const b of bad) assert.equal(s.contact(b).state, 'refused', JSON.stringify(b));
  assert.deepEqual(s.waiting(), []);
});

test('settings and removal', () => {
  const {s} = make();
  const id = s.approve(s.contact(A).code).id;
  assert.equal(s.get(id).name, 'Lumos', 'without a name the screen is called Lumos');
  assert.equal(s.update(id, {settings: {brightness: 20, followUp: false}}).settings.brightness, 20);
  assert.deepEqual(s.get(id).settings, {volume: 70, brightness: 20, dimMinutes: 5, followUp: false, alone: true});
  assert.equal(s.update(id, {name: 'Bed'}).settings.brightness, 20, 'what is not given stays');
  for (const [bad, why] of [[{volume: 101}, /volume/], [{volume: 5.5}, /volume/], [{brightness: 4}, /brightness/],
    [{dimMinutes: 0}, /dimMinutes/], [{followUp: 1}, /followUp/], [{alone: 'yes'}, /alone/], [{color: 1}, /color/]]) {
    assert.throws(() => s.update(id, {name: 'X', settings: bad}), why);
  }
  assert.throws(() => s.update(id, {name: ' '}), /name/);
  assert.throws(() => s.update(id, {name: 'a'.repeat(41)}), /name/);
  assert.equal(s.get(id).name, 'Bed', 'nothing is changed when a value is wrong');
  assert.throws(() => s.update(99, {name: 'x'}), e => e.code === 'not_found');
  const key = s.contact(A).key;
  assert.equal(s.remove(id), true);
  assert.equal(s.open(key), null, 'the key is gone at once');
  assert.equal(s.remove(id), false);
  assert.equal(s.get(id), null);
  assert.equal(s.contact(A).state, 'waiting', 'the screen is a stranger again');
});

test('step 09b: a stranger with the deviceId of the real screen gets a code of its own', () => {
  const real = {deviceId: 'aa:bb:cc:dd:ee:01', clientId: 'the-real-screen-secret'};
  const stranger = {deviceId: 'aa:bb:cc:dd:ee:01', clientId: 'a-stranger-with-the-same-id'};
  for (const [first, second] of [[stranger, real], [real, stranger]]) {
    const s = make().s;
    const a = s.contact(first).code;
    const b = s.contact(second).code;
    assert.notEqual(a, b, 'two different screens must never show the same code');
    assert.equal(s.contact(first).code, a, 'the same screen still gets its own code back');
    assert.equal(s.contact(second).code, b);
    const shown = first === real ? a : b, other = first === real ? b : a;
    s.approve(shown, 'Desk');
    assert.equal(s.contact(real).state, 'known');
    const again = s.contact(stranger);
    assert.equal(again.state, 'waiting');
    assert.equal(again.key, undefined);
    assert.throws(() => s.approve(other), e => e.code === 'unknown_code', 'the other code of this device is forgotten');
  }
});

test('step 09b: five waiting codes altogether, even from one deviceId', () => {
  const {s} = make();
  for (let i = 0; i < 5; i++) {
    assert.equal(s.contact({deviceId: 'aa:bb:cc:dd:ee:01', clientId: 'stranger-number-' + i + '-xx'}).state, 'waiting');
  }
  assert.equal(s.contact({deviceId: 'aa:bb:cc:dd:ee:01', clientId: 'the-real-screen-secret'}).state, 'full');
});

test('step 09b: only hashes are kept, also in memory', () => {
  const {s} = make();
  s.approve(s.contact(A).code);
  const {key} = s.contact(A);
  assert.equal(s.open(key).name, 'Lumos');
  const bad = ['', null, undefined, 5, ['a'], {}, key + '0', key.slice(1),
    key.toUpperCase() === key ? 'x' : key.toUpperCase()];
  for (const b of bad) assert.equal(s.open(b), null, JSON.stringify(b));
  const next = s.contact(A).key;
  assert.equal(s.open(key), null, 'the old key is over');
  assert.ok(s.open(next));
  const code = fs.readFileSync(new URL('../runtime/voice/screens.js', import.meta.url), 'utf8').replace(/\/\/.*$/gm, '');
  assert.match(code, /timingSafeEqual/);
  assert.doesNotMatch(code, /keys\.set\(\s*key\s*,/, 'the key itself is kept');
  assert.doesNotMatch(code, /waiting\.set\([^;]*\bclientId\b\s*[,}]/, 'the clientId itself is kept');
});

test('the guard against guessing', () => {
  let at = 0;
  const g = createGuard({now: () => at});
  for (let i = 0; i < 4; i++) { assert.equal(g.allowed('a'), true); g.failed('a'); }
  assert.equal(g.allowed('a'), true, 'four of five is still allowed');
  g.failed('a');
  assert.equal(g.allowed('a'), false, 'the fifth failure blocks');
  assert.equal(g.allowed('b'), true, 'other addresses are untouched');
  at = 599;
  assert.equal(g.allowed('a'), false);
  at = 601;
  assert.equal(g.allowed('a'), true, 'the failures are old now');
  for (let i = 0; i < 4; i++) g.failed('c');
  g.passed('c');
  g.failed('c');
  assert.equal(g.allowed('c'), true, 'a success forgets the failures');
  for (let i = 0; i < 4; i++) g.failed('d');
  at += 700;
  g.failed('d');
  assert.equal(g.allowed('d'), true, 'old failures do not count');
  for (let i = 0; i < 5000; i++) g.failed('x' + i); // at most 1,000 addresses stay
});

// Step 37: at most two waiting codes of one address; every waiting entry
// names the known screen it would replace.
test('codes: two for each address, and which screen would be replaced', () => {
  const id = n => ({deviceId: 'aa:bb:cc:00:0' + n, clientId: 'secret-secret-number-' + n});
  let {s} = make();
  assert.deepEqual([1, 2, 3].map(n => s.contact({...id(n), address: '10.0.0.5'}).state), ['waiting', 'waiting', 'full']);
  assert.equal(s.contact({...id(1), address: '10.0.0.5'}).state, 'waiting', 'the same screen keeps its code');
  assert.equal(s.contact({...id(4), address: '10.0.0.6'}).state, 'waiting', 'another address is not held up');
  ({s} = make());
  assert.deepEqual([1, 2, 3, 4, 5, 6].map(n => s.contact(id(n)).state), ['waiting', 'waiting', 'waiting', 'waiting', 'waiting', 'full'], 'without an address the limit of 5 stays');
  ({s} = make());
  const a = s.contact(id(1));
  assert.equal(s.waiting()[0].replaces, null, 'a new device replaces nothing');
  s.approve(a.code, 'Desk');
  s.contact({...id(1), clientId: 'a-completely-other-one'});
  assert.equal(s.waiting()[0].replaces, 'Desk', 'the known screen with the same deviceId is named');
});
