import { DatabaseSync } from 'node:sqlite';
import {OB_SCHEMA} from './runtime/openbubbles-store.js';
import fs from 'node:fs';
import path from 'node:path';
import {buildWorkerBrief} from './runtime/prompts.js';
import {defaultDisplayGroup} from './public/agent-groups.js';
import {ensureJournalIndexes} from './runtime/journal-indexes.js';
import {ensureDelegationScopeSchema} from './runtime/delegation-scope.js';
import {config} from './runtime/config.js';

export { DATA_DIR } from './runtime/data-dir.js';
import { DATA_DIR } from './runtime/data-dir.js';
fs.mkdirSync(DATA_DIR, { recursive: true });

export const db = new DatabaseSync(path.join(DATA_DIR, 'nimbus.db'));
db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 5000;
CREATE TABLE IF NOT EXISTS bots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  role TEXT DEFAULT '',
  instructions TEXT DEFAULT '',
  color TEXT DEFAULT '#c9c2f0',
  effort TEXT DEFAULT 'medium',
  model TEXT DEFAULT '',
  approval_rules TEXT DEFAULT '[]',
  allow_rules TEXT DEFAULT '[]',
  created_at INTEGER DEFAULT (unixepoch())
);
CREATE TABLE IF NOT EXISTS rooms (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  goal TEXT DEFAULT '',
  lead_bot_id INTEGER,
  bots_can_talk INTEGER DEFAULT 1,
  created_at INTEGER DEFAULT (unixepoch())
);
CREATE TABLE IF NOT EXISTS room_members (
  room_id INTEGER, bot_id INTEGER, PRIMARY KEY (room_id, bot_id)
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  thread TEXT NOT NULL,
  author TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'text',
  body TEXT NOT NULL,
  run_id INTEGER,
  created_at INTEGER DEFAULT (unixepoch())
);
CREATE INDEX IF NOT EXISTS messages_thread ON messages(thread, id);
CREATE INDEX IF NOT EXISTS messages_run ON messages(run_id, id);
CREATE TABLE IF NOT EXISTS runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bot_id INTEGER, thread TEXT, status TEXT DEFAULT 'queued',
  prompt TEXT, session_id TEXT, cost_usd REAL DEFAULT 0, effort TEXT,
  started_at INTEGER, ended_at INTEGER
);
CREATE TABLE IF NOT EXISTS sessions (
  bot_id INTEGER, thread TEXT, session_id TEXT, PRIMARY KEY (bot_id, thread)
);
CREATE TABLE IF NOT EXISTS approvals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER, bot_id INTEGER, thread TEXT, tool TEXT, input TEXT,
  status TEXT DEFAULT 'pending', note TEXT,
  created_at INTEGER DEFAULT (unixepoch()), decided_at INTEGER
);
CREATE TABLE IF NOT EXISTS routines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bot_id INTEGER, cron TEXT, prompt TEXT, enabled INTEGER DEFAULT 1, last_run INTEGER
);
`);

db.exec(`
CREATE TABLE IF NOT EXISTS plugins (id TEXT PRIMARY KEY, secrets TEXT DEFAULT '{}', installed_at INTEGER DEFAULT (unixepoch()));
CREATE TABLE IF NOT EXISTS bot_plugins (bot_id INTEGER, plugin_id TEXT, PRIMARY KEY (bot_id, plugin_id));
`);
for (const [col, type] of [['shape', "TEXT DEFAULT 'blob'"], ['template', "TEXT DEFAULT ''"], ['computer', 'INTEGER DEFAULT 0']]) {
  if (!db.prepare('PRAGMA table_info(bots)').all().some((c) => c.name === col)) db.exec(`ALTER TABLE bots ADD COLUMN ${col} ${type}`);
}

db.exec(OB_SCHEMA);
export const q = (sql) => db.prepare(sql);
db.exec(`CREATE TABLE IF NOT EXISTS task_questions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, run_id INTEGER NOT NULL,
  questions TEXT NOT NULL, answers TEXT, status TEXT DEFAULT 'pending',
  created_at INTEGER DEFAULT (unixepoch())
)`);

export function parseBot(b) {
  if (!b) return b;
  return { ...b, computer: Number(b.computer) ? 1 : 0, approval_rules: JSON.parse(b.approval_rules || '[]'), allow_rules: JSON.parse(b.allow_rules || '[]') };
}

export function botDir(id) {
  const dir = path.join(DATA_DIR, 'bots', String(id));
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// Each bot gets a workspace folder. AGENTS.md is its standing brief;
// MEMORY.md is what it has learned, which it edits itself.
export function writeBotBrief(bot) {
  const dir = botDir(bot.id);
  const mem = path.join(dir, 'MEMORY.md');
  if (!fs.existsSync(mem)) fs.writeFileSync(mem, `# What ${bot.name} has learned\n\n`);
  // Whom an agent can work with: its project and the agents without one. Only the main Orchestrator needs to know everybody.
  const everybody=bot.template==='orchestrator'&&bot.parent_bot_id==null;
  const team=q('SELECT id,name,role,parent_bot_id FROM bots WHERE id != ? AND (?=1 OR project_id IS NULL OR project_id=? OR id=?) ORDER BY id').all(bot.id,everybody?1:0,q('SELECT project_id FROM bots WHERE id=?').get(bot.id)?.project_id??null,bot.parent_bot_id??null);
  let sharedFacts='';try{sharedFacts=fs.readFileSync(path.join(DATA_DIR,'shared','HOMELAB.md'),'utf8').trim();}catch{}
  fs.writeFileSync(path.join(dir,'AGENTS.md'),buildWorkerBrief({bot,team,sharedFacts,workspace:dir,permissionMode:config().workers.permissionMode})+projectBriefSection(bot.id));
  return dir;
}
// The owner's project folder this agent belongs to, appended to its standing brief.
// Where a task works and what the project noted is added per task (projectNote in runtime/project-context.js).
function projectBriefSection(botId){
  let row;try{row=q('SELECT p.id,p.name,p.brief,p.working_dir,p.orchestrator_bot_id FROM bots b JOIN agent_projects p ON p.id=b.project_id WHERE b.id=?').get(botId);}catch{return '';}
  if(!row)return '';
  const members=q('SELECT id,name,role FROM bots WHERE project_id=? ORDER BY id').all(row.id),lead=members.find(m=>m.id===row.orchestrator_bot_id);
  const isLead=row.orchestrator_bot_id===botId,list=members.filter(m=>m.id!==botId).map(m=>`- ${m.name} (id ${m.id})${m.role?': '+m.role:''}${m.id===row.orchestrator_bot_id?' [Project Orchestrator]':''}`).join('\n')||'- (no other members yet)';
  return `\n## Project: ${row.name}\n\n`
    +(row.brief?`Project brief:\n${row.brief}\n\n`:'')
    +(row.working_dir?`Project working folder: ${row.working_dir}\nTasks of this project work in it. It does not widen your tool permissions.\n\n`:'')
    +(isLead?`You are the Project Orchestrator for ${row.name}. You coordinate this project's members, and the owner talks to you about this project. Delegate to the members below and report back; the main Orchestrator can still hand you work.\n\n`
      :`Project Orchestrator: ${lead?`${lead.name} (id ${lead.id})`:'(none)'}. Report project work to it.\n\n`)
    +`Project members${isLead?'':' (besides you)'}:\n${list}\n`;
}

