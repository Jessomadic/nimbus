// Undo for files that agents changed (runtime/file-undo.js, public/changes-ui.js).
import {artifactDirectory} from './helpers/artifact-directory.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {chromium} from 'playwright';
import {createHash} from 'node:crypto';
import {taskServer, call} from './helpers/task-server.mjs';
import {sidebarFixture} from './helpers/sidebar-fixture.mjs';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nimbus-file-undo-')); process.env.NIMBUS_DATA = path.join(dir, 'data'); fs.mkdirSync(process.env.NIMBUS_DATA);
const {db, q} = await import('../db.js'), U = await import('../runtime/file-undo.js'); test.after(() => { db.close(); fs.rmSync(dir, {recursive: true, force: true}); });
const file = name => path.join(dir, name), read = name => fs.existsSync(file(name)) ? fs.readFileSync(file(name), 'utf8') : null; let runs = 0;
const task = (parent = null, status = 'done') => Number(q("INSERT INTO runs(bot_id,thread,prompt,status,parent_run) VALUES(?,'bot:1','x',?,?)").run(++runs, status, parent).lastInsertRowid);
const write = (run, name, text) => { const before = fs.existsSync(file(name)) ? fs.readFileSync(file(name)) : null, after = text === null ? null : Buffer.from(text); U.rememberChanges(run, 1, [{file: file(name), before, after}]); if (after) fs.writeFileSync(file(name), after); else fs.unlinkSync(file(name)); };
const states = run => Object.fromEntries(U.changesOf(run).files.map(f => [f.name, f.kind + ' ' + f.state]));

