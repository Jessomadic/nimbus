// Threads: several chats with one agent (runtime/threads.js, public/threads-ui.js).
import {artifactDirectory} from './helpers/artifact-directory.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {chromium} from 'playwright';
import {sidebarFixture} from './helpers/sidebar-fixture.mjs';
import {taskServer} from './helpers/task-server.mjs';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const chat = key => '/api/threads/' + encodeURIComponent(key) + '/messages';

test('threads over HTTP: own name, own context, own reset; the first chat stays as it is', async t => {
  const {api, database, bots, seedOwnedRun} = await sidebarFixture(t, {ownedContext: true}), id = bots.builder.id, general = 'bot:' + id;
  const history = (key, text) => database(db => db.prepare('INSERT INTO worker_history(bot_id,thread,messages) VALUES(?,?,?)').run(id, key, JSON.stringify([{role: 'user', content: text}])));
  const rows = (table, key) => database(db => db.prepare(`SELECT count(*) n FROM ${table} WHERE thread=?`).get(key).n);
  history(general, 'FIRST CHAT');
  const made = await api('/api/threads', 'POST', {botId: id}); assert.equal(made.status, 201); const key = made.value.key; assert.match(key, /^t:\d+$/);
  assert.equal((await api('/api/threads', 'POST', {botId: id})).value.key, key, 'an empty thread is used again'); assert.equal((await api('/api/threads', 'POST', {botId: 9999})).status, 404);
  // The name comes from the first message; the second one does not change it.
  const run = await seedOwnedRun(id, key), other = await seedOwnedRun(id, general);
  assert.equal((await api(chat(key), 'POST', {text: '**Compare** the backup reports of the last three weeks, please https://example.com/x'})).status, 200); await api(chat(key), 'POST', {text: 'And the week before'});
  const thread = async () => (await api('/api/state')).value.threads.find(x => 't:' + x.id === key);
  assert.equal((await thread()).title, 'Compare the backup reports of the last…');
  // What is added goes to the task of this thread, not to the one in the first chat.
  database(db => { assert.equal(db.prepare('SELECT count(*) n FROM run_context WHERE run_id=?').get(run).n, 2); assert.equal(db.prepare('SELECT count(*) n FROM run_context WHERE run_id=?').get(other).n, 0); });
  const open = (await api('/api/state')).value.openChats; assert.equal(open[key], 'waiting_approval'); assert.equal(open[general], 'waiting_approval');
  assert.equal((await api('/api/threads/' + key.slice(2), 'DELETE')).status, 409, 'an open task holds it'); assert.ok(await thread());
  // Start afresh in one chat only.
  history(key, 'SECOND CHAT'); assert.equal((await api(`/api/bots/${id}/reset`, 'POST', {thread: key})).status, 200); assert.equal(rows('worker_history', key), 0); assert.equal(rows('worker_history', general), 1);
  assert.equal((await api(`/api/bots/${id}/reset`, 'POST', {thread: 'bot:' + bots.qa.id})).status, 400); assert.equal((await api(`/api/bots/${id}/reset`, 'POST')).status, 200); assert.equal(rows('worker_history', general), 0, 'without a thread all of them, as before');
  // Local commands and /compact work in a thread too.
  assert.equal((await api(chat(key), 'POST', {text: '/effort'})).status, 200); await sleep(150); assert.ok(database(db => db.prepare("SELECT 1 FROM messages WHERE thread=? AND author='system' AND body LIKE 'Effort:%'").get(key)));
  // Renaming, the archive, and writing brings a thread back.
  const change = body => api('/api/threads/' + key.slice(2), 'PATCH', body);
  assert.equal((await change({title: '  Backup   reports '})).value.thread.title, 'Backup reports'); assert.equal((await change({title: ' '})).status, 400); assert.ok((await change({archived: true})).value.thread.archived_at);
  await api(chat(key), 'POST', {text: 'One more thing'}); assert.equal((await thread()).archived_at, null); assert.equal((await thread()).title, 'Backup reports');
  assert.ok((await api('/api/search?q=One%20more%20thing')).value.results.some(x => x.thread === key));
  assert.equal((await api(chat('t:777'), 'POST', {text: 'x'})).status, 404); assert.equal((await api(chat('bad:1'), 'POST', {text: 'x'})).status, 400);
  // What is deleted is gone, a paused task of it does not wake up, and the first chat has everything.
  await api(`/api/runs/${run}/stop`, 'POST'); for (let i = 0; i < 50 && database(db => db.prepare('SELECT status FROM runs WHERE id=?').get(run).status) !== 'stopped'; i++) await sleep(60); await sleep(200);
  const paused = database(db => Number(db.prepare("INSERT INTO runs(bot_id,thread,prompt,status,source) VALUES(?,?,'later','paused','user')").run(id, key).lastInsertRowid)), before = rows('messages', general);
  assert.equal((await api('/api/threads/' + key.slice(2), 'DELETE')).status, 200); assert.deepEqual(database(db => db.prepare('SELECT author,kind,body FROM messages WHERE thread=?').all(key)), []); assert.equal(rows('messages', general), before); assert.equal(await thread(), undefined);
  assert.equal(database(db => db.prepare('SELECT status FROM runs WHERE id=?').get(paused).status), 'stopped');
});