// Server settings edited in the app (Settings → Server). Values here override the matching env vars.
db.exec('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
export function getSetting(key, envName) {
  const row = db.prepare('SELECT value FROM settings WHERE key=?').get(key);
  return row ? row.value : (envName ? process.env[envName] || '' : '');
}
export function setSetting(key, value) {
  if (value === '' || value == null) db.prepare('DELETE FROM settings WHERE key=?').run(key);
  else db.prepare('INSERT INTO settings (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, String(value));
}

if (!db.prepare('PRAGMA table_info(messages)').all().some((c) => c.name === 'files')) db.exec("ALTER TABLE messages ADD COLUMN files TEXT DEFAULT '[]'");
if (!db.prepare('PRAGMA table_info(runs)').all().some((c) => c.name === 'parent_run')) db.exec('ALTER TABLE runs ADD COLUMN parent_run INTEGER');
if (!db.prepare('PRAGMA table_info(routines)').all().some((c) => c.name === 'quiet')) db.exec('ALTER TABLE routines ADD COLUMN quiet INTEGER DEFAULT 0');

function addColumns(table, columns) {
  const present = new Set(q(`PRAGMA table_info(${table})`).all().map(c => c.name));
  for (const [name, type] of columns) if (!present.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
}
addColumns('bots', [['runtime', "TEXT DEFAULT 'auto'"], ['default_model',"TEXT DEFAULT ''"], ['parent_bot_id','INTEGER'],['model_waterfall','TEXT'],['allow_paid_usage','INTEGER DEFAULT 0'], ['tools', "TEXT DEFAULT '[\"shell\",\"read_file\",\"write_file\",\"list_files\",\"browser\",\"shared_note\",\"ask_worker\",\"self_update\"]'"]]);
// Seed visual defaults exactly once, atomically with the column addition.
// Later startups must retain explicit groups, including an intentionally empty
// Other-agents selection. Organizational/runtime columns are untouched.
if(!q('PRAGMA table_info(bots)').all().some(column=>column.name==='display_group')){
  db.exec('SAVEPOINT add_display_group');
  try{
    db.exec("ALTER TABLE bots ADD COLUMN display_group TEXT DEFAULT ''");
    const assign=q('UPDATE bots SET display_group=? WHERE id=?');
    for(const bot of q('SELECT id,template FROM bots').all())assign.run(defaultDisplayGroup(bot.template),bot.id);
    db.exec('RELEASE add_display_group');
  }catch(error){db.exec('ROLLBACK TO add_display_group');db.exec('RELEASE add_display_group');throw error;}
}
// Owner-facing project folders for agents. Unrelated to the project_* task-recovery tables.
db.exec(`CREATE TABLE IF NOT EXISTS agent_projects (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, brief TEXT NOT NULL DEFAULT '', working_dir TEXT,
  orchestrator_bot_id INTEGER, color TEXT, sort INTEGER, archived_at INTEGER, created_at INTEGER NOT NULL
)`);
addColumns('bots', [['project_id', 'INTEGER']]);
// The project a task belongs to and the folder it works in, as they were when it began (runtime/project-context.js).
addColumns('runs', [['project_id', 'INTEGER'], ['work_folder', 'TEXT']]);
addColumns('runs', [['requested_model', 'TEXT'], ['actual_model', 'TEXT'], ['route_reason', 'TEXT'], ['fallback_reason', 'TEXT'],
  ['backend', 'TEXT'], ['input_tokens', 'INTEGER DEFAULT 0'], ['output_tokens', 'INTEGER DEFAULT 0'], ['checkpoint', 'TEXT'],
  ['last_error', 'TEXT'], ['source', "TEXT DEFAULT 'user'"], ['quiet', 'INTEGER DEFAULT 0'], ['depth', 'INTEGER DEFAULT 0']]);
addColumns('runs',[['origin_message_id','INTEGER'],['origin_request_id','TEXT']]);
ensureDelegationScopeSchema(db);
db.exec(`
CREATE TABLE IF NOT EXISTS task_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, run_id INTEGER NOT NULL, type TEXT NOT NULL, body TEXT NOT NULL,
  created_at INTEGER DEFAULT (unixepoch())
);
CREATE INDEX IF NOT EXISTS task_events_run ON task_events(run_id,id);
CREATE TABLE IF NOT EXISTS tool_calls (
  id TEXT PRIMARY KEY, run_id INTEGER NOT NULL, name TEXT NOT NULL, args TEXT NOT NULL,
  state TEXT NOT NULL, result TEXT, started_at INTEGER DEFAULT (unixepoch()), ended_at INTEGER
);
CREATE TABLE IF NOT EXISTS worker_history (
  bot_id INTEGER NOT NULL, thread TEXT NOT NULL, messages TEXT NOT NULL, updated_at INTEGER DEFAULT (unixepoch()),
  PRIMARY KEY(bot_id,thread)
);
CREATE TABLE IF NOT EXISTS task_requests (
  request_key TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, run_id INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS message_requests (request_key TEXT PRIMARY KEY,fingerprint TEXT NOT NULL,message_id INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS run_context (
  id INTEGER PRIMARY KEY AUTOINCREMENT, run_id INTEGER NOT NULL,
  message_id INTEGER NOT NULL, prompt TEXT NOT NULL,
  UNIQUE(run_id,message_id)
);
CREATE INDEX IF NOT EXISTS run_context_run ON run_context(run_id,id);
`);
ensureJournalIndexes(db);
