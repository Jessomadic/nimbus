// Threads: several separate chats with one agent. The first chat of an agent stays as it always was (key bot:<id>,
// shown as "General"); every further one has a row here and the key t:<id>. What an agent remembers of a conversation
// is stored per key (worker_history), so threads do not mix; MEMORY.md is shared by all of them.
// The idea and the keys follow Nimbus by Brandon-Rios (MIT, public/vendor/nimbus-upstream-LICENSE.txt).
import {db, q} from '../db.js';
export {isChatKey} from './chat-key.js';

db.exec(`CREATE TABLE IF NOT EXISTS threads (
  id INTEGER PRIMARY KEY AUTOINCREMENT, bot_id INTEGER NOT NULL, title TEXT NOT NULL DEFAULT '',
  archived_at INTEGER, created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX IF NOT EXISTS threads_bot ON threads(bot_id);`);

const fail = (statusCode, message) => Object.assign(new Error(message), {statusCode});
const OPEN = "('queued','routing','running','waiting_local','waiting_cloud','waiting_approval','waiting_input','waiting_tool')";
const TITLE = 80;
const clean = title => String(title ?? '').replace(/\s+/g, ' ').trim().slice(0, TITLE);

export function threadRow(key) { const m = /^t:([1-9]\d*)$/.exec(String(key)); return m ? q('SELECT * FROM threads WHERE id=?').get(Number(m[1])) || null : null; }
// The agent a private chat belongs to, or null for a group chat and an unknown key.
export function chatOwner(key) { const m = /^bot:([1-9]\d*)$/.exec(String(key)); return m ? Number(m[1]) : threadRow(key)?.bot_id ?? null; }

export const listThreads = () => q('SELECT id,bot_id,title,archived_at,created_at FROM threads ORDER BY id').all();
export function createThread(botId, title = '') {
  if (!q('SELECT 1 FROM bots WHERE id=?').get(Number(botId))) throw fail(404, 'This agent does not exist');
  // A thread nobody wrote in yet is used again, so that opening one and leaving it leaves nothing behind.
  const empty = !clean(title) && q("SELECT id FROM threads WHERE bot_id=? AND title='' AND archived_at IS NULL AND NOT EXISTS (SELECT 1 FROM messages WHERE thread='t:'||threads.id) ORDER BY id DESC LIMIT 1").get(Number(botId));
  if (empty) return threadRow('t:' + empty.id);
  return threadRow('t:' + q('INSERT INTO threads(bot_id,title) VALUES(?,?)').run(Number(botId), clean(title)).lastInsertRowid);
}
function known(id) { const row = threadRow('t:' + id); if (!row) throw fail(404, 'This thread does not exist'); return row; }
export function changeThread(id, input = {}) {
  const row = known(id);
  if (input.title !== undefined && !clean(input.title)) throw fail(400, 'Give the thread a name');
  q('UPDATE threads SET title=?,archived_at=? WHERE id=?').run(input.title === undefined ? row.title : clean(input.title),
    input.archived === undefined ? row.archived_at : input.archived ? row.archived_at || Math.floor(Date.now() / 1000) : null, row.id);
  return threadRow('t:' + row.id);
}
const forget = key => { for (const table of ['messages', 'sessions', 'worker_history']) q(`DELETE FROM ${table} WHERE thread=?`).run(key); };
const all = work => { db.exec('SAVEPOINT threads'); try { const result = work(); db.exec('RELEASE threads'); return result; } catch (error) { db.exec('ROLLBACK TO threads'); db.exec('RELEASE threads'); throw error; } };
// The records of the tasks stay (what ran, what it used); the conversation goes.
// stop: ends a paused task of the thread, so that it does not wake up in a chat that is gone.
export function deleteThread(id, {stop = () => {}} = {}) {
  const row = known(id), key = 't:' + row.id;
  if (q(`SELECT 1 FROM runs WHERE thread=? AND status IN ${OPEN}`).get(key)) throw fail(409, 'A task is still open in this thread. Stop it first.');
  for (const run of q("SELECT id FROM runs WHERE thread=? AND status IN ('paused','interrupted')").all(key)) stop(run.id);
  all(() => { forget(key); q('DELETE FROM threads WHERE id=?').run(row.id); });
  return row;
}
export const removeThreadsOf = botId => all(() => { for (const row of q('SELECT id FROM threads WHERE bot_id=?').all(Number(botId))) forget('t:' + row.id); q('DELETE FROM threads WHERE bot_id=?').run(Number(botId)); });

// A thread without a name gets one from its first message, without asking a model.
export function titleOf(text) {
  const words = String(text).replace(/```[\s\S]*?(```|$)/g, ' ').replace(/https?:\/\/\S+/g, ' ').replace(/[#*_`>[\]()]/g, ' ').trim().split(/\s+/).filter(Boolean);
  let title = words.slice(0, 7).join(' ');
  if (title.length > 48) title = title.slice(0, 47).replace(/\s+\S*$/, '') + '…'; else if (words.length > 7) title += '…';
  return title || 'New thread';
}
export function nameThread(key, text) { const row = threadRow(key); if (row && !row.title) q('UPDATE threads SET title=? WHERE id=?').run(titleOf(text), row.id); }
// A text the owner blacks out also leaves the names of the threads. before/after: the message it stood in.
export function redactTitles(secret, mask, {thread, before, after}) {
  const row = threadRow(thread);
  if (row && row.title === titleOf(before)) q('UPDATE threads SET title=? WHERE id=?').run(titleOf(after), row.id);
  for (const t of q('SELECT id,title FROM threads').all()) if (t.title.includes(secret)) q('UPDATE threads SET title=? WHERE id=?').run(t.title.split(secret).join(mask), t.id);
}
// What the agent is told when the conversation of a thread begins.
export function threadNote(key) { const row = threadRow(key); return row ? `(This is a separate thread${row.title ? ` named ${JSON.stringify(row.title)}` : ''}. Your other chats with the owner are separate conversations that you do not see here; your working memory is the same in all of them.)\n\n` : ''; }
// Which private chats have an open task, and how far it is: {key: status}. The furthest one counts.
export function openChats() {
  const rank = ['queued', 'waiting_tool', 'waiting_input', 'waiting_approval', 'waiting_cloud', 'waiting_local', 'routing', 'running'], found = {};
  for (const r of q(`SELECT thread,status FROM runs WHERE status IN ${OPEN} AND (thread LIKE 'bot:%' OR thread LIKE 't:%')`).all())
    if (!found[r.thread] || rank.indexOf(r.status) > rank.indexOf(found[r.thread])) found[r.thread] = r.status;
  return found;
}
