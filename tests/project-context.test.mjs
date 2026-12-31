// The tasks of a project work in its folder and know its notes (runtime/project-context.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {taskServer, call} from './helpers/task-server.mjs';
import {compileRequiredCompletion} from '../runtime/required-completion.js';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nimbus-project-context-')); process.env.NIMBUS_DATA = dir;
const {db, q} = await import('../db.js'), C = await import('../runtime/project-context.js'), {insertQueuedRun} = await import('../runtime/run-create.js');
test.after(() => { db.close(); fs.rmSync(dir, {recursive: true, force: true}); });
const sha = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

test('a new folder is one of its own, and paths start in the folder of the task', () => {
  const one = C.newProjectFolder('Gärten & Beete!'), two = C.newProjectFolder('Gärten & Beete!'); assert.equal(path.basename(one), 'garten-beete'); assert.equal(path.basename(two), 'garten-beete-2'); assert.equal(path.basename(C.newProjectFolder('计划')), 'project');
  const home = path.join(dir, 'home'); fs.mkdirSync(home); fs.writeFileSync(path.join(home, 'old.txt'), 'x');
  assert.equal(C.taskPath(home, one, 'a/b.txt'), path.join(one, 'a', 'b.txt')); assert.equal(C.taskPath(home, one, path.join(home, 'x')), path.join(home, 'x'));
  for (const name of ['MEMORY.md', './memory.md', 'AGENTS.md']) assert.equal(path.dirname(C.taskPath(home, one, name)), home, name + ' stays with the agent'); assert.equal(C.taskPath(home, one, 'docs/MEMORY.md'), path.join(one, 'docs', 'MEMORY.md'));
  assert.equal(C.taskPath(home, one, 'old.txt', {reading: true}), path.join(home, 'old.txt'), 'what it saved earlier is still found'); assert.equal(C.taskPath(home, one, 'old.txt'), path.join(one, 'old.txt'), 'but it writes in the project');
  assert.equal(C.taskFolder({work_folder: one}, home), one); assert.equal(C.taskFolder({work_folder: path.join(dir, 'gone')}, home), home); assert.equal(C.taskFolder({}, home), home);
});
test('a task keeps the project it was given out in; helpers join it; older tasks and tool building stay outside', () => {
  const bot = name => Number(q('INSERT INTO bots(name) VALUES(?)').run(name).lastInsertRowid), lead = bot('Lead'), shared = bot('Shared'), folder = C.newProjectFolder('P');
  const project = Number(q('INSERT INTO agent_projects(name,brief,working_dir,orchestrator_bot_id,created_at) VALUES(?,?,?,?,1)').run('P', 'Beds', folder, lead).lastInsertRowid); q('UPDATE bots SET project_id=? WHERE id=?').run(project, lead);
  const run = args => { const id = insertQueuedRun(db, {thread: 'bot:' + args.botId, prompt: 'x', ...args}); return q('SELECT * FROM runs WHERE id=?').get(id); }, first = run({botId: lead}), helper = run({botId: shared, parentRun: first.id});
  assert.deepEqual([first.project_id, first.work_folder], [project, folder]); assert.deepEqual([helper.project_id, helper.work_folder], [project, folder]); assert.equal(run({botId: shared}).project_id, null); assert.equal(run({botId: lead, parentRun: first.id, source: 'tool-development'}).work_folder, null);
  q('UPDATE agent_projects SET working_dir=NULL WHERE id=?').run(project); assert.equal(q('SELECT work_folder FROM runs WHERE id=?').get(first.id).work_folder, folder, 'a change of the settings does not move a running task');
  C.writeNotes(project, 'The shed is GREEN'); const home = path.join(dir, 'home2'), note = (r, id) => C.projectNote(r, q('SELECT * FROM bots WHERE id=?').get(id), home);
  assert.match(note(first, lead), /The shed is GREEN[\s\S]*You keep these notes/); assert.match(note(helper, shared), /Beds[\s\S]*You help this project[\s\S]*Lead \(id \d+\)[\s\S]*do not change them yourself/); assert.equal(C.projectNote({}, {id: shared}, home), '');
  C.writeNotes(project, 'x'.repeat(9000)); assert.match(note(first, lead), /shortened here; all 9000 characters/); assert.ok(note(first, lead).length < 7600);
});
test('results of a project may stand in its folder, and nowhere else', () => {
  const folder = C.newProjectFolder('R'), own = path.join(dir, 'own'), input = path.join(dir, 'in.txt'), check = path.join(dir, 'c.test.mjs'); fs.writeFileSync(input, 'x'); fs.writeFileSync(check, "import test from 'node:test'; import fs from 'node:fs'; test('x', () => fs.readFileSync(process.env.OUT));");
  const at = root => ({version: 2, outputRoot: root, inputPins: [{path: input, sha256: sha(input)}], sourcePins: [{path: check, sha256: sha(check)}], outputs: [path.join(root, 'a.md')], steps: [{id: 'c', check: {args: {runner: 'node_test', path: dir, files: [check]}, assertions: [{path: 'pass', equals: true}]}}]});
  assert.throws(() => compileRequiredCompletion('execution', at(path.join(dir, 'else', 'x')), [own, folder]), /project folder/); assert.throws(() => compileRequiredCompletion('execution', at(path.join(folder, 'x')), own), /strictly within target owned/); assert.throws(() => compileRequiredCompletion('execution', at(folder), [own, folder]), /strictly within/);
  assert.equal(compileRequiredCompletion('execution', at(path.join(folder, 'x')), [own, folder]).outputRoot, path.join(folder, 'x'));
});
test('the files of a project: newest first, without the inside of tools, and never endlessly', async () => {
  const folder = C.newProjectFolder('F'); for (const [f, at] of [['old.md', 1e9], ['sub/new.md', 2e9], ['node_modules/x.js', 3e9], ['.git/config', 3e9]]) { const file = path.join(folder, f); fs.mkdirSync(path.dirname(file), {recursive: true}); fs.writeFileSync(file, f); fs.utimesSync(file, at, at); }
  const all = await C.projectFiles(folder); assert.deepEqual(all.files.map(f => f.path), ['sub/new.md', 'old.md']); assert.equal(all.partly, false); assert.equal((await C.projectFiles(folder, {most: 1})).partly, true); assert.equal((await C.projectFiles(path.join(dir, 'none'))).missing, true);
});

