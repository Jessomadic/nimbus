// The Files page: what agents wrote with their file tools, which files they named in their answers, and what the owner
// sent. The folders themselves are never searched; they hold hundreds of thousands of frames, copies and packages.
import fs from 'node:fs';
import path from 'node:path';
import {db, q, getSetting, setSetting} from '../db.js';

db.exec(`CREATE TABLE IF NOT EXISTS known_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL UNIQUE, path TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL,
  source TEXT NOT NULL, bot_id INTEGER, run_id INTEGER, message_id INTEGER, thread TEXT, at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS known_files_at ON known_files(kind, at);`);

const KINDS = {document: 'md txt pdf docx doc odt rtf xlsx xls ods csv tsv pptx ppt odp html htm epub', media: 'png jpg jpeg gif webp avif svg bmp mp4 webm mov m4v mp3 wav m4a ogg flac'};
const EXT = new Map(Object.entries(KINDS).flatMap(([kind, list]) => list.split(' ').map(e => [e, kind])));
// A build file is no document, although it ends like one.
export const kindOf = name => /^(?:cmakelists|requirements[\w.-]*|robots)\.txt$/i.test(name) ? 'code' : EXT.get(path.extname(name).slice(1).toLowerCase()) || 'code';
// Not for this page: an agent's own memory and brief, what tools keep for themselves, and anything that may hold a secret.
const HIDDEN = /[\\/](?:node_modules|\.git|__pycache__|site-packages|file-undo|webbotauth|checkpoints)[\\/]|[\\/](?:MEMORY|AGENTS)\.md$|(?:^|[\\/])\.env[^\\/]*$|\.(?:pem|key|pfx|p12|dpapi|token|part|db|db-wal|db-shm|sqlite)$|credential|secret|password/i;
const keyOf = file => process.platform === 'win32' ? path.resolve(file).toLowerCase() : path.resolve(file);
// A file that an agent named in an answer stays connected to that answer, also when it is written again.
export function know(file, {source, name = path.basename(file), botId = null, runId = null, messageId = null, thread = null, at = Math.floor(Date.now() / 1000)}) {
  if (HIDDEN.test(file)) return;
  q(`INSERT INTO known_files(key,path,name,kind,source,bot_id,run_id,message_id,thread,at) VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(key) DO UPDATE SET at=max(at,excluded.at),bot_id=excluded.bot_id,run_id=excluded.run_id,
    source=CASE WHEN excluded.source='written' THEN source ELSE excluded.source END,message_id=coalesce(excluded.message_id,message_id),thread=coalesce(excluded.thread,thread)`)
    .run(keyOf(file), path.resolve(file), name, kindOf(name), source, botId, runId, messageId, thread, at);
}
const PART = String.raw`[^\s\\/:*?"<>|` + '`' + String.raw`'()\[\]]+(?: [^\s\\/:*?"<>|` + '`' + String.raw`'()\[\]]+)*`;
const NAMED = new RegExp(String.raw`(?<![\w/\\])[A-Za-z]:[\\/](?:${PART}[\\/])*${PART.slice(0, PART.indexOf('(?: '))}\.[A-Za-z0-9]{1,6}\b`, 'g');
export const filesIn = text => [...new Set([...String(text).matchAll(NAMED)].map(m => m[0]))].slice(0, 40);
const isFile = file => { try { return fs.lstatSync(file).isFile(); } catch { return false; } };
export function knowAnswer(message, run) { for (const file of filesIn(message.body)) if (isFile(file)) know(file, {source: 'named', botId: run.bot_id, runId: run.id, messageId: message.id, thread: message.thread, at: message.created_at}); }
export function knowSent(message, files, pathOf) { for (const f of files) know(pathOf(f), {source: 'sent', name: f.name, messageId: message.id, thread: message.thread, at: message.created_at}); }

// What was there before this page: once, in small steps, so that nothing waits for it.
export async function fillLibrary({pathOf, step = 400, pause = 15} = {}) {
  if (getSetting('library_filled')) return 0;
  const rest = () => new Promise(r => setTimeout(r, pause)); let n = 0;
  const each = async (sql, work) => { for (let last = 0; ;) { const rows = q(sql).all(last, step); if (!rows.length) return; db.exec('BEGIN'); try { for (const row of rows) { last = row.n; work(row); n++; } db.exec('COMMIT'); } catch (error) { db.exec('ROLLBACK'); throw error; } await rest(); } };
  await each(`SELECT t.rowid AS n,t.result,t.run_id,r.bot_id,coalesce(r.ended_at,r.started_at,0) AS at FROM tool_calls t JOIN runs r ON r.id=t.run_id WHERE t.rowid>? AND t.state='done' AND t.name IN ('write_file','apply_patch') ORDER BY t.rowid LIMIT ?`, row => {
    let v; try { v = JSON.parse(row.result); } catch { return; } for (const file of Array.isArray(v?.files) ? v.files.map(f => f?.path) : [v?.path]) if (typeof file === 'string' && path.isAbsolute(file) && isFile(file)) know(file, {source: 'written', botId: row.bot_id, runId: row.run_id, at: row.at}); });
  await each(`SELECT m.id AS n,m.id,m.thread,m.author,m.body,m.run_id,m.created_at FROM messages m WHERE m.id>? AND m.kind='text' AND m.author NOT IN ('user','system') ORDER BY m.id LIMIT ?`, row => knowAnswer(row, {id: row.run_id, bot_id: Number(row.author) || null}));
  await each(`SELECT m.id AS n,m.id,m.thread,m.files,m.created_at FROM messages m WHERE m.id>? AND m.author='user' AND m.files IS NOT NULL AND m.files NOT IN ('','[]') ORDER BY m.id LIMIT ?`, row => { try { knowSent(row, JSON.parse(row.files).filter(f => isFile(pathOf(f))), pathOf); } catch {} });
  setSetting('library_filled', String(Date.now())); return n;
}