test('a task is undone file by file, helpers included, and every step can be taken back', () => {
  fs.writeFileSync(file('a.txt'), 'one\r\ntwo\r\n'); fs.writeFileSync(file('old.txt'), 'old'); const run = task(), helper = task(run);
  write(run, 'a.txt', 'one\r\n2\r\n'); write(helper, 'a.txt', 'one\r\n2\r\nthree\r\n'); write(run, 'new.txt', 'new'); write(helper, 'old.txt', null); write(run, 'a.txt', 'one\r\n2\r\nthree\r\n');
  assert.deepEqual(states(run), {'a.txt': 'changed ready', 'new.txt': 'added ready', 'old.txt': 'deleted ready'}); assert.deepEqual(Object.keys(states(helper)), ['a.txt', 'old.txt'], 'a helper lists its own'); assert.equal(U.changesOf(run).files[0].edits, 2, 'writing the same again is no change');
  assert.deepEqual(U.diffFile(run, file('a.txt')).lines, [[' ', 'one', 1, 1], ['-', 'two', 2, null], ['+', '2', null, 2], ['+', 'three', null, 3], [' ', '', 3, 4]]);
  for (const name of ['a.txt', 'new.txt', 'old.txt']) assert.equal(U.undoFile(run, file(name)).state, 'undone'); assert.deepEqual([read('a.txt'), read('new.txt'), read('old.txt')], ['one\r\ntwo\r\n', null, 'old']);
  assert.throws(() => U.undoFile(run, file('a.txt')), /already undone/); assert.equal(U.undoFile(run, file('a.txt'), {redo: true}).state, 'ready'); U.undoFile(run, file('new.txt'), {redo: true}); U.undoFile(run, file('old.txt'), {redo: true}); assert.deepEqual([read('a.txt'), read('new.txt'), read('old.txt')], ['one\r\n2\r\nthree\r\n', 'new', null]);
  assert.equal(U.undoFile(run, file('a.txt')).state, 'undone', 'and undone once more'); assert.equal(read('a.txt'), 'one\r\ntwo\r\n'); assert.throws(() => U.undoFile(run, file('else.txt')), /did not change that file/);
});
test('what was changed again since is not lost without a word', () => {
  fs.writeFileSync(file('b.txt'), 'start'); const run = task(), other = task(); write(run, 'b.txt', 'mine'); write(other, 'b.txt', 'theirs'); assert.equal(states(run)['b.txt'], 'changed changed-since'); assert.throws(() => U.undoFile(run, file('b.txt')), {code: 'changed_since'}); assert.equal(read('b.txt'), 'theirs');
  U.undoFile(run, file('b.txt'), {sure: true}); assert.equal(read('b.txt'), 'start'); U.undoFile(run, file('b.txt'), {redo: true}); assert.equal(read('b.txt'), 'theirs', 'redo brings back exactly what stood there');
  // Somebody else in between two edits of the task, although the end is the task's own.
  fs.writeFileSync(file('c.txt'), '1'); write(run, 'c.txt', '2'); write(other, 'c.txt', '3'); write(run, 'c.txt', '4'); assert.equal(states(run)['c.txt'], 'changed changed-since'); fs.writeFileSync(file('c.txt'), '1'); assert.equal(states(run)['c.txt'], 'changed same');
});
test('nothing is touched while a task works, when a folder became a link, or when the file is none any more', () => {
  const run = task(), helper = task(run, 'running'); fs.mkdirSync(file('d')); fs.writeFileSync(file('d/x.txt'), '1'); write(run, 'd/x.txt', '2'); assert.throws(() => U.undoFile(run, file('d/x.txt')), /still working/); assert.equal(U.changesOf(run).working, true); q("UPDATE runs SET status='done' WHERE id=?").run(helper);
  fs.renameSync(file('d'), file('d-moved')); fs.mkdirSync(file('trap')); fs.writeFileSync(file('trap/x.txt'), '2'); fs.symlinkSync(file('trap'), file('d'), 'junction'); assert.throws(() => U.undoFile(run, file('d/x.txt')), /somewhere else now/); assert.equal(read('trap/x.txt'), '2'); fs.rmdirSync(file('d')); fs.renameSync(file('d-moved'), file('d'));
  fs.unlinkSync(file('d/x.txt')); fs.mkdirSync(file('d/x.txt')); assert.equal(states(run)['x.txt'], 'changed gone'); assert.throws(() => U.undoFile(run, file('d/x.txt')), /not a plain file/);
});
test('large files are named but not copied, copies are stored once and small, and they go after a month', () => {
  const run = task(), big = Buffer.alloc(9 * 1024 * 1024, 'x'); fs.writeFileSync(file('big.bin'), big); U.rememberChanges(run, 1, [{file: file('big.bin'), before: big, after: Buffer.from('y')}]); fs.writeFileSync(file('big.bin'), 'y'); assert.equal(states(run)['big.bin'], 'changed too-large'); assert.throws(() => U.undoFile(run, file('big.bin')), /too large/);
  const store = path.join(process.env.NIMBUS_DATA, 'file-undo'), all = () => fs.readdirSync(store, {recursive: true}).filter(f => f.endsWith('.gz')); const n = all().length, same = Buffer.from('z'.repeat(50000)); for (const name of ['e1', 'e2']) { fs.writeFileSync(file(name), same); write(run, name, 'short'); } assert.equal(all().length, n + 1); assert.ok(all().every(f => fs.statSync(path.join(store, f)).size < 5000));
  const takeBack = U.rememberChanges(run, 1, [{file: file('never'), before: null, after: Buffer.from('1')}]); takeBack(); assert.ok(!states(run).never); q('UPDATE file_changes SET at=unixepoch()-31*86400').run(); for (const f of all()) fs.utimesSync(path.join(store, f), 1, 1); assert.equal(U.tidyCopies(), n + 1); assert.deepEqual(U.changesOf(run).files, []); assert.equal(all().length, 0);
});
test('counting for the card of a task never throws: the answer is stored right after it', t => {
  const run = task(); write(run, 'n.txt', '1'); assert.equal(U.countChanges(run), 1); assert.equal(U.countChanges(task()), undefined); const said = t.mock.method(console, 'error', () => {}); assert.equal(U.countChanges(Symbol('broken')), undefined); assert.equal(said.mock.callCount(), 1);
});
test('lines side by side: long texts are cut, two different texts are shown whole', () => {
  const a = Array.from({length: 100}, (_, i) => 'line ' + i), b = a.slice(); b[50] = 'other'; const d = U.diffLines(a.join('\n'), b.join('\n')); assert.deepEqual(d.map(l => l[0]).join(''), '…   -+   …'); assert.deepEqual(d.find(l => l[0] === '+'), ['+', 'other', null, 51]); assert.deepEqual(U.diffLines('', 'x\ny').map(l => l[0] + l[1]), ['+x', '+y']); assert.deepEqual(U.diffLines('same', 'same'), []);
});