test('end to end: the Orchestrator gives work to its Builder, the result lands in the folder of the project, and the next thread knows the notes', {timeout: 110000}, async t => {
  const has = (messages, text) => JSON.stringify(messages).includes(text), result = (messages, name) => { const ids = new Set(messages.flatMap(m => m.tool_calls || []).filter(c => c.function.name === name).map(c => c.id)); const found = messages.filter(m => m.role === 'tool' && ids.has(m.tool_call_id)).at(-1); try { return found && JSON.parse(found.content); } catch { return found; } };
  let plan; const s = await taskServer(t, messages => {
    if (has(messages, 'Task from ')) return !result(messages, 'write_file') ? call('write_file', {path: 'plan-1/plan.md', content: 'ten beds'}) : !result(messages, 'exec_command') ? call('exec_command', {command: '(Get-Location).Path', yieldMs: 9000}) : !result(messages, 'run_checks') ? call('run_checks', plan.steps[0].check.args) : !result(messages, 'read_file') ? call('read_file', {path: 'plan-1/plan.md'}) : {content: 'BUILT'};
    if (!has(messages, 'Build the plan')) return {content: 'OTHER THREAD'};
    const asked = result(messages, 'ask_worker'), got = result(messages, 'worker_result');
    return !asked ? call('ask_worker', {to: 'Bed Builder', task: 'Write the plan', executionScope: 'execution', completionDescriptor: plan}) : !asked.runId ? {content: 'REFUSED ' + JSON.stringify(asked)} : got?.status !== 'done' ? call('worker_result', {runId: asked.runId}) : !result(messages, 'shared_note') ? call('shared_note', {key: 'projects/1/current.md', content: 'Plan: TEN BEDS, in plan-1/plan.md'}) : {content: 'READY'};
  });
  await s.api('POST', '/api/templates/orchestrator/add', {}); const project = await s.api('POST', '/api/projects', {name: 'Garden', brief: 'Beds and a shed'}), folder = project.working_dir, lead = project.orchestrator_bot_id; assert.equal(folder, path.join(s.data, 'projects', 'garden')); assert.equal(project.id, 1);
  const builder = await s.api('POST', '/api/bots', {name: 'Bed Builder', role: 'Builds', project_id: project.id, tools: ['read_file', 'write_file', 'run_checks', 'exec_command']});
  const input = path.join(s.dir, 'wish.txt'), check = path.join(s.dir, 'check.test.mjs'); fs.writeFileSync(input, 'ten'); fs.writeFileSync(check, `import test from 'node:test'; import fs from 'node:fs'; import assert from 'node:assert'; test('plan', () => assert.match(fs.readFileSync(${JSON.stringify(path.join(folder, 'plan-1', 'plan.md'))}, 'utf8'), /ten beds/));`);
  plan = {version: 2, outputRoot: path.join(folder, 'plan-1'), inputPins: [{path: input, sha256: sha(input)}], sourcePins: [{path: check, sha256: sha(check)}], outputs: [path.join(folder, 'plan-1', 'plan.md')], steps: [{id: 'check-1', check: {args: {runner: 'node_test', path: s.dir, files: [check]}, assertions: [{path: 'pass', equals: true}]}}]};
  const one = (await s.api('POST', '/api/threads', {botId: lead})).key; assert.equal(await s.say(one, 'Build the plan. SECRET-OF-THREAD-ONE'), 'READY');
  assert.equal(fs.readFileSync(path.join(folder, 'plan-1', 'plan.md'), 'utf8'), 'ten beds'); const runs = s.database(db => db.prepare('SELECT bot_id,project_id,work_folder,status FROM runs ORDER BY id').all()); assert.deepEqual(runs.map(r => ({...r})), [lead, builder.id].map(id => ({bot_id: id, project_id: 1, work_folder: folder, status: 'done'})));
  assert.ok(s.database(db => db.prepare("SELECT result FROM tool_calls WHERE name='exec_command'").get().result).replaceAll('\\\\', '\\').toLowerCase().includes(folder.toLowerCase()), 'commands start in the folder');
  const told = JSON.stringify(s.seen.find(m => has(m, 'Task from '))); assert.match(told, /Notes of the project/); assert.match(told, /Beds and a shed/); assert.match(told, /do not change them yourself/);
  const two = (await s.api('POST', '/api/threads', {botId: lead})).key; assert.equal(await s.say(two, 'What is planned?'), 'OTHER THREAD'); const fresh = JSON.stringify(s.seen.at(-1)); assert.match(fresh, /TEN BEDS, in plan-1/); assert.doesNotMatch(fresh, /SECRET-OF-THREAD-ONE/);
  // Notes and files as the page reads them; what changed in the meantime is not overwritten.
  const notes = await s.api('GET', '/api/projects/1/notes'); assert.match(notes.text, /TEN BEDS/); await assert.rejects(s.api('PUT', '/api/projects/1/notes', {text: 'mine', was: 'old'}), {status: 409}); assert.equal((await s.api('PUT', '/api/projects/1/notes', {text: 'mine', was: notes.text})).text, 'mine');
  assert.deepEqual((await s.api('GET', '/api/projects/1/files')).files.map(f => f.path), ['plan-1/plan.md']); const file = await fetch(s.base + '/api/projects/1/file?path=plan-1%2Fplan.md', {headers: {'x-nimbus-admin': fs.readFileSync(path.join(s.data, 'admin.token'), 'utf8').trim()}}); assert.equal(await file.text(), 'ten beds'); assert.match(file.headers.get('content-disposition'), /^attachment/);
  for (const bad of ['..%2F..%2Fadmin.token', 'C:%5CWindows%5Cwin.ini', '']) await assert.rejects(s.api('GET', '/api/projects/1/file?path=' + bad), {status: 404});
  const brief = fs.readFileSync(path.join(s.data, 'bots', String(builder.id), 'AGENTS.md'), 'utf8'); assert.match(brief, /## Project: Garden/);
});
test('an agent hears of its own project and the agents without one, only the main Orchestrator of everybody', async t => {
  const s = await taskServer(t, () => ({content: 'ok'})), main = await s.api('POST', '/api/templates/orchestrator/add', {}), a = await s.api('POST', '/api/projects', {name: 'A'}), b = await s.api('POST', '/api/projects', {name: 'B'});
  const add = (name, project) => s.api('POST', '/api/bots', {name, role: 'Works', ...(project ? {project_id: project.id} : {})}), inA = await add('In A', a), inB = await add('In B', b); await add('Free', null);
  const brief = async id => { await s.api('PATCH', '/api/bots/' + id, {role: 'Works on'}); return fs.readFileSync(path.join(s.data, 'bots', String(id), 'AGENTS.md'), 'utf8').split('## Available teammates')[1].split('## Shared project context')[0]; };
  const own = await brief(inA.id); assert.match(own, /A Orchestrator/); assert.match(own, /Free/); assert.doesNotMatch(own, /In B|B Orchestrator/); const all = await brief(main.id); for (const name of ['In A', 'In B', 'Free', 'A Orchestrator', 'B Orchestrator']) assert.ok(all.includes(name), name); assert.ok(inB.id);
});
