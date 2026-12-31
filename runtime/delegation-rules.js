import path from 'node:path';
import {isClaudeTier} from './provider-catalog.js';

const ACTIVE = new Set(['queued', 'routing', 'running', 'waiting_local', 'waiting_cloud', 'waiting_approval', 'waiting_input', 'waiting_tool']);
const FINISHED = new Set(['done', 'error', 'stopped', 'needs_review', 'paused', 'interrupted']);

// The owner's rule: once a task's work is in a project, every further delegation in that
// task stays in that project. The task is the whole tree under its top-level run. Agents
// with no project are shared and can be asked by any task. Returns the conflict or null.
export function projectConflict(query, runId, targetBotId) {
  const target = query('SELECT b.project_id, p.name FROM bots b LEFT JOIN agent_projects p ON p.id=b.project_id WHERE b.id=?').get(targetBotId);
  if (!target || target.project_id == null) return null;
  let root = Number(runId);
  for (let guard = 0; guard < 100; guard++) {
    const parent = query('SELECT parent_run FROM runs WHERE id=?').get(root)?.parent_run;
    if (parent == null) break;
    root = parent;
  }
  const projects = query(`WITH RECURSIVE tree(id) AS (SELECT ? UNION SELECT r.id FROM runs r JOIN tree t ON r.parent_run=t.id)
    SELECT DISTINCT b.project_id, p.name FROM tree JOIN runs r ON r.id=tree.id JOIN bots b ON b.id=r.bot_id
    LEFT JOIN agent_projects p ON p.id=b.project_id WHERE b.project_id IS NOT NULL ORDER BY r.id`).all(root);
  const other = projects.find(p => p.project_id !== target.project_id);
  return other ? { project: other.name, projectId: other.project_id, targetProject: target.name } : null;
}

// Who can do the same work inside the rule: agents of the task's project or of no project, the
// ones with the same role and the most of the same tools first. Without this a coordinator had
// to guess, because it cannot see which agents have no project.
export function alternativeWorkers(query, projectId, targetBotId, limit = 6) {
  const tools = row => { try { return new Set(JSON.parse(row.tools || '[]')); } catch { return new Set(); } };
  const target = query('SELECT id,template,tools FROM bots WHERE id=?').get(targetBotId); if (!target) return [];
  const wanted = tools(target);
  return query('SELECT b.id,b.name,b.template,b.tools,p.name AS project FROM bots b LEFT JOIN agent_projects p ON p.id=b.project_id WHERE b.id<>? AND (b.project_id IS NULL OR b.project_id=?)').all(targetBotId, projectId)
    .filter(row => row.template && row.template !== 'orchestrator' && (row.template !== 'builder' || target.template === 'builder')) // a builder does not review
    .map(row => { const own = tools(row); return { row, same: row.template === target.template, shared: [...wanted].filter(name => own.has(name)).length }; })
    .filter(entry => entry.same || entry.shared >= wanted.size * 0.6)
    .sort((a, b) => b.same - a.same || b.shared - a.shared || a.row.id - b.row.id).slice(0, limit)
    .map(({ row }) => ({ id: row.id, name: row.name, role: row.template, project: row.project || null }));
}

// Who may collect a delegated task's result: the run that delegated it, or - once both have
// finished - a later run of the same worker. Otherwise a result is stranded when the
// delegating task ends first, since no other run may collect it.
export function collectable({ child, parent, runId, botId }) {
  if (!child) return null;
  if (child.parent_run === runId) return 'own';
  if (parent && parent.bot_id === botId && FINISHED.has(parent.status) && FINISHED.has(child.status)) return 'orphan';
  return null;
}

// Absolute files a write tool would change. Reads (a shared note without content) change none.
// at: how the task that runs finds a relative path (its project folder or the folder of its agent).
export function writeTargets(name, args, { botDir, sharedRoot, at = file => path.resolve(botDir, file) }) {
  if (name === 'shared_note' && args?.content !== undefined && typeof args.key === 'string') return [path.resolve(sharedRoot, args.key)];
  if (name === 'write_file' && typeof args?.path === 'string') return [at(args.path)];
  if (name === 'apply_patch' && Array.isArray(args?.edits)) return args.edits.filter(e => typeof e?.path === 'string').map(e => at(e.path));
  return [];
}

// A file a running task's check is pinned to (by hash) must not change under it, or that
// check can never pass again. Returns the pinning run and path, or null.
export function pinnedByActiveTask(query, runId, targets) {
  if (!targets.length) return null;
  const norm = p => path.resolve(p).toLowerCase();
  const wanted = new Map(targets.map(t => [norm(t), t]));
  for (const row of query(`SELECT b.run, b.binding, r.status FROM required_completion_bindings b JOIN runs r ON r.id=b.run WHERE b.run<>?`).all(Number(runId))) {
    if (!ACTIVE.has(row.status)) continue;
    let contract; try { contract = JSON.parse(row.binding)?.contract; } catch { continue; }
    for (const pin of [...(contract?.inputPins || []), ...(contract?.sourcePins || [])]) {
      if (typeof pin?.path === 'string' && wanted.has(norm(pin.path))) return { run: row.run, path: wanted.get(norm(pin.path)) };
    }
  }
  return null;
}

