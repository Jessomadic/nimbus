import nodeTest from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
const test = process.platform === 'win32' ? nodeTest : nodeTest.skip;

test('after a power cut in a restore Nimbus starts by itself again; a wanted stop and a running restore still hold it', { timeout: 120000 }, (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nimbus-start-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'data')); fs.copyFileSync(new URL('../Start-Nimbus.ps1', import.meta.url), path.join(root, 'Start-Nimbus.ps1'));
  // Stands in for the first step of a real start, so that nothing is started here.
  fs.writeFileSync(path.join(root, 'Secure-Nimbus.ps1'), "throw 'the start goes on'");
  const mark = path.join(root, 'data', 'stop.request');
  const start = (text, age = 0) => { fs.writeFileSync(mark, text); if (age) fs.utimesSync(mark, new Date(Date.now() - age), new Date(Date.now() - age)); const r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(root, 'Start-Nimbus.ps1'), '-Automatic'], { encoding: 'utf8', windowsHide: true }); return { goesOn: /the start goes on/.test(r.stdout + r.stderr), marked: fs.existsSync(mark) }; };
  assert.deepEqual(start('stop'), { goesOn: false, marked: true }, 'the owner stopped Nimbus');
  assert.deepEqual(start('restore ' + process.pid), { goesOn: false, marked: true }, 'the restore still runs');
  assert.deepEqual(start('restore 99999999'), { goesOn: true, marked: false }, 'the restore is gone');
  assert.deepEqual(start('restore ' + process.pid, 864e5), { goesOn: true, marked: false }, 'the number belongs to a program started later');
});
