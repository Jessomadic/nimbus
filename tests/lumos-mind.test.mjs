// The map of his mind: only what he used and named himself, every place stays where it is, and it shows how it was at any time.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {createSelfStore} from '../runtime/lumos-self/store.js';
import {LOOKS} from '../runtime/lumos-self/lookup.js';
import {SEEN} from '../runtime/lumos-self/eyes.js';
import {ACTS} from '../runtime/lumos-self/act.js';
import {createMind, feelOf} from '../runtime/lumos-self/mind.js';
import {place, pathOf, wishAt, upTo, KINDS, LIGHT} from '../public/mind.js';

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
function life() {
  let at = Date.UTC(2026, 11, 29, 20); const db = new DatabaseSync(':memory:'), store = createSelfStore({db, now: () => at}), go = () => { at += 60e3; }; db.exec(LOOKS + SEEN + ACTS);
  store.wishFor({title: 'Find out how snow works', why: 'It snows.', evidence: ['day:Tuesday', 'talk:5']}); go(); db.prepare("INSERT INTO self_lookups(at,ended,wish,question,because,state,found) VALUES(?,?,1,'Why is snow white?','I wonder','done',?)").run(at, at + 5, JSON.stringify([{text: 'Light is scattered.', url: 'https://snow.example.org/a', host: 'snow.example.org'}, {text: 'Ice is clear.', url: 'javascript:alert(1)', host: 'evil'}])); go();
  db.prepare("INSERT INTO self_lookups(at,question,state) VALUES(?,'','kept'),(?,'half done','paused')").run(at, at); store.addEntry({text: 'Snow is white because light is scattered.', feeling: 'curious', evidence: ['look:1', 'wish:1:123', 'look:99', 'nonsense']}); go();
  db.prepare("INSERT INTO self_seen(at,ended,name,part,version,state,saw) VALUES(?,?,'snow','all','1','done','[\"A flake falls.\"]')").run(at, at + 5); go(); store.addEntry({text: 'I watched the snow.', feeling: 'frustrated', evidence: ['see:1', 'act:snow:7', 'self:feel']}); store.addEntry({text: 'a secret talk', evidence: ['wish:1:1'], source: 'heard'}); go(); store.change(1, {by: .2, state: 'fulfilled', note: 'yes', evidence: ['see:1']}); return {db, store, now: () => at};
}
test('only what he used himself, and only the connections he named; nothing overheard, no words of the owner', () => {
  const {db} = life(), m = createMind({db}), {nodes, links} = m.read(), name = l => `${nodes[l.from].id}>${nodes[l.to].id}`, all = links.map(name).sort();
  assert.deepEqual(all, ['look:1>fact:1:0', 'look:1>fact:1:1', 'look:1>thought:1', 'move:snow>see:1', 'move:snow>thought:2', 'outside>wish:1', 'see:1>thought:2', 'see:1>wish:1', 'self:feel>thought:2', 'talk>wish:1', 'wish:1>look:1', 'wish:1>thought:1'].sort()); assert.ok(!all.includes('thought:1>thought:2'), 'not because it came next');
  const s = JSON.stringify(nodes); assert.doesNotMatch(s, /secret talk|half done|javascript:/); assert.equal(nodes.find(n => n.id === 'talk').text, ''); assert.deepEqual(nodes.find(n => n.id === 'look:1').sources, [{url: 'https://snow.example.org/a', host: 'snow.example.org'}]); for (let i = 1; i < nodes.length; i++) assert.ok(nodes[i].at >= nodes[i - 1].at); for (const l of links) assert.ok(l.uses[0] >= nodes[l.to].at || l.uses[0] >= nodes[l.from].at);
  assert.equal(nodes.find(n => n.id === 'thought:1').feel, 'curious'); assert.equal(feelOf('frustration'), 'annoyed'); assert.equal(feelOf('purple monkey'), ''); assert.deepEqual(createMind({db: new DatabaseSync(':memory:')}).read().nodes, []);
});
test('a way that he takes again is counted, and the mark changes only with something new', () => {
  const {db, store} = life(), m = createMind({db}), before = m.mark(); assert.equal(m.mark(), before); store.wishFor({title: 'Watch it once more', why: 'x', evidence: ['wish:1:1', 'wish:1:2']}); assert.notEqual(m.mark(), before); const {nodes, links} = m.read(); assert.equal(links.find(l => nodes[l.from].id === 'wish:1' && nodes[l.to].id === 'wish:2').uses.length, 2);
});
test('two old things that he connects later: the way appears when he saw it, with his reason', () => {
  const {db, store, now} = life(), m = createMind({db}), before = m.read().links.length, mark = m.mark(); store.connect({a: 'thought:2', b: 'thought:1', why: 'Both are about white.'}); assert.notEqual(m.mark(), mark); const {nodes, links} = m.read(), l = links.find(l => l.whys), at = id => nodes.findIndex(n => n.id === id); assert.equal(links.length, before + 1); assert.deepEqual([l.from, l.to], [at('thought:1'), at('thought:2')]); assert.equal(l.uses[0], now()); assert.ok(l.uses[0] > nodes[l.to].at, 'later than both'); assert.equal(l.whys[0].text, 'Both are about white.');
  store.connect({a: 'wish:1', b: 'look:1', why: 'He asked for it.'}); store.connect({a: 'nonsense:7', b: 'look:1', why: 'x'}); const again = m.read(); assert.equal(again.links.length, before + 1, 'an old way is only used again'); assert.equal(again.links.find(l => again.nodes[l.from].id === 'wish:1' && again.nodes[l.to].id === 'look:1').uses.length, 2);
});
test('a place never changes when he learns more; nobody lies on somebody else or outside of his shell', () => {
  const kinds = Object.keys(KINDS), nodes = Array.from({length: 900}, (_, i) => ({id: 'n' + i, kind: kinds[i % 7]})), links = nodes.slice(1).map((n, i) => ({from: Math.floor(i * .7), to: i + 1})), all = place(nodes, links), early = place(nodes.slice(0, 300), links.filter(l => l.to < 300)); assert.deepEqual(all.slice(0, 300), early);
  for (const p of all) assert.ok(Math.hypot(...p) <= .8701 && p.every(Number.isFinite)); assert.equal(new Set(all.map(p => p.map(v => v.toFixed(3)).join())).size, 900); for (const f of ['curious', 'bored', 'happy', 'annoyed', 'proud', 'shy', 'thinking', 'calm', '']) assert.equal(LIGHT[f].length, 3);
});
test('the path: what led to it and what came of it, as it was at that time', () => {
  const links = [{from: 0, to: 1, uses: [1]}, {from: 1, to: 2, uses: [2]}, {from: 2, to: 3, uses: [9]}, {from: 4, to: 2, uses: [2]}, {from: 0, to: 5, uses: [1]}], p = pathOf(2, links); assert.deepEqual([...p.before.keys()].sort(), [0, 1, 4]); assert.deepEqual([...p.after.keys()], [3]); assert.equal(pathOf(2, links, 5).after.size, 0); assert.equal(pathOf(0, [{from: 0, to: 1, uses: [1]}, {from: 1, to: 0, uses: [1]}]).before.size, 1, 'also in a circle');
  const w = {history: [{at: 5, by: .2, state: 'alive'}, {at: 9, by: 0, state: 'fulfilled'}]}; assert.deepEqual([wishAt(w, 1).state, +wishAt(w, 6).strength.toFixed(1), wishAt(w, 10).state], ['alive', .6, 'fulfilled']); assert.deepEqual([upTo([1, 2, 2, 5], 2), upTo([1, 2], 0), upTo([], 3)], [3, 0, 0]);
});
test('the page in a real browser: it draws, one can go back in time and follow a path, also on a phone', async t => {
  let chromium; try { ({chromium} = await import('playwright')); } catch { return t.skip('no browser here'); } const {db} = life(), m = createMind({db}), TYPE = {'.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml'};
  const server = http.createServer((q, r) => { const u = new URL(q.url, 'http://x'); if (u.pathname === '/api/lumos/mind') { r.setHeader('content-type', 'application/json'); return r.end(JSON.stringify({mark: m.mark(), ...m.read()})); } const f = path.join(PUBLIC, path.basename(u.pathname)); r.setHeader('content-type', TYPE[path.extname(f)] ?? 'text/plain'); r.setHeader('content-security-policy', "default-src 'self'; style-src 'self' 'unsafe-inline'"); r.end(fs.existsSync(f) ? fs.readFileSync(f) : ''); }); await new Promise(r => server.listen(0, '127.0.0.1', r));
  let browser; try { browser = await chromium.launch({args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist']}); } catch { server.close(); return t.skip('no browser here'); }
  try {
    for (const viewport of [{width: 1200, height: 800}, {width: 375, height: 812}]) {
      const page = await browser.newPage({viewport}), errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', c => { if (c.type() === 'error') errors.push(c.text()); }); await page.goto(`http://127.0.0.1:${server.address().port}/mind.html`); await page.waitForFunction(() => /2 thoughts and 12 connections/.test(document.getElementById('count').textContent), null, {timeout: 20000});
      assert.match(await page.textContent('#count'), /1 wish has come true/); await page.click('#before'); assert.match(await page.textContent('#card'), /A thought.*I watched the snow.*Feeling: frustrated.*What led him here.*Watched snow/s); await page.click('#card li button'); assert.match(await page.textContent('#card'), /He watched himself.*A flake falls/s); await page.keyboard.press('Escape'); assert.equal(await page.isVisible('#card'), false);
      await page.$eval('#time', x => { x.value = .2; x.dispatchEvent(new Event('input')); }); await page.waitForFunction(() => /^0 thoughts/.test(document.getElementById('count').textContent)); assert.equal(await page.isEnabled('#now'), true); await page.click('#now'); await page.waitForFunction(() => /^2 thoughts/.test(document.getElementById('count').textContent)); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false); assert.deepEqual(errors, []); await page.close();
    }
  } finally { await browser.close(); server.close(); }
});
test('the list: new things first, single facts only in a search; distance over his own connections', async () => {
  const {listed, pathOf, steps} = await import('../public/mind.js'), n = (id, kind, at, text) => ({id, kind, at, label: text, text}), nodes = [n('a', 'question', 1, 'Why is snow blue?'), n('b', 'fact', 2, 'Ice takes the red light away.'), n('c', 'thought', 3, 'I like blue.'), n('d', 'wish', 4, 'See snow')];
  assert.deepEqual(listed(nodes, {isNew: x => x.at > 1}), [3, 2]); assert.deepEqual(listed(nodes, {group: 'learned'}), [0]); assert.deepEqual(listed(nodes, {group: 'thought', find: 'RED ice'}), [1]); assert.deepEqual(listed(nodes, {find: 'snow', until: 3}), [0]); assert.deepEqual(listed(nodes, {find: 'whale'}), []);
  const links = [{from: 0, to: 1, uses: [1]}, {from: 0, to: 2, uses: [1]}, {from: 2, to: 3, uses: [1]}], p = pathOf(0, links); assert.deepEqual([0, 1, 2, 3].map(i => steps(p, i, 0)), [0, 1, 1, 2]); assert.equal(steps(pathOf(1, links), 3, 1), Infinity);
});
test('a research hike stands in the map with its questions and what he understood', async () => {
  const {createHike} = await import('../runtime/lumos-self/hike.js'), {createLookup} = await import('../runtime/lumos-self/lookup.js'), {db, store} = life(); createLookup({db, store, limits: {check: () => ({ok: true})}, think: async () => '{}', search: async () => [], read: async () => ''}); createHike({db, store, think: async () => '{}'});
  const a = Number(db.prepare("INSERT INTO self_lookups(at,ended,question,query,because,state,found) VALUES(900,950,'Why are there two tides?','two tides','I wondered.','done',?)").run(JSON.stringify([{text: 'The moon pulls differently on both sides.', url: 'https://sea.example.org/a', host: 'sea.example.org'}])).lastInsertRowid);
  db.prepare("INSERT INTO self_hikes(at,ended,topic,why,state,path,learned,story,open) VALUES(890,990,'the tides','One moon, two tides.','done',?,?,'I went off to the sea.','What about bays?')").run(JSON.stringify([{look: a, because: ''}]), JSON.stringify([{text: 'It is the difference of the pull that counts.', on: ['look:' + a]}]));
  const m = createMind({db}).read(), i = id => m.nodes.findIndex(n => n.id === id), has = (x, y) => m.links.some(l => l.from === i(x) && l.to === i(y)); assert.equal(m.nodes[i('hike:1')].open, 'What about bays?'); assert.ok(has('hike:1', 'look:' + a)); assert.ok(has('look:' + a, 'learned:1:0')); assert.equal(m.nodes[i('learned:1:0')].kind, 'insight');
});
test('the page to read: search, a click in the list flies there, the names lead on, on the phone the list comes back', async t => {
  let chromium; try { ({chromium} = await import('playwright')); } catch { return t.skip('no browser here'); } const {db} = life(), m = createMind({db}), TYPE = {'.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml'};
  const server = http.createServer((q, r) => { const u = new URL(q.url, 'http://x'); if (u.pathname === '/api/lumos/mind') { r.setHeader('content-type', 'application/json'); return r.end(JSON.stringify({mark: m.mark(), ...m.read()})); } const f = path.join(import.meta.dirname, '../public', u.pathname); try { r.setHeader('content-type', TYPE[path.extname(f)] ?? 'text/plain'); r.end(fs.readFileSync(f)); } catch { r.statusCode = 404; r.end(); } }); await new Promise(r => server.listen(0, '127.0.0.1', r));
  let browser; try { browser = await chromium.launch({args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist']}); } catch { server.close(); return t.skip('no browser here'); }
  try {
    for (const phone of [false, true]) {
      const page = await browser.newPage({viewport: phone ? {width: 375, height: 812} : {width: 1400, height: 850}}), errors = []; page.on('pageerror', e => errors.push(e.message)); await page.goto(`http://127.0.0.1:${server.address().port}/mind.html`); await page.waitForFunction(() => /thought/.test(document.getElementById('count').textContent) && document.getElementById('now').disabled, null, {timeout: 20000});
      assert.equal(await page.isVisible('#list'), !phone); if (phone) await page.click('#open'); await page.fill('#find', 'snow'); await page.waitForSelector('#rows button'); await page.click('#rows button >> nth=0'); assert.equal(await page.isVisible('#card'), true); assert.equal(await page.isVisible('#list'), !phone); assert.match(await page.textContent('#card .words'), /snow/i);
      await page.click('#card .kind button'); assert.equal(await page.isVisible('#card'), false); assert.equal(await page.isVisible('#list'), true); if (phone) { await page.click('#shut'); assert.equal(await page.isVisible('#list'), false); } else { await page.click('#open'); assert.equal(await page.isVisible('#list'), false); } assert.deepEqual(errors, []); await page.close();
    }
  } finally { await browser.close(); server.close(); }
});
