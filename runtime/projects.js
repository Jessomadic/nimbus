// Agent projects: owner-facing folders that group agents under a Project Orchestrator.
// A project never changes an agent's history, memory, tools or model order. Its tasks work in its folder and
// know its notes (project-context.js); the folder gives no further permission.
// Not related to the project_* task-recovery tables.
import fs from 'node:fs';
import path from 'node:path';
import {db, q, parseBot, writeBotBrief} from '../db.js';
import {validateParentLink} from './hierarchy.js';
import {newProjectFolder} from './project-context.js';
import {BASELINE, template, freeName, addAgent, completeTeam, missingRoles, forgetAgent, staysLocal} from './project-team.js';

export class ProjectError extends Error {
  constructor(message, statusCode = 400) { super(message); this.name = 'ProjectError'; this.statusCode = statusCode; }
}
const fail = (message, statusCode = 400) => { throw new ProjectError(message, statusCode); };

export const PROJECT_COLORS = ['#7aa2f7', '#9ece6a', '#e0af68', '#f7768e', '#bb9af7', '#7dcfff', '#ff9e64', '#73daca'];
const isRoot = bot => bot.template === 'orchestrator' && bot.parent_bot_id == null;
const botRows = () => q('SELECT id,name,role,template,parent_bot_id,project_id FROM bots ORDER BY id').all();
const rootId = () => botRows().find(isRoot)?.id ?? null;

