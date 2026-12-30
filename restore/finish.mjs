// Second half of a restore on a new PC, started by Restore-Nimbus.ps1 with the restored Node.
// Puts back the clean database copies, the folder links and the sign-ins. The recovery key comes in through stdin.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openRestic, resticPath } from './restic.mjs';
import { readRun } from './backup-restore.mjs';
import { importSignIns } from './backup-sources.mjs';

let work, result;
try {
  const { backup, repo, restic, place = {} } = JSON.parse(process.env.NIMBUS_RESTORE), notes = [];
  // Tests restore to other folders; on a new PC every path stays the same.
  const at = (p) => { const from = Object.keys(place).find((k) => p.toLowerCase() === k.toLowerCase() || p.toLowerCase().startsWith(k.toLowerCase() + '\\')); return from ? place[from] + p.slice(from.length) : p; };
  let key = ''; for await (const part of process.stdin) key += part;
  work = await fsp.mkdtemp(path.join(os.tmpdir(), 'nimbus-finish-'));
  const store = openRestic({ exe: restic, repo, key: Buffer.from(key.trim(), 'base64'), cacheDir: path.join(work, 'cache'), readOnly: true });
  const { ids, info } = await readRun({ store, run: backup });
  await store.restore({ id: ids.databases, from: resticPath(info.stage), target: path.join(work, 'db') });
  for (const { from, to } of info.databases) {
    const target = at(from); await fsp.mkdir(path.dirname(target), { recursive: true });
    for (const side of ['', '-wal', '-shm', '-journal']) await fsp.rm(target + side, { force: true });
    await fsp.copyFile(path.join(work, 'db', path.relative(info.stage, to)), target);
  }
  let links = 0;
  // Links that lead to other links need more than one round.
  let open = info.links.filter((l) => l.target);
  for (let round = 0; round < 5 && open.length; round++) {
    const later = [];
    for (const l of open) {
      const link = at(l.path), target = at(l.target);
      if (fs.existsSync(link)) { links++; continue; }
      if (!fs.existsSync(target)) { later.push(l); continue; }
      await fsp.rm(link, { force: true }); await fsp.mkdir(path.dirname(link), { recursive: true }); await fsp.symlink(target, link, 'junction'); links++;
    }
    open = later;
  }
  if (open.length) notes.push(`${open.length} links lead to folders that are not in the backup, for example ${open[0].path}`);
  const dbFile = at(path.win32.join(info.setup.nimbus, 'data', 'nimbus.db'));
  const signs = await importSignIns({ data: await store.readData({ id: ids['sign-ins'], name: 'sign-ins.json' }), dbFile, place: at });
  if (signs.missing.length) notes.push(`${signs.missing.length} sign-in files were not in the backup, for example ${signs.missing[0]}`);
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try { const count = (t) => db.prepare(`SELECT count(*) n FROM ${t}`).get().n; result = { ok: true, databases: info.databases.length, links, signIns: signs.files + signs.connectors + signs.credentials, notes, agents: count('bots'), messages: count('messages'), check: db.prepare('PRAGMA quick_check(1)').get().quick_check }; } finally { db.close(); }
} catch (error) { result = { ok: false, error: error.message }; process.exitCode = 1; } finally { if (work) await fsp.rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {}); }
process.stdout.write(JSON.stringify(result));