test('a blacked-out text leaves the name of its thread, and a deleted agent takes its threads along', async t => {
  const {api, database, bots} = await sidebarFixture(t), id = bots.qa.id;
  const {key} = (await api('/api/threads', 'POST', {botId: id})).value, message = (await api(chat(key), 'POST', {text: 'The door code is blue-horse-77 today'})).value;
  const title = () => database(db => db.prepare('SELECT title FROM threads WHERE id=?').get(Number(key.slice(2)))?.title);
  assert.equal(title(), 'The door code is blue-horse-77 today'); assert.equal((await api(`/api/messages/${message.id}/redact`, 'POST', {text: 'blue-horse-77'})).status, 200); assert.doesNotMatch(title(), /horse/); assert.match(title(), /REDACTED/);
  assert.equal((await api('/api/bots/' + id, 'DELETE')).status, 200); assert.equal(title(), undefined); assert.equal(database(db => db.prepare('SELECT count(*) n FROM messages WHERE thread=?').get(key).n), 0);
});

test('a task in a thread is only taken from the agent the thread belongs to', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nimbus-threads-')); process.env.NIMBUS_DATA = dir; const {db, q} = await import('../db.js'); t.after(() => { db.close(); fs.rmSync(dir, {recursive: true, force: true}); });
  const T = await import('../runtime/threads.js'), {insertQueuedRun} = await import('../runtime/run-create.js'), {inOwnChat} = await import('../runtime/chat-key.js');
  for (const name of ['A', 'B']) q('INSERT INTO bots(name) VALUES(?)').run(name); const key = 't:' + T.createThread(1, 'Mine').id;
  const id = insertQueuedRun(db, {botId: 1, thread: key, prompt: 'x'}); assert.ok(inOwnChat(q('SELECT * FROM runs WHERE id=?').get(id))); assert.ok(!inOwnChat({thread: 'bot:2', bot_id: 1}) && !inOwnChat({thread: 'room:1', bot_id: 1}));
  assert.throws(() => insertQueuedRun(db, {botId: 2, thread: key, prompt: 'x'}), /another agent/); assert.throws(() => insertQueuedRun(db, {botId: 1, thread: 't:99', prompt: 'x'}), /no longer exists/);
  assert.match(T.threadNote(key), /separate thread named "Mine"/); assert.equal(T.threadNote('bot:1'), ''); assert.equal(T.titleOf('```code``` '), 'New thread'); assert.deepEqual(T.openChats(), {[key]: 'queued'});
});

