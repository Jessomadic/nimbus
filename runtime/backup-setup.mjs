// Everything the backup job needs to know about this PC, in one place: folders, store, key and Windows settings.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
export async function backupSetup({ root, data, home = os.homedir(), onProgress, signal }) {
  const dbFile = path.join(data, 'nimbus.db'), target = backupTarget(dbFile), settings = config().backup;
  if (!target) throw new Error('No backup folder is set. Choose one in Server settings.');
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
      models: (config().local?.nodes || []).filter((n) => n.enabled && n.start === 'here').flatMap((n) => [n.file, n.images]) }),
    gaps: ({ folders, leftOut, programs }) => findGaps({ roots: ownRoots(root), covered: [...folders.map((f) => f.path), ...programs.leftOut ?? [], ...programs.covers ?? []], leftOut, known: settings.optional }), rules: settings.keep, onProgress, signal } };
}
