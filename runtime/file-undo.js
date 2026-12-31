// Undo for files that agents changed. Before write_file or apply_patch changes a file, a copy of it is kept; the owner can
// then see what a task changed, helpers included, and put it back, and bring the change back again. The idea follows the
// change journal of Nimbus by Brandon-Rios (MIT, public/vendor/nimbus-upstream-LICENSE.txt).
// Changes made with commands in a terminal are not seen here.
import fs from 'node:fs';
import path from 'node:path';
import {gzipSync, gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {db, q, DATA_DIR} from '../db.js';
import {know} from './library.js';

db.exec(`CREATE TABLE IF NOT EXISTS file_changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT, run_id INTEGER NOT NULL, bot_id INTEGER, path TEXT NOT NULL, place TEXT NOT NULL,
  before_sha TEXT, after_sha TEXT, kept INTEGER NOT NULL DEFAULT 1, kind TEXT NOT NULL DEFAULT 'edit', at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX IF NOT EXISTS file_changes_run ON file_changes(run_id);
CREATE INDEX IF NOT EXISTS file_changes_path ON file_changes(path COLLATE NOCASE);`);
const STORE = path.join(DATA_DIR, 'file-undo'), MOST = 8 * 1024 * 1024, DAYS = 30;
const ACTIVE = "('queued','routing','running','waiting_local','waiting_cloud','waiting_approval','waiting_input','waiting_tool')";
const sha = bytes => createHash('sha256').update(bytes).digest('hex'), copy = hash => path.join(STORE, hash.slice(0, 2), hash + '.gz');
const key = file => process.platform === 'win32' ? path.resolve(file).toLowerCase() : path.resolve(file);
const fail = (message, statusCode = 409) => { throw Object.assign(new Error(message), {statusCode}); };
// A file as it is now: its bytes, or null when it is not there. Links and folders are never touched.
function now(file) { let s; try { s = fs.lstatSync(file); } catch (error) { if (error.code === 'ENOENT') return null; throw error; } if (!s.isFile()) fail(`${path.basename(file)} is not a plain file any more, so it was not touched`); return fs.readFileSync(file); }
// Where the folder of a file really is. When that changes (a link was put in its place), nothing is written through it.
function place(file) { let dir = path.dirname(path.resolve(file)); for (;;) { try { return fs.realpathSync.native(dir).toLowerCase() + path.resolve(file).slice(dir.length).toLowerCase(); } catch { const up = path.dirname(dir); if (up === dir) return key(file); dir = up; } } }
function keep(bytes) { const hash = sha(bytes), file = copy(hash); if (!fs.existsSync(file)) { fs.mkdirSync(path.dirname(file), {recursive: true}); const part = `${file}.${process.pid}.part`; fs.writeFileSync(part, gzipSync(bytes), {mode: 0o600}); fs.renameSync(part, file); } return hash; }
const kept = hash => { try { const bytes = gunzipSync(fs.readFileSync(copy(hash))); return sha(bytes) === hash ? bytes : null; } catch { return null; } };

// changes: [{file, before, after}] with bytes or null. Called before the files are written; returns a function that takes the
// record back when writing fails. Keeping a copy must never stop the work of an agent.
export function rememberChanges(run, botId, changes, kind = 'edit') {
  const ids = [];
  try {
    for (const {file, before, after} of changes) {
      if (before === null && after === null || before && after && before.equals(after)) continue;
      const fits = !before || before.length <= MOST;
      ids.push(q('INSERT INTO file_changes(run_id,bot_id,path,place,before_sha,after_sha,kept,kind) VALUES(?,?,?,?,?,?,?,?)').run(run, botId, path.resolve(file), place(file), before ? fits ? keep(before) : sha(before) : null, after ? sha(after) : null, fits ? 1 : 0, kind).lastInsertRowid);
      if (after && kind === 'edit') know(path.resolve(file), {source: 'written', botId, runId: run});
    }
  } catch (error) { console.error('Undo copy was not kept:', error.message); }
  return () => { for (const id of ids) q('DELETE FROM file_changes WHERE id=?').run(id); };
}

// A task with everything it gave out.
const family = run => q('WITH RECURSIVE t(id) AS (SELECT ? UNION SELECT r.id FROM runs r JOIN t ON r.parent_run=t.id) SELECT id FROM t').all(Number(run)).map(r => r.id);
export function changedFiles(run) {
  const ids = family(run); if (!ids.length) return [];
  const rows = q(`SELECT * FROM file_changes WHERE run_id IN (${ids.map(() => '?').join(',')}) ORDER BY id`).all(...ids), files = new Map();
  for (const row of rows) { const k = key(row.path); if (!files.has(k)) files.set(k, []); files.get(k).push(row); }
  return [...files.values()].map(list => {
    const edits = list.filter(r => r.kind === 'edit'), last = list.at(-1), first = edits[0]; if (!first) return null;
    // An edit of somebody else between two of this task would be lost by an undo: the copies no longer follow each other.
    const mixed = edits.some((r, i) => i && r.before_sha !== edits[i - 1].after_sha), final = edits.at(-1).after_sha;
    if (first.before_sha === final && last.kind !== 'undo' && !mixed) return null; // changed back by the task itself
    return {path: first.path, first, last, final, mixed, undone: last.kind === 'undo', by: [...new Set(edits.map(r => r.bot_id))], at: edits.at(-1).at, edits: edits.length};
  }).filter(Boolean);
}
// For the card of a task. It is asked just before an answer is stored, so it never throws.
export function countChanges(run) { try { return changedFiles(run).length || undefined; } catch (error) { console.error('Changed files were not counted:', error.message); return undefined; } }
function view(f) {
  let state = 'ready', present = null;
  try { const bytes = now(f.path); present = bytes ? sha(bytes) : null; } catch { return {...show(f), state: 'gone'}; }
  if (f.undone) state = present === f.last.after_sha ? 'undone' : 'undone-changed';
  else if (!f.first.kept) state = 'too-large';
  else if (present === f.first.before_sha) state = 'same';
  else if (present !== f.final || f.mixed) state = 'changed-since';
  return {...show(f), state};
}
const show = f => ({path: f.path, name: path.basename(f.path), kind: f.first.before_sha === null ? 'added' : f.final === null ? 'deleted' : 'changed', by: f.by, at: f.at, edits: f.edits});
const busy = run => q(`SELECT 1 FROM runs WHERE id IN (${family(run).join(',') || 0}) AND status IN ${ACTIVE} LIMIT 1`).get() !== undefined;
export function changesOf(run) { return {runId: Number(run), working: busy(run), files: changedFiles(run).map(view)}; }

const find = (run, file) => changedFiles(run).find(f => key(f.path) === key(file)) || fail('This task did not change that file', 404);
// Puts one file back, or with redo brings the change back. sure: also when it was changed again since.
export function undoFile(run, file, {redo = false, sure = false} = {}) {
  if (busy(run)) fail('The task is still working. Stop it first, or wait until it is done');
  const f = find(run, file), state = view(f).state; if (place(f.path) !== f.first.place) fail(`The folder of ${path.basename(f.path)} is somewhere else now, so it was not touched`);
  if (redo !== f.undone) fail(redo ? 'This change was not undone' : 'This change is already undone');
  if (state === 'too-large') fail('This file was too large to keep a copy of it');
  if (['changed-since', 'undone-changed'].includes(state) && !sure) throw Object.assign(new Error(`${path.basename(f.path)} was changed again since`), {statusCode: 409, code: 'changed_since'});
  const wanted = redo ? f.last.before_sha : f.first.before_sha, bytes = wanted === null ? null : kept(wanted) || fail('The copy of this file is not there any more');
  const present = now(f.path), takeBack = rememberChanges(f.last.run_id, null, [{file: f.path, before: present, after: bytes}], redo ? 'redo' : 'undo');
  try { if (bytes === null) { if (present) fs.unlinkSync(f.path); } else { fs.mkdirSync(path.dirname(f.path), {recursive: true}); fs.writeFileSync(f.path, bytes); } } catch (error) { takeBack(); throw error; }
  return view(find(run, file));
}
export function diffFile(run, file) {
  const f = find(run, file), before = f.first.before_sha === null ? Buffer.alloc(0) : kept(f.first.before_sha), after = f.undone ? f.last.before_sha === null ? Buffer.alloc(0) : kept(f.last.before_sha) : now(f.path) ?? Buffer.alloc(0);
  if (!before || !after) return {note: 'There is no copy to compare with.'}; if (before.includes(0) || after.includes(0)) return {note: 'This is not a text file.'}; if (before.length + after.length > 3e6) return {note: 'This file is too large to show here.'};
  return {lines: diffLines(before.toString('utf8'), after.toString('utf8'))};
}
// Lines of two texts side by side: [sign, text, old line, new line]; unchanged stretches are cut to three lines on each side.
export function diffLines(a, b, around = 3) {
  const x = a === '' ? [] : a.split(/\r?\n/), y = b === '' ? [] : b.split(/\r?\n/); let s = 0, e = 0; while (s < x.length && s < y.length && x[s] === y[s]) s++; while (e < x.length - s && e < y.length - s && x[x.length - 1 - e] === y[y.length - 1 - e]) e++;
  const p = x.slice(s, x.length - e), n = y.slice(s, y.length - e), out = x.slice(0, s).map((t, i) => [' ', t, i + 1, i + 1]); let i = 0, j = 0;
  if (p.length * n.length <= 4e6) {
    const w = n.length + 1, t = new Uint32Array((p.length + 1) * w); for (let r = p.length - 1; r >= 0; r--) for (let c = n.length - 1; c >= 0; c--) t[r * w + c] = p[r] === n[c] ? t[(r + 1) * w + c + 1] + 1 : Math.max(t[(r + 1) * w + c], t[r * w + c + 1]);
    while (i < p.length && j < n.length) { if (p[i] === n[j]) out.push([' ', p[i], s + ++i, s + ++j]); else if (t[(i + 1) * w + j] >= t[i * w + j + 1]) out.push(['-', p[i], s + ++i, null]); else out.push(['+', n[j], null, s + ++j]); }
  }
  while (i < p.length) out.push(['-', p[i], s + ++i, null]); while (j < n.length) out.push(['+', n[j], null, s + ++j]); for (let k = 0; k < e; k++) out.push([' ', x[x.length - e + k], x.length - e + k + 1, y.length - e + k + 1]);
  if (out.every(l => l[0] === ' ')) return [];
  const near = new Uint8Array(out.length); out.forEach((l, at) => { if (l[0] !== ' ') for (let k = Math.max(0, at - around); k <= Math.min(out.length - 1, at + around); k++) near[k] = 1; });
  const short = []; out.forEach((l, at) => { if (near[at]) short.push(l); else if (short.at(-1)?.[0] !== '…') short.push(['…', '', null, null]); }); return short.slice(0, 4000);
}

// Earlier versions of one file, for the Files page: what stood in it until a change.
export const versionsOf = file => q('SELECT id,bot_id,run_id,kind,at FROM file_changes WHERE path=? COLLATE NOCASE AND kept=1 AND before_sha IS NOT NULL ORDER BY id DESC LIMIT 50').all(path.resolve(file));
const version = (file, id) => { const row = q('SELECT * FROM file_changes WHERE id=? AND path=? COLLATE NOCASE').get(Number(id), path.resolve(file)); return row?.before_sha && kept(row.before_sha) ? row : fail('This version is not there any more', 404); };
export const versionBytes = (file, id) => kept(version(file, id).before_sha);
export function restoreVersion(file, id) {
  const row = version(file, id); if (place(row.path) !== row.place) fail(`The folder of ${path.basename(row.path)} is somewhere else now, so it was not touched`);
  const bytes = kept(row.before_sha), takeBack = rememberChanges(0, null, [{file: row.path, before: now(row.path), after: bytes}], 'restore');
  try { fs.mkdirSync(path.dirname(row.path), {recursive: true}); fs.writeFileSync(row.path, bytes); } catch (error) { takeBack(); throw error; }
}

// Copies are kept for 30 days.
export function tidyCopies(days = DAYS) {
  q('DELETE FROM file_changes WHERE at < unixepoch() - ?').run(days * 86400); let gone = 0;
  const used = new Set(q('SELECT DISTINCT before_sha AS s FROM file_changes WHERE before_sha IS NOT NULL').all().map(r => r.s)); let groups; try { groups = fs.readdirSync(STORE); } catch { return 0; }
  for (const group of groups) for (const name of fs.readdirSync(path.join(STORE, group))) if (/^[a-f0-9]{64}\.gz$/.test(name) && !used.has(name.slice(0, 64))) { const file = path.join(STORE, group, name); try { if (Date.now() - fs.statSync(file).mtimeMs > 3600000) { fs.unlinkSync(file); gone++; } } catch {} }
  return gone;
}