test('end to end: what is said in one thread is not known in another, and each one goes on where it was', {timeout: 100000}, async t => {
  const {seen, api, say} = await taskServer(t, messages => ({content: 'ANSWER ' + messages.filter(m => m.role === 'user').length}));
  const bot = await api('POST', '/api/bots', {name: 'Maker', role: 'Answers'}), general = 'bot:' + bot.id, {key} = await api('POST', '/api/threads', {botId: bot.id});
  assert.equal(await say(general, 'The secret fruit is PAPAYA'), 'ANSWER 1'); assert.equal(await say(key, 'Which colour goes with MARIGOLD?'), 'ANSWER 1', 'the thread begins at the beginning');
  assert.doesNotMatch(JSON.stringify(seen.at(-1)), /PAPAYA/); assert.match(JSON.stringify(seen.at(-1)), /This is a separate thread named/);
  assert.equal(await say(key, 'And a second one?'), 'ANSWER 2'); assert.match(JSON.stringify(seen.at(-1)), /MARIGOLD/); assert.equal(JSON.stringify(seen.at(-1)).match(/This is a separate thread named/g).length, 1, 'said once');
  assert.equal(await say(general, 'Which fruit was it?'), 'ANSWER 2'); assert.match(JSON.stringify(seen.at(-1)), /PAPAYA/); assert.doesNotMatch(JSON.stringify(seen.at(-1)), /MARIGOLD|separate thread/);
});

