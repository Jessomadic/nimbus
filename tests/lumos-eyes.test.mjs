// Lumos sees himself: the pictures his screen really shows, also while something runs on it; and he can say himself that a wish has come true.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {createSelfStore} from '../runtime/lumos-self/store.js';
import {createLimits} from '../runtime/lumos-self/limits.js';
import {createLookup} from '../runtime/lumos-self/lookup.js';
import {createEyes, pick} from '../runtime/lumos-self/eyes.js';
import {createReflection} from '../runtime/lumos-self/reflect.js';

const ALONE = {quiet: 2 * 3600e3}, limits = createLimits({root: 'C:/nowhere'});
// A small file for the memory card: n pictures, the k-th one is the text "<name>#<k>".
function pack(name, n, fps = 15) {
  const jpgs = Array.from({length: n}, (_, k) => Buffer.from(`${name}#${k}`)), table = 48 + n * 16, b = Buffer.alloc(table + jpgs.reduce((a, j) => a + j.length, 0)); b.write('LUMOS1', 0, 'latin1'); b.writeUInt16LE(1, 10); b.writeUInt32LE(n, 12);
  b.write(name, 16, 'latin1'); b.writeUInt16LE(fps, 36); b.writeUInt32LE(0, 40); b.writeUInt32LE(n, 44); let at = table; jpgs.forEach((j, k) => { const e = 48 + k * 16; b.writeUInt32LE(at, e); b.writeUInt32LE(j.length, e + 4); j.copy(b, at); at += j.length; }); return b;
}
function world(t, answers) {
  const dir = fs.mkdtempSync((process.env.TEMP || '/tmp') + '/eyes-'); t.after(() => fs.rmSync(dir, {recursive: true, force: true})); for (const f of ['snow_da', 'snow_n4', 'idle_dust_da']) fs.writeFileSync(`${dir}/${f}.pack`, pack(f, 60));
  let at = Date.UTC(2026, 11, 29, 20); const db = new DatabaseSync(':memory:'), store = createSelfStore({db, now: () => at}), w = {dir, db, store, asked: [], sky: 'da', showing: null, go: ms => { at += ms; }, now: () => at}; store.wishFor({title: 'See what the snow looks like', why: 'I only know its name.', evidence: ['x']});
  const think = async (m, schema, signal, pictures) => { w.asked.push(pictures ? [m[0], pictures[0]] : m); const a = answers.shift(); return typeof a === 'function' ? a(signal) : JSON.stringify(a); };
  w.eyes = createEyes({db, movesDir: dir, think, limits, scene: () => w.sky, now: () => at}); w.look = createLookup({db, store, limits, think, eyes: w.eyes, search: async () => [], read: async () => '', now: () => at}); w.step = (o = {}) => w.look.look({...ALONE, showing: () => w.showing, ...o}); return w;
}
const shown = m => m[1].content.filter(c => c.type === 'image_url').map(c => Buffer.from(c.image_url.url.split(',')[1], 'base64').toString()), WATCH = (watch, part = 'all') => ({question: '', query: '', because: 'I want to know what it does', wish: 1, watch, part}), SAW = {saw: ['A big white flake lands on my head.', 'I blink.']};