test('end to end: an agent writes and patches, the chat shows it, and the owner undoes and redoes it on the screen', {timeout: 100000}, async t => {
  const has = (messages, name) => messages.some(m => m.tool_calls?.some(c => c.function.name === name)); let target;
  const s = await taskServer(t, messages => !has(messages, 'write_file') ? call('write_file', {path: 'plan.md', content: 'ten beds\n'}) : !has(messages, 'apply_patch') ? call('apply_patch', {edits: [{path: target, operation: 'update', oldText: 'blue', newText: 'green'}]}) : {content: 'DONE'});
  target = path.join(s.dir, 'shed.txt'); fs.writeFileSync(target, 'door\nblue wall\nroof\n'); const bot = await s.api('POST', '/api/bots', {name: 'Painter', role: 'Paints', tools: ['read_file', 'write_file', 'apply_patch']}), key = 'bot:' + bot.id; assert.equal(await s.say(key, 'Paint'), 'DONE');
  const run = s.database(db => db.prepare('SELECT id FROM runs').get().id), plan = path.join(s.data, 'bots', String(bot.id), 'plan.md'), changes = await s.api('GET', `/api/runs/${run}/changes`); assert.deepEqual(changes.files.map(f => [f.name, f.kind, f.state]), [['plan.md', 'added', 'ready'], ['shed.txt', 'changed', 'ready']]);
  await assert.rejects(s.api('GET', `/api/runs/${run}/changes/diff?path=${encodeURIComponent('C:\\Windows\\win.ini')}`), {status: 404}); await assert.rejects(s.api('GET', '/api/runs/999/changes'), {status: 404});
  const browser = await chromium.launch({headless: true}); t.after(() => browser.close()); const page = await browser.newPage({viewport: {width: 1200, height: 860}}), errors = []; page.setDefaultTimeout(6000); page.on('pageerror', e => errors.push(e.message)); page.on('dialog', d => d.accept()); await page.goto((await s.api('POST', '/api/admin/login-ticket', {})).url); await page.waitForSelector('.side-list'); await page.evaluate(k => { location.hash = k; }, key);
  await page.getByRole('button', {name: '2 files changed'}).click(); await page.locator('.fc-file').first().waitFor(); await page.locator('.fc-name', {hasText: 'shed.txt'}).click(); await page.locator('.fc-diff .add', {hasText: 'green wall'}).waitFor(); await page.locator('.fc-diff .del', {hasText: 'blue wall'}).waitFor(); const shots = artifactDirectory('file-undo'); await page.screenshot({path: path.join(shots, 'desktop.png')});
  const shed = page.locator('.fc-file', {hasText: 'shed.txt'}); await shed.getByRole('button', {name: 'Undo'}).click(); await shed.getByText('Undone', {exact: true}).waitFor(); assert.equal(fs.readFileSync(target, 'utf8'), 'door\nblue wall\nroof\n'); await shed.getByRole('button', {name: 'Redo'}).click(); await shed.getByRole('button', {name: 'Undo'}).waitFor(); assert.equal(fs.readFileSync(target, 'utf8'), 'door\ngreen wall\nroof\n');
  await page.getByRole('button', {name: 'Undo all 2'}).click(); await page.locator('[data-fc-redo]').nth(1).waitFor(); assert.equal(fs.existsSync(plan), false); assert.equal(fs.readFileSync(target, 'utf8'), 'door\nblue wall\nroof\n'); await page.locator('.modal [data-close]').first().click();
  // It stands in the chat, and the agent hears of it with the next message.
  await page.getByText('You undid the changes to plan.md and shed.txt.').waitFor(); await s.say(key, 'What now?'); assert.match(JSON.stringify(s.seen.at(-1)), /The owner undid your changes to .*plan\.md/);
  await page.setViewportSize({width: 390, height: 844}); await page.getByRole('button', {name: '2 files changed'}).click(); await page.locator('.fc-name', {hasText: 'shed.txt'}).click(); await page.locator('.fc-diff').waitFor(); assert.equal(await page.locator('[data-fc-all]').isVisible(), false, 'nothing is left to undo'); assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)); await page.screenshot({path: path.join(shots, 'phone.png')}); assert.deepEqual(errors, []);
});

test('a task that runs in the chat hears of an undo at once', async t => {
  const {api, database, bots, seedOwnedRun} = await sidebarFixture(t, {ownedContext: true}), id = bots.builder.id, chat = 'bot:' + id, made = fs.realpathSync.native(dir) + path.sep + 'made.txt'; fs.writeFileSync(made, 'x');
  const first = database(db => { const run = Number(db.prepare("INSERT INTO runs(bot_id,thread,prompt,status,source) VALUES(?,?,'x','done','user')").run(id, chat).lastInsertRowid); db.prepare("INSERT INTO file_changes(run_id,bot_id,path,place,before_sha,after_sha) VALUES(?,?,?,?,NULL,?)").run(run, id, made, made.toLowerCase(), createHash('sha256').update('x').digest('hex')); return run; }), next = await seedOwnedRun(id, chat);
  const done = await api(`/api/runs/${first}/changes/undo`, 'POST', {paths: [made]}); assert.equal(done.value.files[0].state, 'undone', JSON.stringify(done.value)); assert.equal(fs.existsSync(made), false); assert.match(database(db => db.prepare('SELECT prompt FROM run_context WHERE run_id=?').get(next).prompt), /The owner undid your changes to .*made\.txt from task #/);
  for (const [body, status] of [[{}, 400], [{paths: []}, 400], [{paths: [1]}, 400]]) assert.equal((await api(`/api/runs/${first}/changes/undo`, 'POST', body)).status, status); assert.equal((await api(`/api/runs/${first}/changes/else`, 'POST', {paths: [made]})).status, 404);
});