test('threads on the screen: start one, switch, rename, archive, find and delete it, on a computer and a phone', {timeout: 90000}, async t => {
  const {api, bots, database} = await sidebarFixture(t), browser = await chromium.launch({headless: true}); t.after(() => browser.close());
  const page = await browser.newPage({viewport: {width: 1280, height: 900}}), errors = []; page.setDefaultTimeout(6000); page.on('pageerror', e => errors.push(e.message)); page.on('dialog', d => d.accept());
  await page.goto((await api('/api/admin/login-ticket', 'POST', {})).value.url); await page.waitForSelector('.side-list'); const show = id => page.evaluate(id => { location.hash = 'bot:' + id; }, id); await show(bots.builder.id); await page.locator(`.side-item[data-key="bot:${bots.builder.id}"].active`).waitFor(); const pick = page.locator('.thread-switch'), rows = page.locator('.side-sub-item'), entry = name => page.locator('.threads-pop button', {hasText: name});
  assert.equal((await pick.innerText()).trim(), 'General'); assert.equal(await rows.count(), 0);
  await page.getByRole('button', {name: 'New thread', exact: true}).click(); await page.waitForFunction(() => /^#t:\d+$/.test(location.hash)); const key = new URL(page.url()).hash.slice(1);
  await page.fill('#msg', 'Plan the garden shed'); await page.keyboard.press('Enter'); await page.locator('.thread-switch', {hasText: 'Plan the garden shed'}).waitFor(); assert.equal(await rows.count(), 1); assert.match(await rows.first().getAttribute('class'), /active/);
  assert.equal(await page.locator(`.side-item[data-key="bot:${bots.builder.id}"].active`).count(), 0);
  assert.equal((await api('/api/runtime/config')).value.claude.enabled, false, 'a test never uses the plan of the owner');
  // Back to the first chat and again into the thread, each with its own messages and its own unsent text.
  await page.fill('#msg', 'half a sentence'); await pick.click(); await entry('General').click(); await page.locator('.thread-switch', {hasText: 'General'}).waitFor(); assert.equal(await page.inputValue('#msg'), ''); assert.equal(await page.locator('.msg.user').count(), 0);
  await rows.first().click(); await page.locator('.msg.user', {hasText: 'Plan the garden shed'}).waitFor(); assert.equal(await page.inputValue('#msg'), 'half a sentence'); await page.fill('#msg', '');
  await pick.click(); await entry('Rename').click(); await page.fill('#th-title', 'Shed'); await page.getByRole('button', {name: 'Save', exact: true}).click(); await page.locator('.thread-switch', {hasText: 'Shed'}).waitFor();
  await page.reload(); await page.locator('.thread-switch', {hasText: 'Shed'}).waitFor(); await page.locator('.msg.user', {hasText: 'Plan the garden shed'}).waitFor();
  // Found by the search in the sidebar and by Ctrl+K.
  await page.fill('#side-search', 'shed'); await page.locator('.side-sub-item', {hasText: 'Shed'}).waitFor(); await page.fill('#side-search', '');
  await show(bots.qa.id); await page.locator('.head .title', {hasText: 'QA Engineer'}).waitFor(); await page.keyboard.press('Control+k'); await page.keyboard.type('Shed'); await page.keyboard.press('Enter'); await page.locator('.thread-switch', {hasText: 'Shed'}).waitFor();
  await pick.click(); await entry('Archive').click(); await page.locator('.thread-switch', {hasText: 'General'}).waitFor(); assert.equal(await rows.count(), 0);
  await pick.click(); await entry('All threads').click(); await page.getByRole('button', {name: 'Bring back'}).click(); await page.getByRole('button', {name: 'Archive', exact: true}).waitFor(); await page.locator('[data-th-open]').click(); await page.locator('.thread-switch', {hasText: 'Shed'}).waitFor();
  // In a project: the menu of the project starts a thread with its Orchestrator, and the thread stands in the folder of the project.
  const project = (await api('/api/projects', 'POST', {name: 'Garden', brief: 'Beds and a shed'})).value, lead = project.orchestrator_bot_id; await page.locator(`[data-project-menu="${project.id}"]`).click(); await page.getByRole('button', {name: 'New thread in this project'}).click();
  await page.waitForFunction(old => /^#t:\d+$/.test(location.hash) && location.hash !== '#' + old, key); await page.locator(`[data-project="${project.id}"] .side-sub-item.active`).waitFor(); assert.equal((await api('/api/state')).value.threads.at(-1).bot_id, lead);
  await api('/api/threads/' + new URL(page.url()).hash.slice(3), 'DELETE');
  // Something new in a thread that is not open shows at its agent.
  await show(bots.qa.id); await page.locator('.head .title', {hasText: 'QA Engineer'}).waitFor(); assert.equal(await page.locator('.side-sub-item.unread').count(), 0); database(db => db.prepare("INSERT INTO messages(thread,author,kind,body) VALUES(?,?,'text','The shed is ready')").run(key, String(bots.builder.id))); await api('/api/bots/' + bots.qa.id, 'PATCH', {role: 'Checks'}); await page.locator('.side-sub-item.unread', {hasText: 'Shed'}).waitFor();
  await page.locator('[data-act="home"]').click(); await page.locator('.home-card', {hasText: 'Unread'}).locator('.home-row', {hasText: 'Builder › Shed'}).waitFor();
  await page.setViewportSize({width: 390, height: 844}); await show(bots.builder.id); await page.locator('.head .title', {hasText: 'Builder'}).waitFor(); await page.reload(); await page.locator('[data-act="menu"]').click(); await page.locator('.side-sub-item', {hasText: 'Shed'}).click(); await page.locator('.thread-switch', {hasText: 'Shed'}).waitFor();
  const box = await pick.boundingBox(); assert.ok(box.height >= 36 && box.x + box.width <= 390); assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)); await page.screenshot({path: path.join(artifactDirectory('threads'), 'phone.png')});
  // A thread with an open task stays, and the reason is shown (the server's part is in the test over HTTP).
  await page.route('**/api/threads/' + key.slice(2), route => route.fulfill({status: 409, json: {error: 'A task is still open in this thread. Stop it first.'}}), {times: 1});
  await pick.click(); await entry('Delete').click(); await page.getByText('A task is still open in this thread. Stop it first.').waitFor(); assert.match(page.url(), /#t:/); assert.ok((await api('/api/state')).value.threads.some(x => 't:' + x.id === key));
  database(db => db.prepare("UPDATE runs SET status='done'").run());
  await pick.click(); await entry('Delete').click(); await page.locator('.thread-switch', {hasText: 'General'}).waitFor(); assert.equal((await api('/api/state')).value.threads.length, 0); assert.deepEqual(errors, []);
});