test('the pictures come out of the file of his screen, the whole or a part, in the right order and time', () => {
  const m = {fps: 15, buffer: new Uint8Array(400).buffer, pictures: Array.from({length: 60}, (_, i) => ({at: i, size: 1}))}; const s = p => pick(m, p).map(x => +(x.second * 15).toFixed(0)); assert.equal(s('all').length, 12); assert.equal(s('all')[0], 0); assert.equal(s('all').at(-1), 59);
  assert.deepEqual([s('beginning')[0], s('beginning').at(-1), s('middle')[0], s('middle').at(-1), s('end')[0], s('end').at(-1)], [0, 19, 20, 39, 40, 59]); for (const p of ['all', 'beginning', 'middle', 'end']) assert.ok(s(p).every((x, i, a) => !i || x > a[i - 1])); assert.equal(pick({...m, pictures: m.pictures.slice(0, 1)}, 'end').length, 1);
});
test('he chooses to look at himself: he sees it in the light of now, and it is news for his thinking', async t => {
  const w = world(t, [WATCH('snow', 'middle'), SAW, WATCH('snow', 'middle')]); w.sky = 'n4'; assert.equal((await w.step()).state, 'done'); assert.match(w.asked[0][1].content, /YOUR MOVEMENTS: idle_dust, snow\n/); assert.ok(shown(w.asked[1]).every(x => x.startsWith('snow_n4#'))); assert.equal(shown(w.asked[1])[0], 'snow_n4#20');
  const f = w.eyes.facts(0)[0]; assert.match(f.text, /pictures of your own screen: "snow", the middle \(1\.3 to 2\.6 seconds\).*What you saw: A big white flake/); assert.ok(f.weight >= 1); assert.equal(w.eyes.known('snow', 'middle'), true); w.sky = 'da'; assert.equal(w.eyes.known('snow', 'middle'), true, 'another sky is no other movement'); assert.equal(w.eyes.known('snow', 'end'), false);
  assert.equal((await w.step()).state, 'nothing', 'he has seen exactly that'); assert.match(w.asked[2][1].content, /SEEN ALREADY: snow \(middle\)/); fs.writeFileSync(w.dir + '/snow_n4.pack', pack('snow_n4', 90)); assert.equal(w.eyes.known('snow', 'middle'), false, 'a new version he has not');
});
test('he watches along while something runs on his screen, and sees what is there right now', async t => {
  const w = world(t, [SAW, WATCH('now'), SAW, {question: '', query: '', because: '', wish: 0, watch: '', part: 'all'}, SAW]); w.showing = {name: 'snow', ran: {name: 'snow', at: w.now() - 1000}}; const r = await w.step(); assert.equal(r.name, 'snow'); assert.match(w.asked[0][1].content[0].text, /watching along, this is running on your screen/); assert.match(w.eyes.facts(0)[0].text, /You watched your own screen while this was running/);
  w.showing = {name: 'idle_dust', ran: w.showing.ran}; assert.equal((await w.step()).name, 'idle_dust'); assert.match(w.asked[1][1].content, /ON YOUR SCREEN RIGHT NOW: idle_dust/); assert.ok(w.eyes.recent()[0].live); assert.equal((await w.step()).state, 'nothing'); assert.equal(w.step(), null);
  fs.writeFileSync(w.dir + '/kite_da.pack', pack('kite_da', 30)); w.showing = {name: 'kite', ran: {name: 'kite', at: w.now() + 1}}; assert.equal((await w.step()).name, 'kite', 'something new on his screen wakes his interest'); assert.equal(w.step({quiet: 1000}), null);
});
test('no such movement, no way out of the folder; stopped when somebody needs him', async t => {
  const w = world(t, [WATCH('../../secret'), signal => new Promise((_, no) => signal.addEventListener('abort', () => no(signal.reason)))]); assert.equal((await w.step()).state, 'nothing'); assert.equal((await w.eyes.look({name: '..\\x'})).state, 'nothing'); w.store.addEntry({text: 'something new', evidence: ['x']});
  const p = w.step(); await new Promise(r => setTimeout(r, 5)); w.step({busy: true}); assert.equal((await p).state, 'paused'); const none = createLookup({db: w.db, store: w.store, limits, think: async m => { assert.doesNotMatch(m[1].content, /YOUR MOVEMENTS/); return '{"question":""}'; }}); assert.equal((await none.look({...ALONE, outside: 'other'})).state, 'nothing');
});
test('he says himself that a wish has come true, but not in the middle of the making', async t => {
  const w = world(t, []), go = state => createReflection({store: w.store, id: () => String(Math.random()), think: async () => JSON.stringify({entries: [], wishes: [{title: 'See what the snow looks like', why: 'I watched it and now I know.', based_on: [1], change: state, id: 1}]})})({facts: [{text: 'You watched your own screen: "snow". What you saw: a flake.', key: 'see:1'}], reason: 'x'});
  w.store.change(1, {state: 'doing'}); await go('fulfilled'); assert.equal(w.store.wishes()[0].state, 'doing'); w.store.change(1, {state: 'alive'}); await go('fulfilled'); assert.equal(w.store.wishes().length, 0); assert.equal(w.store.wishes({over: true})[0].state, 'fulfilled');
});