const PAGE = 60;
export function listFiles({kind = 'document', text = '', project = null, bot = null, offset = 0} = {}) {
  const where = ['1=1'], args = [];
  if (kind === 'sent') where.push("k.source='sent'"); else if (['document', 'media', 'code'].includes(kind)) { where.push('k.kind=?'); args.push(kind); }
  if (bot) { where.push('k.bot_id=?'); args.push(Number(bot)); } if (project) { where.push('coalesce(r.project_id,b.project_id)=?'); args.push(Number(project)); }
  for (const word of String(text).trim().split(/\s+/).filter(Boolean).slice(0, 6)) { where.push("k.path LIKE ? ESCAPE '\\'"); args.push('%' + word.replace(/[\\%_]/g, c => '\\' + c) + '%'); }
  const files = []; let at = Math.max(0, Number(offset) || 0), more = true;
  for (let round = 0; round < 6 && files.length < PAGE && more; round++) {
    const rows = q(`SELECT k.*,coalesce(r.project_id,b.project_id) AS project_id,(SELECT COUNT(*) FROM file_changes c WHERE c.kept=1 AND c.before_sha IS NOT NULL AND c.path=k.path COLLATE NOCASE) AS versions FROM known_files k LEFT JOIN bots b ON b.id=k.bot_id LEFT JOIN runs r ON r.id=k.run_id WHERE ${where.join(' AND ')} ORDER BY k.at DESC,k.id DESC LIMIT ? OFFSET ?`).all(...args, PAGE + 1, at); more = rows.length > PAGE;
    for (const row of rows.slice(0, PAGE)) { if (files.length >= PAGE) { more = true; break; } let s = null; try { s = fs.lstatSync(row.path); } catch {}
      if (!s?.isFile()) { q('DELETE FROM known_files WHERE id=?').run(row.id); continue; } // gone since; it is found again when it is written again
      at++; files.push({id: row.id, name: row.name, path: row.path, kind: row.kind, source: row.source, size: s.size, mtime: Math.round(s.mtimeMs / 1000), at: row.at, botId: row.bot_id, projectId: row.project_id, runId: row.run_id, messageId: row.message_id, thread: row.thread, versions: row.versions}); }
  }
  return {files, next: more ? at : null, filling: !getSetting('library_filled')};
}
// Only files of this list are ever handed out, and only when they are still plain files (no links).
export function knownFile(id) { const row = q('SELECT * FROM known_files WHERE id=?').get(Number(id)); return row && !HIDDEN.test(row.path) && isFile(row.path) ? row : null; }

const TYPES = {png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp', svg: 'image/svg+xml', pdf: 'application/pdf', mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', ogg: 'audio/ogg', flac: 'audio/flac'};
// view: pictures, films, sounds and PDFs open in the page; everything else is always a download, so that it cannot run here.
export function sendFile(req, res, file, {name = path.basename(file), view = false} = {}) {
  const size = fs.statSync(file).size, type = view ? TYPES[path.extname(name).slice(1).toLowerCase()] : null, clean = name.replace(/[\x00-\x1f\x7f]/g, '') || 'download';
  const head = {'content-type': type || 'application/octet-stream', 'content-disposition': `${type ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(clean)}`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox"};
  const range = type && /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || ''); let from = 0, to = size - 1; // an iPhone plays films only in parts
  if (type) head['accept-ranges'] = 'bytes';
  if (range && (range[1] || range[2])) { from = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2])); to = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1; if (from > to || from >= size) { res.writeHead(416, {'content-range': `bytes */${size}`}); return res.end(); } head['content-range'] = `bytes ${from}-${to}/${size}`; }
  res.writeHead(range && head['content-range'] ? 206 : 200, {...head, 'content-length': size ? to - from + 1 : 0}); if (!size) return res.end();
  const stream = fs.createReadStream(file, {start: from, end: to}); stream.on('error', () => res.destroy()); res.on('close', () => stream.destroy()); stream.pipe(res);
}