// A folder that a running task still writes to is not finished: a review of it, or a second change to
// it, has to wait. (Task 3162 took two repairs for done and sent QA to the folder that its Builder was
// still working in.) Names are compared whole, so ".../v5" is not ".../v5-1".
export function folderInWork(query, runId, text) {
  const plain = value => String(value).replaceAll('\\\\', '/').replaceAll('\\', '/').toLowerCase(), said = plain(text);
  for (const row of query(`SELECT b.run, b.binding, r.status, w.name FROM required_completion_bindings b JOIN runs r ON r.id=b.run JOIN bots w ON w.id=r.bot_id WHERE b.run<>?`).all(Number(runId))) {
    if (!ACTIVE.has(row.status)) continue;
    let folder; try { folder = JSON.parse(row.binding)?.contract?.outputRoot; } catch { continue; }
    if (typeof folder !== 'string' || !folder) continue;
    const root = plain(folder).replace(/\/+$/, '');
    for (let at = said.indexOf(root); at >= 0; at = said.indexOf(root, at + 1)) if (!/^(?:[\w-]|\.\w)/.test(said.slice(at + root.length))) return { run: row.run, worker: row.name, folder };
  }
  return null;
}

// The same assignment, word for word and with the same files, that this run already got back completed. It is
// shown once, with what ended since; sent again it starts, because the work it looks at may have changed.
// (Task 3162 had every review when it gave two of them out again: its own plan was an hour old.)
export function alreadyDone(query, runId, contract, prompt) {
  const same = JSON.stringify(contract), rows = query(`SELECT r.id, r.prompt, r.ended_at, w.name, b.binding FROM runs r JOIN bots w ON w.id=r.bot_id LEFT JOIN required_completion_bindings b ON b.run=r.id WHERE r.parent_run=? AND r.status='done' ORDER BY r.id`).all(Number(runId));
  const prior = rows.filter(row => { try { return row.prompt === prompt && JSON.stringify(JSON.parse(row.binding)?.contract) === same; } catch { return false; } }).at(-1);
  if (!prior) return null;
  const shown = query("SELECT result FROM tool_calls WHERE run_id=? AND name='ask_worker' AND state='done' ORDER BY rowid DESC LIMIT 40").all(Number(runId))
    .some(call => { try { const r = JSON.parse(call.result); return r.code === 'already_completed' && r.completedRun === prior.id; } catch { return false; } });
  if (shown) return null;
  const reply = query("SELECT body FROM messages WHERE run_id=? AND kind='text' AND author<>'user' ORDER BY id DESC LIMIT 1").get(prior.id)?.body;
  const since = rows.filter(row => row.id !== prior.id && row.ended_at >= prior.ended_at).map(row => `#${row.id} (${row.name})`);
  return { code: 'already_completed', completedRun: prior.id, result: String(reply || '').replace(/\s+/g, ' ').trim().slice(0, 700),
    error: `${prior.name} already completed exactly this assignment as task #${prior.id}. Nothing was started. ` + (since.length ? `Completed after it: ${since.slice(-12).join(', ')}. ` : 'No other task of yours was completed after it. ') +
      'Use its result and correct your plan. Only when the work it looked at has changed since, send the same call once more; then it starts.' };
}

// Tasks that this run delegated and that are still going on.
export const activeChildren = (query, runId) => query('SELECT r.id, r.status, w.name FROM runs r JOIN bots w ON w.id=r.bot_id WHERE r.parent_run=? ORDER BY r.id').all(Number(runId))
  .filter(row => ACTIVE.has(row.status)).map(row => ({ runId: row.id, worker: row.name, status: row.status }));

// The settings as they apply to one agent: when the owner lists the agents that may use ChatGPT and
// Claude, both count as switched off for every other agent.
export function agentSettings(botId, c) {
  const allowed = c?.routing?.cloudBotIds;
  if (!Array.isArray(allowed) || allowed.includes(Number(botId))) return c;
  return { ...c, cloud: { ...c.cloud, enabled: false }, claude: { ...c.claude, enabled: false } };
}

// A cloud provider the owner switched off in settings is never used, including when a
// resumed task would keep the provider it had before.
export function providerOff(tier, c) {
  if (tier === 'local') return '';
  if (isClaudeTier(tier)) return c?.claude?.enabled === false ? 'Claude is turned off in settings' : '';
  return c?.cloud?.enabled === false ? 'ChatGPT is turned off in settings' : '';
}
