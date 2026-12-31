// Everything the backup job needs to know about this PC, in one place: folders, store, key and Windows settings.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { recoveryKey } from './backup.js';
import { config, CONFIG_FILE } from './config.js';
import { openRestic } from './restic.mjs';
import { defaultFolders, defaultLeftOut, readWindows } from './backup-inventory.mjs';
import { readCredentials } from './backup-sources.mjs';
import { findPrograms } from './backup-programs.mjs';
import { findGaps, ownRoots } from './backup-gaps.mjs';

export function backupTarget(dbFile) {
  const db = new DatabaseSync(dbFile, { readOnly: true, timeout: 10_000 });
  try { return String(db.prepare("SELECT value FROM settings WHERE key='backup_target'").get()?.value || '').trim(); } finally { db.close(); }
}
// The model files of this PC, also while its switch is off: it is often off only for an evening, and a restore needs them all the same.
export const nodeModels = (c) => (c.local?.nodes || []).filter((n) => n.start === 'here').flatMap((n) => [n.file, n.images]).filter(Boolean);
// Model files of the server are fetched again by a restore, so it has to be noted where each one came from.
export function unknownModels(folder) {
  const read = (name) => JSON.parse(fs.readFileSync(path.join(folder, name), 'utf8').replace(/^\uFEFF/, ''));
  try { const known = new Set(read('model-sources.json').map((s) => s.file.toLowerCase())); return (read('server.json').modelFiles ?? []).filter((f) => /\.gguf$/i.test(f.file) && !known.has(f.file.toLowerCase())).map((f) => ({ path: `Jesse-server: ${f.file}, nobody noted where it came from`, from: 'data/host-tools/server-copy/model-sources.json' })); }
  catch (e) { return [{ path: 'The copy of Jesse-server cannot be read: ' + e.message, from: '' }]; }
}
// Jesse-server holds models, tasks and Lumos's voice. Its own files come here first, see data/host-tools/server-copy.
const copyServer = (data) => new Promise((resolve) => {
  const script = path.join(data, 'host-tools', 'server-copy', 'Copy-Server.ps1'); if (!fs.existsSync(script)) return resolve([]);
  execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], { windowsHide: true, timeout: 600_000, maxBuffer: 4 << 20 }, (error, out, err) => {
    if (!error) return resolve(unknownModels(path.join(data, 'server-copy')));
    let from = 'there is none yet'; try { from = 'the last one is from ' + new Date(JSON.parse(fs.readFileSync(path.join(data, 'server-copy', 'server.json'), 'utf8').replace(/^\uFEFF/, '')).at).toLocaleDateString('en-US'); } catch { /* none */ }
    resolve([{ path: `The copy of Jesse-server could not be renewed (${from}): ${String(err || error.message).trim().split('\n')[0].slice(0, 160)}`, from: '' }]);
  });
});
export async function backupSetup({ root, data, home = os.homedir(), onProgress, signal }) {
  const dbFile = path.join(data, 'nimbus.db'), target = backupTarget(dbFile), settings = config().backup;
  if (!target) throw new Error('No backup folder is set. Choose one in Settings, under Backups.');
  const exe = path.join(data, 'tools', 'restic', 'restic.exe');
  if (!fs.existsSync(exe)) throw new Error('The backup program restic is missing. Put restic.exe in ' + path.dirname(exe) + '.');
  const repo = path.join(target, 'repo'), keyFile = path.join(data, 'recovery-key.dpapi');
  // A new key would not open an existing store, so a lost key is reported and never replaced here.
  if (!fs.existsSync(keyFile) && fs.existsSync(path.join(repo, 'config'))) throw new Error('The recovery key is missing on this PC, but the backup folder already holds backups. Restore the key first.');
  const store = openRestic({ exe, repo, key: await recoveryKey(data), cacheDir: path.join(data, 'backup-cache'), onProgress, signal });
  const setup = { home, nimbus: root, lumos: settings.lumosFolder };
  return { target, repo, store, options: { store, setup, configFile: CONFIG_FILE, dbFile,
    folders: [...defaultFolders(setup), ...settings.extraFolders.map((f) => ({ ...f, required: true }))],
    leftOut: [...defaultLeftOut(setup), ...settings.leftOut], optional: settings.optional, stage: path.join(data, 'backup-stage'), lockFile: path.join(data, 'backup.lock'),
    windows: readWindows, credentials: readCredentials,
    programs: () => findPrograms({ home, nimbus: root, cacheFile: path.join(data, 'backup-cache', 'programs.json'),
      models: nodeModels(config()) }),
    prepare: () => copyServer(data),
    gaps: ({ folders, leftOut, programs }) => findGaps({ roots: ownRoots(root), covered: [...folders.map((f) => f.path), ...programs.leftOut ?? [], ...programs.covers ?? []], leftOut, known: settings.optional }), rules: settings.keep, onProgress, signal } };
}
