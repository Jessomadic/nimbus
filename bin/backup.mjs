#!/usr/bin/env node
// Backups of Nimbus and everything it needs. Prints one JSON object per line: progress, then the result.
//   node bin/backup.mjs                          back up now (add --type nightly for the nightly run)
//   node bin/backup.mjs --list                   show all backups
//   node bin/backup.mjs --check                  read every stored part back
//   node bin/backup.mjs --delete <backup>        remove one backup
//   node bin/backup.mjs --restore <backup>       put Nimbus on this PC back to that backup (stops and starts Nimbus)
//   node bin/backup.mjs --export-key <new file>  save the recovery key; without it nothing can be restored
//   node bin/backup.mjs --restore-old <file.nbak> <empty folder> <key file>   open a backup of the former kind
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { restoreBackup, recoveryKey } from '../runtime/backup.js';
import { backupSetup } from '../runtime/backup-setup.mjs';
import { runBackup, listRuns, removeRuns } from '../runtime/backup-job.mjs';
import { restoreHere } from '../runtime/backup-restore.mjs';
import { writeRestoreKit } from '../runtime/backup-kit.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const DATA = path.resolve(process.env.NIMBUS_DATA || path.join(ROOT, 'data'));
const print = (value) => console.log(JSON.stringify(value));
let shown = 0;
const onProgress = (progress) => { if (Date.now() - shown < 1000 && progress.phase === onProgress.phase) return; shown = Date.now(); onProgress.phase = progress.phase; print({ progress }); };
const [command, ...args] = process.argv.slice(2);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };

// Stops Nimbus with its supervisor and waits until both are gone.
async function stopNimbus() {
  const read = (name) => { try { return fs.readFileSync(path.join(DATA, name), 'utf8'); } catch { return ''; } };
  const pids = [Number(read('server.pid')), (() => { try { return JSON.parse(read('supervisor.lock')).pid; } catch { return 0; } })()].filter((pid) => pid > 0);
  // Start-Nimbus.ps1 knows this mark: when the program behind the number is gone, for example after a power cut, Nimbus starts again.
  fs.writeFileSync(path.join(DATA, 'stop.request'), 'restore ' + process.pid);
  try { await fetch(`http://127.0.0.1:${process.env.PORT || 8787}/api/admin/shutdown`, { method: 'POST', headers: { 'x-nimbus-admin': fs.readFileSync(path.join(DATA, 'admin.token'), 'utf8').trim(), 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(30_000) }); } catch { /* it may already be down */ }
  for (let i = 0; i < 300; i++) { if (!fs.existsSync(path.join(DATA, 'supervisor.lock')) && !pids.some(alive)) return; await wait(1000); }
  fs.rmSync(path.join(DATA, 'stop.request'), { force: true });
  throw new Error('Nimbus did not stop within five minutes');
}
// Starts Nimbus the way Windows does at sign-in and waits until it answers.
async function startNimbus() {
  fs.rmSync(path.join(DATA, 'stop.request'), { force: true });
  await new Promise((resolve, reject) => execFile('schtasks.exe', ['/run', '/tn', 'Nimbus'], { windowsHide: true }, (error) => error ? reject(new Error('The Nimbus task could not be started')) : resolve()));
  for (let i = 0; i < 300; i++) { try { if ((await fetch(`http://127.0.0.1:${process.env.PORT || 8787}/health`, { signal: AbortSignal.timeout(5000) })).ok) return; } catch { /* not yet */ } await wait(1000); }
  throw new Error('Nimbus did not answer within five minutes after its start');
}

try {
  let result;
  if (command === '--export-key') {
    if (!args[0]) throw new Error('Name a new file for the recovery key');
    fs.writeFileSync(path.resolve(args[0]), (await recoveryKey(DATA)).toString('base64') + '\n', { flag: 'wx', mode: 0o600 }); result = { ok: true, file: path.resolve(args[0]) };
  } else if (command === '--restore-old') {
    const [file, destination, keyFile] = args; if (!keyFile) throw new Error('Usage: backup.mjs --restore-old <file.nbak> <empty folder> <key file>');
    result = await restoreBackup({ file: path.resolve(file), destination: path.resolve(destination), key: Buffer.from(fs.readFileSync(keyFile, 'utf8').trim(), 'base64') });
  } else {
    const { target, store, options } = await backupSetup({ root: ROOT, data: DATA, onProgress });
    const known = () => listRuns(store).then((runs) => runs.map(({ ids, ...run }) => run));
    if (!command || command === '--type') {
      const type = command ? args[0] : 'manual'; if (!['manual', 'nightly'].includes(type)) throw new Error('Unknown type of backup: ' + type);
      result = { ...await runBackup({ ...options, type }), target };
      // The backup itself is saved by now; without this folder it only cannot be used on a new PC.
      try { await writeRestoreKit({ target, root: ROOT }); } catch (error) { result.ok = false; result.problems = [...result.problems, 'The folder for restoring on a new PC could not be written: ' + error.message]; }
      result.backups = await known();
    } else if (command === '--list') result = { ok: true, target, backups: await known() };
    else if (command === '--check') result = await store.check({ part: 'all' });
    else if (command === '--delete') {
      if (!args[0] || !(await known()).some((r) => r.run === args[0])) throw new Error('This backup does not exist: ' + args[0]);
      await store.clearDeadLocks(); result = { ok: true, removed: args[0], parts: await removeRuns(store, [args[0]]), backups: await known() };
    } else if (command === '--restore') {
      const report = path.join(DATA, 'restore-result.json'); let safetyRun = '';
      // This report is in place while files are being replaced. It is only read when the restore is cut off in the middle.
      const stop = async () => { await stopNimbus(); fs.writeFileSync(report, JSON.stringify({ ok: false, run: args[0], safety: safetyRun, at: Date.now(), error: `it was interrupted, for example because the PC was switched off, and some files may be from the wrong time. Restore ${args[0]} again, or ${safetyRun}, which holds the state from before.` })); };
      const start = async () => { fs.rmSync(report, { force: true }); await startNimbus(); };
      result = await restoreHere({ store, run: args[0], root: ROOT, work: options.stage, stop, start, allowIncomplete: args.includes('--incomplete'), onProgress,
        safety: async () => (safetyRun = (await runBackup({ ...options, type: 'before-restore' })).run) }).catch((error) => ({ ok: false, run: args[0], error: error.message }));
      result.at = Date.now(); fs.writeFileSync(report, JSON.stringify(result));
      // Even when putting back failed, a Nimbus that runs can show the message; its databases are only ever replaced whole.
      if (!result.ok && fs.existsSync(path.join(DATA, 'stop.request'))) await startNimbus().catch(() => {});
    } else throw new Error('Unknown command: ' + command);
  }
  if (result.ok === false) process.exitCode = 1;
  print(result);
} catch (error) { print({ ok: false, error: error.message, at: Date.now() }); process.exitCode = 1; }