export function cleanName(value) {
  const name = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (!name) fail('A project needs a name');
  if (name.length > 80) fail('Project names are limited to 80 characters');
  return name;
}
export function cleanBrief(value) {
  const brief = String(value ?? '').replace(/\r\n/g, '\n').trim();
  if (brief.length > 4000) fail('The project brief is limited to 4000 characters');
  return brief;
}
export function cleanColor(value) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(value)) fail('Choose a colour as #rrggbb');
  return value.toLowerCase();
}
// Format and existence only. The path is shown to agents as context and never widens access.
export function cleanWorkingDir(value) {
  if (value == null) return null;
  if (typeof value !== 'string') fail('The working folder must be a path');
  const text = value.trim();
  if (!text) return null;
  if (text.length > 260 || /[\x00-\x1f<>"|?*]/.test(text.replace(/^[A-Za-z]:/, '')) ) fail('The working folder is not a valid Windows path');
  if (!/^[A-Za-z]:[\\/]/.test(text) && !/^\\\\[^\\/]+[\\/][^\\/]+/.test(text)) fail('The working folder must be an absolute Windows path such as C:\\Projects\\Site');
  if (text.split(/[\\/]/).includes('..')) fail('The working folder cannot contain ..');
  let stat; try { stat = fs.statSync(text); } catch { fail('The working folder does not exist: ' + text); }
  if (!stat.isDirectory()) fail('The working folder is not a directory: ' + text);
  return text;
}
function positiveIds(value, label) {
  if (!Array.isArray(value) || !value.length || value.length > 200) fail(`${label} must list 1 to 200 agent IDs`);
  const ids = value.map(Number);
  if (ids.some(id => !Number.isSafeInteger(id) || id < 1) || new Set(ids).size !== ids.length) fail(`${label} must be unique positive agent IDs`);
  return ids;
}

export function getProject(id) {
  const row = q('SELECT * FROM agent_projects WHERE id=?').get(Number(id));
  if (!row) fail('Project not found', 404);
  return row;
}
export function listProjects() {
  const members = new Map();
  for (const row of q('SELECT id,project_id FROM bots WHERE project_id IS NOT NULL ORDER BY id').all()) {
    if (!members.has(row.project_id)) members.set(row.project_id, []);
    members.get(row.project_id).push(row.id);
  }
  return q('SELECT * FROM agent_projects ORDER BY COALESCE(sort,id),id').all().map(p => ({...p, member_ids: members.get(p.id) || []}));
}
export const projectView = id => listProjects().find(p => p.id === Number(id));

function inTransaction(work) {
  db.exec('SAVEPOINT agent_projects');
  try { const result = work(); db.exec('RELEASE agent_projects'); return result; }
  catch (error) { db.exec('ROLLBACK TO agent_projects'); db.exec('RELEASE agent_projects'); throw error; }
}
// Briefs are plain files; rewrite them for everyone whose project context changed.
export function rewriteBriefs(ids) {
  for (const id of new Set(ids)) {
    const row = q('SELECT * FROM bots WHERE id=?').get(id);
    if (row) try { writeBotBrief(parseBot(row)); } catch {}
  }
}
const memberIds = projectId => q('SELECT id FROM bots WHERE project_id=?').all(projectId).map(r => r.id);

// Rule: an agent whose parent is already in the project keeps it; otherwise its parent becomes the
// Project Orchestrator. Runs inside the caller's transaction; returns the agents that changed.
function attach(project, ids) {
  const bots = botRows(), byId = new Map(bots.map(b => [b.id, b]));
  const final = new Set([...memberIds(project.id), ...ids]), changed = [];
  for (const id of ids) {
    const bot = byId.get(id);
    if (!bot) fail(`Agent ${id} was not found`, 404);
    if (isRoot(bot)) fail('The main Orchestrator stays above all projects and cannot join one');
    if (bot.project_id === project.id) continue;
    if (bot.project_id != null) fail(`${bot.name} already belongs to another project; remove it there first`, 409);
    const parent = bot.parent_bot_id != null && final.has(bot.parent_bot_id) ? bot.parent_bot_id : project.orchestrator_bot_id;
    if (parent !== bot.parent_bot_id) {
      try { validateParentLink(id, parent, bots); } catch (error) { fail(`${bot.name} cannot move into this project: ${error.message}`, 409); }
      bot.parent_bot_id = parent;
      q('UPDATE bots SET parent_bot_id=? WHERE id=?').run(parent, id);
    }
    bot.project_id = project.id;
    q('UPDATE bots SET project_id=? WHERE id=?').run(project.id, id);
    changed.push(id);
  }
  return changed;
}
// Rule: leaving a project re-parents an agent to the main Orchestrator only if its parent was
// inside the project; a parent outside the project is kept. Its own children are not touched.
function detach(project, ids) {
  const root = rootId(), inside = new Set(memberIds(project.id)), changed = [];
  for (const id of ids) {
    const bot = q('SELECT id,parent_bot_id,project_id FROM bots WHERE id=?').get(id);
    if (!bot || bot.project_id !== project.id) continue;
    const parent = bot.parent_bot_id != null && inside.has(bot.parent_bot_id) ? root : bot.parent_bot_id;
    q('UPDATE bots SET project_id=NULL, parent_bot_id=? WHERE id=?').run(parent ?? null, id);
    changed.push(id);
  }
  return changed;
}

export function addMembers(projectId, botIds) {
  const ids = positiveIds(botIds, 'bot_ids');
  const project = getProject(projectId);
  if (project.archived_at) fail('This project is archived; restore it before adding agents', 409);
  inTransaction(() => attach(project, ids));
  rewriteBriefs([...memberIds(project.id)]);
  return projectView(project.id);
}
export function removeMember(projectId, botId) {
  const project = getProject(projectId), id = Number(botId);
  if (id === project.orchestrator_bot_id) fail('The Project Orchestrator cannot be removed. Delete the project or choose another orchestrator first', 409);
  const bot = q('SELECT id,project_id FROM bots WHERE id=?').get(id);
  if (!bot) fail('Agent not found', 404);
  if (bot.project_id !== project.id) fail('That agent is not in this project', 404);
  inTransaction(() => detach(project, [id]));
  rewriteBriefs([id, ...memberIds(project.id)]);
  return projectView(project.id);
}
// project_id from the agent settings form: null removes, a number moves (leaving the old project first).
export function setBotProject(botId, projectId) {
  const bot = q('SELECT id,project_id FROM bots WHERE id=?').get(Number(botId));
  if (!bot) fail('Agent not found', 404);
  const target = projectId == null || projectId === '' ? null : Number(projectId);
  if (target !== null && (!Number.isSafeInteger(target) || target < 1)) fail('Invalid project');
  if ((bot.project_id ?? null) === target) return;
  const touched = [];
  inTransaction(() => {
    if (bot.project_id != null) {
      const old = getProject(bot.project_id);
      if (old.orchestrator_bot_id === bot.id) fail('This agent leads its project. Delete the project or choose another orchestrator first', 409);
      detach(old, [bot.id]); touched.push(...memberIds(old.id));
    }
    if (target !== null) {
      const project = getProject(target);
      if (project.archived_at) fail('This project is archived; restore it before adding agents', 409);
      attach(project, [bot.id]); touched.push(...memberIds(target));
    }
  });
  rewriteBriefs([bot.id, ...touched]);
}

// Makes the project with its folder and its whole team, or nothing at all. checkLead: the server's rules for coordinators.
export function createProject(input, {checkLead = () => {}} = {}) {
  const name = cleanName(input.name), brief = cleanBrief(input.brief), working_dir = cleanWorkingDir(input.working_dir), color = cleanColor(input.color);
  const root = rootId();
  if (root == null) fail('Set up the main Orchestrator before creating projects', 409);
  const choice = input.orchestrator ?? 'new';
  const members = input.member_ids == null ? [] : (Array.isArray(input.member_ids) ? input.member_ids.length ? positiveIds(input.member_ids, 'member_ids') : [] : fail('member_ids must be a list'));
  let projectId, folder = working_dir;
  try { inTransaction(() => {
    const sort = (q('SELECT MAX(COALESCE(sort,id)) AS m FROM agent_projects').get().m ?? 0) + 1;
    const palette = color || PROJECT_COLORS[(sort - 1) % PROJECT_COLORS.length];
    let orchestrator;
    if (choice === 'new') { checkLead(root); orchestrator = addAgent(template('orchestrator'), {parentId: root, name: freeName(`${name} Orchestrator`), role: `Leads the project ${name}: plans the work and coordinates its team`, localOnly: staysLocal()}); }
    else {
      orchestrator = Number(choice);
      if (!Number.isSafeInteger(orchestrator) || orchestrator < 1) fail('Choose "new" or an existing coordinator', 400);
      const bot = q('SELECT id,name,template,parent_bot_id,project_id FROM bots WHERE id=?').get(orchestrator);
      if (!bot) fail('Choose "new" or an existing coordinator', 400);
      if (bot.template !== 'orchestrator' || isRoot(bot)) fail('Only a non-root coordinator (Orchestrator profile) can lead a project');
      if (bot.project_id != null) fail(`${bot.name} already belongs to a project`, 409);
      if (q('SELECT 1 FROM agent_projects WHERE orchestrator_bot_id=?').get(orchestrator)) fail(`${bot.name} already leads a project`, 409);
      if (bot.parent_bot_id !== root) {
        try { validateParentLink(orchestrator, root, botRows()); } catch (error) { fail(error.message, 409); }
        q('UPDATE bots SET parent_bot_id=? WHERE id=?').run(root, orchestrator);
      }
    }
    if (members.includes(orchestrator)) fail('The orchestrator is already a member of the project');
    projectId = Number(q('INSERT INTO agent_projects (name,brief,working_dir,orchestrator_bot_id,color,sort,created_at) VALUES (?,?,?,?,?,?,unixepoch())')
      .run(name, brief, folder ||= newProjectFolder(name), orchestrator, palette, sort).lastInsertRowid);
    q('UPDATE bots SET project_id=? WHERE id=?').run(projectId, orchestrator);
    attach(getProject(projectId), members); completeTeam(getProject(projectId));
  }); } catch (error) { if (folder !== working_dir) try { fs.rmdirSync(folder); } catch {} throw error; } // only the empty folder made a moment ago
  rewriteBriefs(memberIds(projectId));
  return projectView(projectId);
}

// For projects from before every project had a folder and a whole team. Without apply it only says what is missing.
// main: also a Builder, QA and Automation Engineer for the main Orchestrator, when all of these work in projects.
export function completeProjects({apply = false, main = false} = {}) {
  const root = rootId(), plan = listProjects().filter(p => !p.archived_at).map(p => ({project: p.id, name: p.name, folder: !p.working_dir, agents: missingRoles(p).map(id => `${p.name} ${template(id).name}`)})).filter(x => x.folder || x.agents.length);
  const own = main && root != null ? BASELINE.map(template).filter(t => !q('SELECT 1 FROM bots WHERE name=? AND project_id IS NULL').get(`Main ${t.name}`)) : [], result = {applied: apply, projects: plan, main: own.map(t => `Main ${t.name}`)};
  if (!apply) return result;
  const added = []; inTransaction(() => {
    for (const x of plan) { if (x.folder) q('UPDATE agent_projects SET working_dir=? WHERE id=?').run(newProjectFolder(x.name), x.project); added.push(...completeTeam(getProject(x.project))); }
    for (const t of own) added.push(addAgent(t, {parentId: root, name: freeName(`Main ${t.name}`), localOnly: staysLocal()}));
  });
  rewriteBriefs([root, ...plan.flatMap(x => memberIds(x.project)), ...added].filter(Boolean));
  return {...result, added: added.map(id => q('SELECT id,name,project_id,parent_bot_id FROM bots WHERE id=?').get(id))};
}

export function updateProject(id, input) {
  const project = getProject(id), set = {};
  if (Object.hasOwn(input, 'name')) set.name = cleanName(input.name);
  if (Object.hasOwn(input, 'brief')) set.brief = cleanBrief(input.brief);
  if (Object.hasOwn(input, 'working_dir')) set.working_dir = cleanWorkingDir(input.working_dir) || newProjectFolder(set.name ?? project.name); // without a choice it gets one of its own
  if (Object.hasOwn(input, 'color')) set.color = cleanColor(input.color);
  if (Object.hasOwn(input, 'sort')) { if (!Number.isSafeInteger(input.sort)) fail('sort must be an integer'); set.sort = input.sort; }
  if (Object.hasOwn(input, 'archived')) {
    if (typeof input.archived !== 'boolean') fail('archived must be true or false');
    set.archived_at = input.archived ? (project.archived_at || Math.floor(Date.now() / 1000)) : null;
  }
  const keys = Object.keys(set);
  if (keys.length) q(`UPDATE agent_projects SET ${keys.map(k => `${k}=?`).join(',')} WHERE id=?`).run(...keys.map(k => set[k]), project.id);
  if (['name', 'brief', 'working_dir'].some(k => keys.includes(k))) rewriteBriefs(memberIds(project.id));
  return projectView(project.id);
}

// Members are unassigned (kept, with their parent rule applied). The orchestrator, or the whole team with its chats and
// memory of them, is deleted only on request. The folder of the project and its files always stay.
export function deleteProject(id, {deleteOrchestrator = false, deleteTeam = false, stop = () => {}} = {}) {
  const project = getProject(id), members = memberIds(project.id);
  if (typeof deleteOrchestrator !== 'boolean') fail('delete_orchestrator must be true or false');
  if (typeof deleteTeam !== 'boolean') fail('delete_team must be true or false');
  if (deleteTeam) {
    const busy = q(`SELECT DISTINCT b.name FROM runs r JOIN bots b ON b.id=r.bot_id WHERE b.project_id=? AND r.status IN ('queued','routing','running','waiting_local','waiting_cloud','waiting_approval','waiting_input','waiting_tool')`).all(project.id);
    if (busy.length) fail(`${busy.map(b => b.name).join(', ')} ${busy.length === 1 ? 'is' : 'are'} still working. Stop the tasks first`, 409);
    for (const run of q("SELECT r.id FROM runs r JOIN bots b ON b.id=r.bot_id WHERE b.project_id=? AND r.status IN ('paused','interrupted')").all(project.id)) stop(run.id);
    inTransaction(() => { q('DELETE FROM agent_projects WHERE id=?').run(project.id); for (const member of members) forgetAgent(member, {parentId: rootId(), keepChat: false}); });
    return {ok: true, members: [], deleted: members.length};
  }
  inTransaction(() => {
    detach(project, members);
    q('DELETE FROM agent_projects WHERE id=?').run(project.id);
    const lead = project.orchestrator_bot_id;
    if (deleteOrchestrator && lead != null && q('SELECT 1 FROM bots WHERE id=?').get(lead)) {
      forgetAgent(lead, {parentId: rootId()}); // its team is moved to the main Orchestrator rather than orphaned
    }
  });
  rewriteBriefs(members);
  return {ok: true, members: members.filter(m => q('SELECT 1 FROM bots WHERE id=?').get(m))};
}

// Guard for the generic agent routes.
export function assertNotProjectLead(botId, action = 'deleted') {
  const row = q('SELECT p.name FROM agent_projects p WHERE p.orchestrator_bot_id=?').get(Number(botId));
  if (row) fail(`This agent is the Project Orchestrator of "${row.name}". Delete the project (or choose another orchestrator) before it is ${action}`, 409);
}
export function assertLeadChangeAllowed(botId, fields) {
  const row = q('SELECT p.name FROM agent_projects p WHERE p.orchestrator_bot_id=?').get(Number(botId));
  if (!row) return;
  if (fields.template !== undefined && fields.template !== 'orchestrator') fail(`A Project Orchestrator must keep its coordinator profile ("${row.name}")`);
  if (Object.hasOwn(fields, 'parent_bot_id') && fields.parent_bot_id !== rootId()) fail(`A Project Orchestrator reports to the main Orchestrator ("${row.name}")`);
}
