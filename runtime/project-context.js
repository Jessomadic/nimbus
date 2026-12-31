// What a task of a project works with: the folder of the project, its shared notes, and what its agent is told about both.
// A task keeps the project and the folder it began with (runs.project_id, runs.work_folder, set in run-create.js).
import fs from 'node:fs';
import path from 'node:path';
import {q, DATA_DIR} from '../db.js';

export const NOTES_MAX = 6000;
export const notesKey = id => `projects/${Number(id)}/current.md`;
export const notesFile = id => path.join(DATA_DIR, 'shared', 'projects', String(Number(id)), 'current.md');
export function readNotes(id) { try { return fs.readFileSync(notesFile(id), 'utf8'); } catch (error) { if (error.code === 'ENOENT') return ''; throw error; } }
export function writeNotes(id, text) {
  const file = notesFile(id); fs.mkdirSync(path.dirname(file), {recursive: true});
  const part = file + '.part'; fs.writeFileSync(part, String(text).replace(/\r\n/g, '\n')); fs.renameSync(part, file); return readNotes(id);
}

const slug = name => String(name).normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'project';
// A folder of its own for a project that has none; inside data/, so it is in the backup. Never one that is there already.
export function newProjectFolder(name) {
  const root = path.join(DATA_DIR, 'projects'); fs.mkdirSync(root, {recursive: true});
  for (let n = 1; ; n++) { const folder = path.join(root, slug(name) + (n > 1 ? '-' + n : '')); try { fs.mkdirSync(folder); return folder; } catch (error) { if (error.code !== 'EEXIST') throw error; } }
}

const isFolder = folder => { try { return !!folder && fs.statSync(folder).isDirectory(); } catch { return false; } };
// Where a task works: in the folder of its project, otherwise (also when that is gone) in the folder of its agent.
export const taskFolder = (run, home) => isFolder(run?.work_folder) ? run.work_folder : home;
// An agent's memory and brief stay in its own folder. What it saved there earlier is still found when it only reads.
const PRIVATE = /^(?:\.[\\/])?(?:MEMORY|AGENTS)\.md$/i;
export function taskPath(home, folder, relative = '.', {reading = false} = {}) {
  const text = String(relative ?? '.'); if (PRIVATE.test(text)) return path.resolve(home, text);
  const file = path.resolve(folder, text); if (!reading || folder === home || fs.existsSync(file)) return file;
  const own = path.resolve(home, text); return fs.existsSync(own) ? own : file;
}

// Added to the standing brief when a task begins. The brief itself already names the project of the agent; a helper from
// outside hears here for whom it works.
export function projectNote(run, bot, home) {
  const p = run?.project_id && q('SELECT * FROM agent_projects WHERE id=?').get(run.project_id); if (!p) return '';
  const lead = q('SELECT id,name FROM bots WHERE id=?').get(p.orchestrator_bot_id), leads = p.orchestrator_bot_id === bot.id, folder = taskFolder(run, home);
  const notes = readNotes(p.id).trim(), shown = notes.length > NOTES_MAX ? notes.slice(0, NOTES_MAX) + `\n(shortened here; all ${notes.length} characters are in the shared note)` : notes;
  return `\n## The project of this task: ${p.name}\n\n`
    + (bot.project_id === p.id ? '' : `${p.brief ? p.brief + '\n' : ''}You help this project with this task. Its Orchestrator is ${lead ? `${lead.name} (id ${lead.id})` : '(none)'}.\n`)
    + (folder === home ? '' : `Project folder: ${folder}\nCommands, checks and relative file paths of this task start there. Work and results that belong to the project stay in it. Your private MEMORY.md is still ${path.join(home, 'MEMORY.md')}.\n`)
    + `Notes of the project, the same for all of its threads and helpers (shared_note, key ${notesKey(p.id)}):\n${shown || '(nothing yet)'}\n`
    + (leads ? `You keep these notes. Other threads do not see this conversation: after a decision or a result that they need, bring the notes up to date (what was decided, where things are, what is done, what is open). Replace what is outdated and stay under ${NOTES_MAX} characters.\nWhen work comes up again and again that nobody in your team is made for, project_team can add a specialised agent.\n` : 'The Orchestrator of the project keeps these notes. Report to it what belongs in them; do not change them yourself.\n');
}

// What lies in the folder of a project, newest first. Large folders are read in part, so that the page never waits for them.
const SKIP = new Set(['.git', 'node_modules', '__pycache__', '.venv', 'venv', '.next', '.cache']);
export async function projectFiles(folder, {limit = 200, most = 15000, budget = 1200} = {}) {
  if (!isFolder(folder)) return {files: [], partly: false, missing: true};
  const files = [], queue = [folder], until = Date.now() + budget; let seen = 0, partly = false;
  while (queue.length) {
    const directory = queue.shift(); let entries; try { entries = await fs.promises.readdir(directory, {withFileTypes: true}); } catch { continue; }
    for (const entry of entries) {
      if (++seen > most || Date.now() > until) { partly = true; queue.length = 0; break; }
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) { if (!SKIP.has(entry.name)) queue.push(file); }
      else if (entry.isFile()) try { const s = await fs.promises.stat(file); files.push({name: entry.name, path: path.relative(folder, file).replaceAll('\\', '/'), size: s.size, mtime: Math.round(s.mtimeMs / 1000)}); } catch {}
    }
  }
  return {files: files.sort((a, b) => b.mtime - a.mtime).slice(0, limit), total: files.length, partly, missing: false};
}
