// Runs bin/backup.mjs beside the server: follows its progress and ends it only when it stands still.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// The storage program reports a standstill itself after 20 minutes; this covers the steps around it.
const STALL_MS = 30 * 60_000;
const failed = (error) => ({ ok: false, at: Date.now(), error });

export function superviseBackup({ command, args, stallMs = STALL_MS, onProgress = () => {} }) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let buffer = '', errors = '', seen = '', last = null, result = null, stalled = false, broken = '', timer;
    const arm = () => { clearTimeout(timer); timer = setTimeout(() => { stalled = true; child.kill(); }, stallMs); };
    const read = (line) => {
      let value; try { value = JSON.parse(line); } catch { return; }
      if (value?.progress) { const text = JSON.stringify(value.progress); if (text !== seen) { seen = text; arm(); } last = value.progress; onProgress(last); } else if (typeof value?.ok === 'boolean') result = value;
    };
    arm();
    child.stdout.setEncoding('utf8').on('data', (text) => { const lines = (buffer + text).split('\n'); buffer = lines.pop(); lines.forEach(read); });
    child.stderr.setEncoding('utf8').on('data', (text) => { errors = (errors + text).slice(-500); });
    child.on('error', (error) => { broken = error.message; });
    child.on('close', (code) => {
      clearTimeout(timer); if (buffer) read(buffer);
      if (stalled) resolve(failed(`The backup made no progress for ${Math.round(stallMs / 60_000)} minutes (${last?.phase || 'start'})`));
      else resolve(result || failed(broken || 'The backup program ended without a result' + (errors.trim() ? ': ' + errors.trim().slice(-300) : ` (code ${code})`)));
    });
  });
}

// A restore replaces the server's own files, so it runs on its own and outlives the server.
// Its output goes to a file outside Nimbus, because everything inside is replaced.
export function startRestore({ command, args, log = path.join(os.tmpdir(), 'nimbus-restore.log'), onExit = () => {} }) {
  const out = fs.openSync(log, 'w');
  try {
    const child = spawn(command, args, { cwd: os.tmpdir(), detached: true, windowsHide: true, stdio: ['ignore', out, out] });
    child.on('error', () => onExit()); child.on('exit', () => onExit()); child.unref();
  } finally { fs.closeSync(out); }
  return { progress() { try { return JSON.parse(fs.readFileSync(log, 'utf8').trim().split('\n').filter((l) => l.startsWith('{"progress"')).pop()).progress; } catch { return null; } } };
}
export function takeRestoreResult(file) {
  let result; try { result = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
  fs.rmSync(file, { force: true });
  return result;
}
