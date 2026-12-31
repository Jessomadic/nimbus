// The team of a project. Every project has its own Orchestrator, Builder, QA and Automation from the start; its
// Orchestrator can add more specialised agents (the tool project_team). Only the owner removes agents.
import {db, q, parseBot, writeBotBrief} from '../db.js';
import {TEMPLATES, PLUGINS} from '../catalog.js';
import {defaultDisplayGroup} from '../public/agent-groups.js';
import {config} from './config.js';
import {removeThreadsOf} from './threads.js';

export const BASELINE = ['builder', 'qa-engineer', 'automation-engineer'];
export const MOST_ADDED = 8;
const COORDINATES = new Set(['orchestrator', 'github-coordinator']); // they lead others; a project has one lead
const columns = new Set(q('PRAGMA table_info(bots)').all().map(c => c.name));
for (const [name, type] of [['added_by', 'INTEGER'], ['added_reason', 'TEXT']]) if (!columns.has(name)) db.exec(`ALTER TABLE bots ADD COLUMN ${name} ${type}`);

export const template = id => TEMPLATES.find(t => t.id === id) || null;
// Agents are called by name, so no two may have the same one.
export function freeName(wanted) { const taken = new Set(q('SELECT name FROM bots').all().map(b => b.name.toLowerCase())); for (let n = 1; ; n++) { const name = wanted + (n > 1 ? ' ' + n : ''); if (!taken.has(name.toLowerCase())) return name; } }
export function addAgent(t, {parentId = null, projectId = null, name = t.name, role = t.role, focus = '', localOnly = false, addedBy = null, reason = ''} = {}) {
  const instructions = focus ? `${t.instructions}\n\n## Your specialisation\n${focus}` : t.instructions;
  const id = Number(q('INSERT INTO bots (name, role, instructions, color, effort, shape, template, approval_rules, model, default_model, tools,parent_bot_id,display_group,project_id,model_waterfall,added_by,added_reason) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(name, role, instructions, t.color, t.effort, t.shape, t.id, JSON.stringify(t.approval_rules), t.model || 'auto', t.default_model || '', JSON.stringify(t.tools), parentId, defaultDisplayGroup(t.id), projectId, localOnly ? '["local"]' : null, addedBy, reason || null).lastInsertRowid);
  for (const rt of t.routines || []) q('INSERT INTO routines (bot_id, cron, prompt) VALUES (?,?,?)').run(id, rt.cron, rt.prompt);
  const installed = new Set(q('SELECT id FROM plugins').all().map(x => x.id));
  for (const pid of t.plugins || []) { const plugin = PLUGINS.find(x => x.id === pid); if (plugin && (plugin.kind === 'builtin' || installed.has(pid))) q('INSERT OR IGNORE INTO bot_plugins VALUES (?,?)').run(id, pid); }
  return id;
}
// Agents made for a project stay on the owner's own models; the owner can change that in their settings.
export const staysLocal = () => config().local.enabled === true;
const members = projectId => q('SELECT * FROM bots WHERE project_id=? ORDER BY id').all(projectId);
// What a project lacks of the basic team, as profile ids.
export function missingRoles(project) { const there = new Set(members(project.id).map(b => b.template)); return BASELINE.filter(id => !there.has(id)); }
// Adds that and returns the new ids. The caller owns the transaction and rewrites the briefs.
export function completeTeam(project) {
  return missingRoles(project).map(id => { const t = template(id); return addAgent(t, {parentId: project.orchestrator_bot_id, projectId: project.id, name: freeName(`${project.name} ${t.name}`), localOnly: staysLocal()}); });
}

// What goes with an agent. keepChat: its first chat stays readable, as before when a single agent is deleted.
export function forgetAgent(id, {parentId = null, keepChat = true} = {}) {
  q('UPDATE bots SET parent_bot_id=? WHERE parent_bot_id=?').run(parentId, id);
  removeThreadsOf(id);
  if (!keepChat) for (const table of ['messages', 'sessions', 'worker_history']) q(`DELETE FROM ${table} WHERE thread=?`).run('bot:' + id);
  for (const sql of ['DELETE FROM bots WHERE id=?', 'DELETE FROM room_members WHERE bot_id=?', 'DELETE FROM routines WHERE bot_id=?', 'DELETE FROM bot_plugins WHERE bot_id=?']) q(sql).run(id);
}

// ----- the tool of a project's Orchestrator -----
export const leadsProject = botId => q('SELECT * FROM agent_projects WHERE orchestrator_bot_id=? AND archived_at IS NULL').get(Number(botId)) || null;
const ACTIVE = "('queued','routing','running','waiting_local','waiting_cloud','waiting_approval','waiting_input','waiting_tool')";
const view = b => ({id: b.id, name: b.name, profile: b.template || null, role: b.role, ...(b.added_by ? {addedBecause: b.added_reason} : {}), activeTasks: q(`SELECT COUNT(*) AS n FROM runs WHERE bot_id=? AND status IN ${ACTIVE}`).get(b.id).n});
const hold = (code, error, more = {}) => ({status: 'setup_hold', knownNonexecution: true, code, error, ...more});
const text = (value, label, most) => { if (typeof value !== 'string' || !value.trim()) throw new Error(`${label} is required`); const clean = value.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, ' ').trim(); if (clean.length > most) throw new Error(`${label} may have at most ${most} characters`); return clean; };
export function projectTeam(bot, args = {}, {note = () => {}, changed = () => {}} = {}) {
  const project = leadsProject(bot.id); if (!project) throw new Error('Only the Orchestrator of a project has a project team');
  const team = members(project.id), added = team.filter(b => b.added_by).length;
  if (args.action === 'list') return {project: project.name, team: team.map(view), added, mostAdded: MOST_ADDED, profiles: TEMPLATES.filter(t => !COORDINATES.has(t.id)).map(t => ({profile: t.id, role: t.role}))};
  if (args.action !== 'add') throw new Error('action must be list or add');
  const t = template(args.profile); if (!t || COORDINATES.has(t.id)) throw new Error('profile must be one of: ' + TEMPLATES.filter(x => !COORDINATES.has(x.id)).map(x => x.id).join(', '));
  const wanted = text(args.name, 'name', 60).replace(/\s+/g, ' '), focus = text(args.focus, 'focus', 1500), reason = text(args.reason, 'reason', 300);
  const alike = team.filter(b => b.template === t.id);
  if (alike.length && !String(args.whyNotExisting || '').trim()) return hold('use_existing_agent', `Your team already has ${alike.map(b => `${b.name} (id ${b.id})`).join(' and ')} with this profile. Nobody was added. Give the work to one of them. Only if none of them fits, call again with whyNotExisting.`, {existing: alike.map(view)});
  if (added >= MOST_ADDED) return hold('ask_owner', `${added} agents were already added to this project. Nobody was added. Ask the owner; they can add an agent on the page of the project.`);
  const id = addAgent(t, {parentId: project.orchestrator_bot_id, projectId: project.id, name: freeName(wanted), focus, localOnly: staysLocal(), addedBy: bot.id, reason});
  for (const b of members(project.id)) try { writeBotBrief(parseBot(b)); } catch {}
  const made = q('SELECT * FROM bots WHERE id=?').get(id);
  note(`${bot.name} added ${made.name} to the team: ${reason}`); changed();
  return {added: view(made), note: 'Give it work with ask_worker and its id. It has its own memory and knows the project and its notes.'};
}
