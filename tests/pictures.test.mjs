// Pictures on the ChatGPT plan (runtime/pictures.js). Nothing here reaches ChatGPT.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {EventEmitter} from 'node:events';
import {deflateSync, crc32} from 'node:zlib';
import {taskServer, call} from './helpers/task-server.mjs';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nimbus-pictures-')); process.env.NIMBUS_DATA = path.join(dir, 'data'); process.env.NIMBUS_CONFIG = path.join(dir, 'config.json'); fs.writeFileSync(process.env.NIMBUS_CONFIG, '{}');
const {db, q} = await import('../db.js'), P = await import('../runtime/pictures.js'), codex = await import('../runtime/codex.js'), {readUpload} = await import('../runtime/uploads.js'), {listFiles} = await import('../runtime/library.js'), {saveConfig} = await import('../runtime/config.js'); await import('../runtime/file-undo.js');
test.after(() => { db.close(); fs.rmSync(dir, {recursive: true, force: true}); });
const chunk = (type, data) => { const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8); out.writeUInt32BE(data.length); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4); return out; };
const png = (n = 40, shade = 200) => { const head = Buffer.alloc(13); head.writeUInt32BE(n); head.writeUInt32BE(n, 4); head[8] = 8; return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', head), chunk('IDAT', deflateSync(Buffer.concat(Array.from({length: n}, () => Buffer.concat([Buffer.from([0]), Buffer.alloc(n, shade)]))))), chunk('IEND', Buffer.alloc(0))]); };
const PNG = png(), signedIn = async () => ({ok: true, subscription: true, models: [{model: 'gpt-9-sol'}, {model: 'gpt-9-luna'}]});
// play(say, params) says what happens after the order.
function client(play, answers = {}) {
  const c = new EventEmitter(); c.sent = []; c.closed = 0; c.initialize = async () => c; c.send = m => c.sent.push(m); c.close = () => { c.closed++; };
  c.request = async (method, params) => { c.sent.push({method, params}); if (method === 'turn/start') setTimeout(() => play((m, p) => c.emit('message', {method: m, params: p}), params), 5); const a = {'account/rateLimits/read': {rateLimits: {primary: {usedPercent: 5}}}, 'thread/start': {thread: {id: 'thread'}}, 'turn/start': {turn: {id: 'turn'}}, ...answers}[method]; if (a instanceof Error) throw a; return a ?? {}; };
  return c;
}
const paint = (item = {result: PNG.toString('base64')}, end = {status: 'completed'}) => say => { say('item/completed', {item: {type: 'imageGeneration', ...item}}); say('item/completed', {item: {type: 'agentMessage', text: 'A square.'}}); say('turn/completed', {turn: end}); };
const ask = (c, more = {}) => P.askForPicture({description: 'A square', clientFactory: () => c, status: signedIn, ...more});

test('one picture: the smallest model passes the order on, nothing but the picture tool is allowed, and only the plan is used', async () => {
  const c = client((say, p) => { c.emit('message', {id: 7, method: 'item/tool/call', params: {}}); paint()(say, p); }), made = await ask(c, {from: ['C:\\a.png', 'C:\\b.png']});
  assert.ok(made.data.equals(PNG)); assert.deepEqual([made.ext, made.text, c.closed], ['.png', 'A square.', 1]);
  const start = c.sent.find(m => m.method === 'thread/start').params, turn = c.sent.find(m => m.method === 'turn/start').params; assert.deepEqual([start.model, start.ephemeral, start.sandbox, start.config.features.shell_tool], ['gpt-9-luna', true, 'read-only', false]);
  assert.match(turn.input[0].text, /edit the attached images[\s\S]*never draw them into the result[\s\S]*Description:\nA square$/); assert.deepEqual(turn.input.slice(1), [{type: 'localImage', path: 'C:\\a.png'}, {type: 'localImage', path: 'C:\\b.png'}]); assert.ok(c.sent.some(m => m.id === 7 && m.error), 'any other tool is refused');
});
test('Codex’s own copy is taken away after reading, and only that one', async () => {
  const own = path.join(dir, 'generated_images', 's1'), other = path.join(dir, 'mine.png'); fs.mkdirSync(own, {recursive: true}); fs.writeFileSync(path.join(own, 'x.png'), PNG); fs.writeFileSync(other, PNG);
  assert.ok((await ask(client(paint({result: '', savedPath: path.join(own, 'x.png')})))).data.equals(PNG)); assert.equal(fs.existsSync(own), false); await ask(client(paint({result: '', savedPath: other}))); assert.ok(fs.existsSync(other));
});
test('no picture: every reason in plain words, and nothing is started when the plan is spent or unknown', async () => {
  const later = Math.floor(Date.now() / 1000) + 7200, fails = async (c, match, more) => { await assert.rejects(ask(c, more), e => { assert.match(e.message, match); assert.equal(e.plain, true); return true; }); return c; };
  await fails(client(paint({result: '', failure: {type: 'usageLimitExceeded', limitId: 'img', resetsAt: later}})), /no pictures left \(free again/); await fails(client(paint({result: Buffer.from('<html>').toString('base64')})), /not a picture/); await fails(client(say => say('turn/completed', {turn: {status: 'completed'}})), /made no picture/);
  await fails(client(paint({result: ''}, {status: 'failed', error: {message: 'overloaded'}})), /overloaded/); await fails(client(() => {}), /stopped answering/, {silent: 40}); await fails(client(() => {}), /not signed in/, {status: async () => ({ok: true, subscription: false, models: []})});
  for (const [answer, match] of [[new Error('gone'), /did not say how much/], [{rateLimits: {primary: {usedPercent: 100, resetsAt: later}, credits: {hasCredits: true}}}, /credits not used/]]) { const c = await fails(client(paint(), {'account/rateLimits/read': answer}), match); assert.ok(!c.sent.some(m => m.method === 'thread/start')); }
  await fails(client(paint()), /reached its limit/); codex.clearCodexLimit(); // remembered from the spent plan
  const stop = new AbortController(), c = client(() => stop.abort(new Error('stopped by the owner'))); await assert.rejects(ask(c, {signal: stop.signal}), /stopped by the owner/); assert.equal(c.closed, 1);
});

let runs = 0; const bot = {id: 1}, folder = path.join(dir, 'work', 'pictures');
db.exec("INSERT OR IGNORE INTO bots(id,name) VALUES(1,'Painter')");
const task = (prompt = 'Paint', parent = null) => Number(q("INSERT INTO runs(bot_id,thread,status,prompt,parent_run) VALUES(1,'bot:1','running',?,?)").run(prompt, parent).lastInsertRowid);
const tool = (run, args, more = {}) => P.makeImage(args, {bot, runId: run, at: p => path.resolve(folder, p), dir: folder, ask: async o => { tool.asked = o; return {data: PNG, ext: '.png', text: 'A square.'}; }, ...more});
const note = (run, args, result) => q("INSERT INTO tool_calls(id,run_id,name,args,state,result) VALUES(?,?,'make_image',?,'done',?)").run('t' + ++runs, run, JSON.stringify(args), JSON.stringify(result));
test('the tool saves the picture under a readable name, for the chat and for Files, and never overwrites one', async () => {
  const run = task(), first = await tool(run, {description: 'A café sign, blue & white, for the shop window'}); assert.equal(first.path, path.join(folder, 'a-cafe-sign-blue-white.png')); assert.ok(fs.readFileSync(first.path).equals(PNG)); assert.deepEqual([first.shows, first.image], ['A square.', undefined]); assert.equal(first.attachment.prompt, 'A café sign, blue & white, for the shop window'); assert.equal(readUpload(first.attachment.id).size, PNG.length);
  assert.match(first.note, /attached to your answer/); const sent = await tool(task(), {description: 'For the phone'}, {phone: true}); assert.match(sent.note, /openbubbles_operation: kind attachments/); fs.rmSync(sent.path);
  const second = await tool(run, {description: 'Greener', name: 'A cafe sign, blue white', from: [first.path]}); assert.equal(path.basename(second.path), 'a-cafe-sign-blue-white-2.png'); assert.deepEqual(tool.asked.from, [first.path]); assert.deepEqual(listFiles({kind: 'media'}).files.map(f => f.name).sort(), ['a-cafe-sign-blue-white-2.png', 'a-cafe-sign-blue-white.png']);
  fs.writeFileSync(path.join(folder, 'no.png'), 'words'); assert.match((await tool(run, {description: 'x', from: 'no.png'})).error, /cannot be used/); assert.match((await tool(run, {description: ' '})).error, /Describe/); assert.match((await tool(run, {description: 'x'.repeat(4001)})).error, /under 4000/);
});
test('a failure is a result, so that the task goes on; stopping the task stops it', async t => {
  t.mock.method(console, 'error', () => {}); const taken = path.join(dir, 'a-file'); fs.writeFileSync(taken, ''); assert.match((await tool(task(), {description: 'x'}, {dir: taken})).error, /could not be saved/); assert.match((await tool(task(), {description: 'x'}, {ask: async () => { throw new Error('socket closed'); }})).error, /could not be made: socket closed/); const stop = new AbortController(); stop.abort(new Error('stop')); await assert.rejects(tool(task(), {description: 'x'}, {signal: stop.signal, ask: async () => { throw stop.signal.reason; }}), /stop/);
});
test('not for tasks that stay local, not more than ten in one task, and not when it is switched off', async () => {
  assert.match((await tool(task('Use local-only models for this'), {description: 'x'})).error, /only use local models/); const run = task(); for (let i = 0; i < P.PER_TASK; i++) note(run, {description: 'x'}, {path: 'p' + i, attachment: {id: 'a' + i}}); assert.match((await tool(run, {description: 'x'})).error, /already made 10/);
  await saveConfig({pictures: {enabled: false}}); assert.equal(P.picturesOn(), false); assert.match((await tool(task(), {description: 'x'})).error, /switched off/); await assert.rejects(async () => saveConfig({pictures: {enabled: 'yes'}}), /true or false/); await saveConfig({pictures: {enabled: true}}); await saveConfig({cloud: {enabled: false}}); assert.equal(P.picturesOn(), false); await saveConfig({cloud: {enabled: true}}); assert.equal(P.picturesOn(), true);
});
test('the answer shows the finished pictures: also those of helpers, not the drafts and not the failures', () => {
  const run = task(), helper = task('Help', run), below = task('Help more', helper), other = task(), a = n => ({path: 'C:\\w\\' + n + '.png', attachment: {id: n, name: n + '.png'}});
  note(run, {description: 'x'}, a('draft')); note(run, {description: 'x', from: ['c:/w/draft.png']}, a('final')); note(run, {description: 'x'}, {error: 'no'}); note(below, {description: 'x'}, a('deep')); note(other, {description: 'x'}, a('foreign'));
  assert.deepEqual(P.picturesOf(run).map(f => f.id), ['final', 'deep']); assert.deepEqual(P.picturesOf(below).map(f => f.id), ['deep']); assert.deepEqual(P.picturesOf(task()), []);
});

test('a whole task: asked for in a chat, painted, shown on the answer, and changed with marks', {timeout: 60000}, async t => {
  const picture = path.join(dir, 'made.png'), log = path.join(dir, 'orders.jsonl'); fs.writeFileSync(picture, PNG); fs.writeFileSync(log, ''); let offered = null, app;
  app = await taskServer(t, (messages, body) => {
    offered ??= body.tools?.some(x => x.function.name === 'make_image'); const last = messages.at(-1);
    if (last.role === 'tool' || messages.some((m, i) => m.role === 'tool' && i > messages.findLastIndex(x => x.role === 'user' && /Paint|Change/.test(JSON.stringify(x.content))))) return {content: 'Here is the picture.'};
    const asked = messages.findLast(m => m.role === 'user' && /Paint a|Change this/.test(m.content)).content, files = [...asked.matchAll(/- (.+?) \(image\/[a-z]+, \d+ bytes\)/g)].map(m => m[1]); return call('make_image', files.length ? {description: 'Make it darker', from: files, name: 'square dark'} : {description: 'A grey square', name: 'square'});
  }, {codex: {picture, log}});
  const bot = await app.api('POST', '/api/bots', {name: 'Painter', tools: ['read_file'], model: 'local', approval_rules: [], allow_rules: []}), key = 'bot:' + bot.id, route = '/api/threads/' + encodeURIComponent(key) + '/messages';
  assert.equal(await app.say(key, 'Paint a grey square'), 'Here is the picture.'); assert.equal(offered, true); const answer = (await app.api('GET', route)).findLast(m => m.author !== 'user' && m.kind === 'text'), [file] = JSON.parse(answer.files); assert.deepEqual([file.name, file.type, file.prompt], ['square.png', 'image/png', 'A grey square']);
  const r = await fetch(`${app.base}/api/files/${file.id}/square.png`, {headers: {'x-nimbus-admin': fs.readFileSync(path.join(app.data, 'admin.token'), 'utf8').trim()}}); assert.equal(r.headers.get('content-type'), 'image/png'); assert.ok(Buffer.from(await r.arrayBuffer()).equals(PNG));
  assert.ok(fs.existsSync(path.join(app.data, 'bots', String(bot.id), 'pictures', 'square.png'))); const marked = await app.api('POST', '/api/uploads', {name: 'square-marked.png', type: 'image/png', data: png(40, 90).toString('base64')});
  await app.say(key, 'Change this picture (square.png)', {files: [file.id, marked.id]}); const orders = fs.readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse); assert.equal(orders.length, 2); assert.deepEqual(orders[1].input.slice(1).map(x => path.basename(x.path)), ['square.png', 'square-marked.png']); assert.match(orders[1].input[0].text, /Make it darker$/);
  assert.equal(JSON.parse((await app.api('GET', route)).findLast(m => m.author !== 'user' && m.kind === 'text').files)[0].name, 'square-dark.png'); assert.ok(app.seen.some(list => JSON.stringify(list).includes('make_image changes a picture')), 'the agent is told how');
});
