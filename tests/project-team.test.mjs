// The team of a project (runtime/project-team.js): complete from the start, able to grow within limits.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {taskServer, call} from './helpers/task-server.mjs';
import {sidebarFixture} from './helpers/sidebar-fixture.mjs';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nimbus-project-team-')); process.env.NIMBUS_DATA = dir; process.env.NIMBUS_CONFIG = path.join(dir, 'config.json'); fs.writeFileSync(process.env.NIMBUS_CONFIG, JSON.stringify({local: {enabled: true, managed: {enabled: false}}}));
const {db, q} = await import('../db.js'), P = await import('../runtime/projects.js'), T = await import('../runtime/project-team.js'), {createThread} = await import('../runtime/threads.js');
test.after(() => { db.close(); fs.rmSync(dir, {recursive: true, force: true}); });
const root = T.addAgent(T.template('orchestrator')), team = id => q('SELECT * FROM bots WHERE project_id=? ORDER BY id').all(id), bot = id => q('SELECT * FROM bots WHERE id=?').get(id);

test('a project begins with its Orchestrator, Builder, QA and Automation; what is there already is not doubled', () => {
  const p = P.createProject({name: 'Garden'}); assert.deepEqual(team(p.id).map(b => [b.name, b.template, b.parent_bot_id]), [['Garden Orchestrator', 'orchestrator', root], ['Garden Builder', 'builder', p.orchestrator_bot_id], ['Garden QA Engineer', 'qa-engineer', p.orchestrator_bot_id], ['Garden Automation Engineer', 'automation-engineer', p.orchestrator_bot_id]]);
  assert.ok(team(p.id).every(b => b.model_waterfall === '["local"]'), 'only the owner’s own models'); assert.ok(team(p.id).every(b => !b.added_by));
  const mine = T.addAgent(T.template('builder'), {parentId: root, name: 'My Builder'}), second = P.createProject({name: 'Shed', member_ids: [mine]}); assert.deepEqual(team(second.id).filter(b => b.template === 'builder').map(b => b.name), ['My Builder']); assert.equal(second.member_ids.length, 4);
  assert.deepEqual(T.completeTeam(p), [], 'nothing is missing'); q('DELETE FROM bots WHERE name=?').run('Garden Builder'); assert.equal(T.completeTeam(p).length, 1); assert.equal(P.createProject({name: 'Garden'}).member_ids.map(id => bot(id).name).join(), 'Garden Orchestrator 2,Garden Builder 2,Garden QA Engineer 2,Garden Automation Engineer 2', 'no two agents have the same name');
});
test('when a part of it fails, nothing is left of a new project', () => {
  const before = [q('SELECT COUNT(*) n FROM bots').get().n, q('SELECT COUNT(*) n FROM agent_projects').get().n, fs.readdirSync(path.join(dir, 'projects')).length];
  assert.throws(() => P.createProject({name: 'Broken', member_ids: [99999]}), /not found/); assert.throws(() => P.createProject({name: 'Broken'}, {checkLead: () => { throw new Error('no coordinator now'); }}), /no coordinator now/);
  assert.deepEqual([q('SELECT COUNT(*) n FROM bots').get().n, q('SELECT COUNT(*) n FROM agent_projects').get().n, fs.readdirSync(path.join(dir, 'projects')).length], before);
});
test('its Orchestrator adds specialists only here, only from profiles, after looking at whom it has, and up to a number', () => {
  const p = P.createProject({name: 'Limits'}), lead = bot(p.orchestrator_bot_id), notes = [], ask = (args, who = lead) => T.projectTeam(who, args, {note: x => notes.push(x)}), want = {action: 'add', profile: 'data-analyst', name: 'Soil  Analyst', focus: 'Reads soil reports.', reason: 'Every bed needs a report'};
  for (const other of [bot(root), team(p.id)[1]]) assert.throws(() => ask(want, other), /Only the Orchestrator of a project/);
  for (const bad of [{profile: 'orchestrator'}, {profile: 'github-coordinator'}, {profile: 'nobody'}]) assert.throws(() => ask({...want, ...bad}), /profile must be one of/); assert.throws(() => ask({...want, reason: ''}), /reason is required/); assert.throws(() => ask({...want, focus: 'x'.repeat(1501)}), /at most 1500/);
  const made = ask(want), row = bot(made.added.id); assert.equal(row.name, 'Soil Analyst'); assert.equal(row.project_id, p.id); assert.equal(row.parent_bot_id, lead.id); assert.equal(row.added_by, lead.id); assert.equal(row.model_waterfall, '["local"]'); assert.deepEqual(JSON.parse(row.tools), T.template('data-analyst').tools, 'the tools of the profile, no more'); assert.match(row.instructions, /Your specialisation\nReads soil reports\./); assert.deepEqual(notes, ['Limits Orchestrator added Soil Analyst to the team: Every bed needs a report']);
  const again = ask({...want, name: 'Another'}); assert.equal(again.code, 'use_existing_agent'); assert.equal(again.existing[0].name, 'Soil Analyst'); assert.equal(ask({...want, profile: 'builder', name: 'B2'}).code, 'use_existing_agent');
  for (let n = 1; n < T.MOST_ADDED; n++) assert.ok(ask({...want, name: 'Helper ' + n, whyNotExisting: 'Another field'}).added); assert.equal(ask({...want, name: 'One more', whyNotExisting: 'x'}).code, 'ask_owner'); assert.equal(ask({action: 'list'}).added, T.MOST_ADDED);
  P.updateProject(p.id, {archived: true}); assert.throws(() => ask({action: 'list'}), /Only the Orchestrator/);
});
test('deleting a project keeps the team, or takes it along with its chats; the folder always stays', () => {
  const p = P.createProject({name: 'Gone'}), [lead, builder] = team(p.id), outside = T.addAgent(T.template('researcher'), {parentId: builder.id, name: 'Outside'}), thread = 't:' + createThread(builder.id, 'X').id;
  for (const key of ['bot:' + builder.id, thread]) q("INSERT INTO messages(thread,author,kind,body) VALUES(?,'user','text','hello')").run(key); q("INSERT INTO runs(bot_id,thread,prompt,status) VALUES(?,?,'x','running')").run(builder.id, thread);
  assert.throws(() => P.deleteProject(p.id, {deleteTeam: true}), /Gone Builder is still working/); assert.ok(bot(lead.id)); q("UPDATE runs SET status='paused' WHERE thread=?").run(thread);
  const stopped = []; assert.equal(P.deleteProject(p.id, {deleteTeam: true, stop: id => stopped.push(id)}).deleted, 4); assert.equal(stopped.length, 1); assert.equal(bot(lead.id), undefined); assert.equal(q('SELECT COUNT(*) n FROM messages WHERE thread IN (?,?)').get('bot:' + builder.id, thread).n, 0); assert.equal(bot(outside).parent_bot_id, root); assert.ok(fs.existsSync(p.working_dir));
  const kept = P.createProject({name: 'Kept'}); P.deleteProject(kept.id); assert.equal(q("SELECT COUNT(*) n FROM bots WHERE name LIKE 'Kept %' AND project_id IS NULL").get().n, 4);
});
test('older projects get a folder and the missing agents, once, and only when told to', () => {
  const p = P.createProject({name: 'Old'}), ids = team(p.id).map(b => b.id); q('DELETE FROM bots WHERE id IN (?,?)').run(ids[1], ids[3]); q('UPDATE agent_projects SET working_dir=NULL WHERE id=?').run(p.id); const all = () => JSON.stringify(q('SELECT * FROM bots ORDER BY id').all()), before = all();
  const plan = P.completeProjects({main: true}), mine = plan.projects.find(x => x.project === p.id); assert.deepEqual(mine, {project: p.id, name: 'Old', folder: true, agents: ['Old Builder', 'Old Automation Engineer']}); assert.deepEqual(plan.main, ['Main Builder', 'Main QA Engineer', 'Main Automation Engineer']); assert.equal(all(), before, 'saying it changes nothing');
  const done = P.completeProjects({main: true, apply: true}); assert.ok(all().startsWith(before.slice(0, -1)), 'nobody who was there is changed'); assert.ok(fs.statSync(P.projectView(p.id).working_dir).isDirectory()); assert.ok(done.added.filter(b => b.name.startsWith('Main ')).every(b => b.project_id === null && b.parent_bot_id === root));
  const again = P.completeProjects({main: true, apply: true}); assert.deepEqual([again.projects, again.main, again.added], [[], [], []]);
});
test('end to end: the tool is offered to the Orchestrator of the project alone, and the new agent takes work at once', {timeout: 90000}, async t => {
  const names = body => (body.tools || []).map(x => x.function.name), last = (messages, name) => { const ids = new Set(messages.flatMap(m => m.tool_calls || []).filter(c => c.function.name === name).map(c => c.id)), m = messages.filter(m => m.role === 'tool' && ids.has(m.tool_call_id)).at(-1); return m && JSON.parse(m.content); }, offered = {};
  const s = await taskServer(t, (messages, body) => {
    const all = JSON.stringify(messages); if (all.includes('Task from ')) return {content: 'TASTED'}; offered[all.includes('MAIN') ? 'main' : 'lead'] = names(body).includes('project_team'); if (all.includes('MAIN')) return {content: 'main'};
    const made = last(messages, 'project_team'), asked = last(messages, 'ask_worker'), got = last(messages, 'worker_result');
    return !made ? call('project_team', {action: 'add', profile: 'researcher', name: 'Taster', focus: 'Tastes.', reason: 'Somebody has to taste'}) : !made.added ? {content: JSON.stringify(made)} : !asked ? call('ask_worker', {to: String(made.added.id), task: 'Taste it', executionScope: 'conversation'}) : got?.status !== 'done' ? call('worker_result', {runId: asked.runId}) : {content: 'DONE ' + got.reply};
  });
  const main = await s.api('POST', '/api/templates/orchestrator/add', {}), project = await s.api('POST', '/api/projects', {name: 'Kitchen'}), {key} = await s.api('POST', '/api/threads', {botId: project.orchestrator_bot_id});
  assert.equal(await s.say(key, 'Cook'), 'DONE TASTED'); assert.equal(await s.say('bot:' + main.id, 'MAIN'), 'main'); assert.deepEqual(offered, {lead: true, main: false});
  assert.ok((await s.api('GET', '/api/threads/' + encodeURIComponent(key) + '/messages')).some(m => m.body === 'Kitchen Orchestrator added Taster to the team: Somebody has to taste')); assert.equal(s.database(db => db.prepare("SELECT project_id FROM runs WHERE bot_id=(SELECT id FROM bots WHERE name='Taster')").get().project_id), project.id);
});
test('without local models the team uses what is connected; deleting over HTTP needs a clear choice', async t => {
  const {api, database} = await sidebarFixture(t), made = (await api('/api/projects', 'POST', {name: 'Cloudy'})).value; assert.equal(database(db => db.prepare('SELECT COUNT(*) n FROM bots WHERE project_id=? AND model_waterfall IS NULL').get(made.id).n), 4);
  assert.equal((await api('/api/projects/' + made.id, 'DELETE', {delete_team: 'yes'})).status, 400); assert.equal((await api('/api/projects/' + made.id, 'DELETE', {delete_team: true})).value.deleted, 4); assert.equal((await api('/api/state')).value.bots.some(b => b.name.startsWith('Cloudy')), false);
});
