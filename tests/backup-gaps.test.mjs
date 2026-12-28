// The owner's rule: whatever is new has to come back after a restore from scratch. Every backup looks for it by itself.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findGaps, variablePaths } from '../runtime/backup-gaps.mjs';

const env = { LOCALAPPDATA: 'C:\\U\\me\\AppData\\Local', APPDATA: 'C:\\U\\me\\AppData\\Roaming', USERPROFILE: 'C:\\U\\me', ProgramFiles: 'C:\\Program Files', ProgramData: 'C:\\ProgramData', SystemRoot: 'C:\\Windows' };
test('places written with a variable are understood in every language that is used here', () => {
  for (const [text, want] of [
    ['& "%LOCALAPPDATA%\\Tool\\run.exe" x', 'C:\\U\\me\\AppData\\Local\\Tool\\run.exe'], ['$x = "$env:LOCALAPPDATA\\Tool\\a.ps1"', 'C:\\U\\me\\AppData\\Local\\Tool\\a.ps1'], ["Join-Path $HOME '.tool\\bin'", 'C:\\U\\me\\.tool\\bin'],
    ["path.join(process.env.LOCALAPPDATA, 'Microsoft/WindowsApps/blender-launcher.exe')", 'C:\\U\\me\\AppData\\Local\\Microsoft\\WindowsApps\\blender-launcher.exe'], ["path.join(process.env.LOCALAPPDATA || '', 'Tool')", 'C:\\U\\me\\AppData\\Local\\Tool'], ["path.join(os.homedir(),'.unsloth','llama.cpp')", 'C:\\U\\me\\.unsloth\\llama.cpp'],
    ['os.environ.get("LOCALAPPDATA") or os.path.expanduser("~"), "Bridge")', 'C:\\U\\me\\AppData\\Local\\Bridge'], ["Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Bridge'", 'C:\\U\\me\\AppData\\Local\\Bridge'],
  ]) assert.ok(variablePaths(text, env).includes(want), text + ' -> ' + variablePaths(text, env));
  assert.deepEqual(variablePaths('%PATH%\\x and process.env.SECRET, "y"', env), []);
});
test('only what a restore would not bring back is named, once, with the program that uses it', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nimbus-gaps-')); t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const put = (n, d) => { fs.mkdirSync(path.dirname(path.join(root, n)), { recursive: true }); fs.writeFileSync(path.join(root, n), d); };
  put('skills/a/run.mjs', String.raw`run('D:\New\tool.exe');run('D:\New\more\x.dll');run('D:\Saved\ok.exe');run('D:\Saved\left\big.bin');run('D:\Media');run('C:\Windows\System32\cmd.exe');run('D:\Gone\old.exe');join(process.env.LOCALAPPDATA, 'Fresh')`);
  put('skills/b/start.ps1', '& "D:\\New\\tool.exe"; & "D:\\Installed\\p.exe"; & "D:\\Link\\in.exe"'); put('skills/node_modules/x/index.js', '"D:\\Foreign\\x.exe"'); put('skills/a/tests/t.mjs', '"D:\\OnlyTest\\x.exe"'); put('skills/a/readme.md', 'D:\\Text\\x.exe');
  const gaps = findGaps({ roots: [path.join(root, 'skills')], covered: ['D:\\Saved', 'D:\\Installed'], leftOut: ['D:\\Saved\\left'], known: ['D:\\Media'], env, exists: (p) => !/Gone/.test(p), real: (p) => p.replace('D:\\Link', 'D:\\Saved') });
  assert.deepEqual(gaps.map((g) => g.path), ['C:\\U\\me\\AppData\\Local\\Fresh', 'D:\\New\\more\\x.dll', 'D:\\New\\tool.exe', 'D:\\Saved\\left\\big.bin'].sort((a, b) => a.localeCompare(b)));
  assert.match(gaps.find((g) => g.path.endsWith('tool.exe')).from, /run\.mjs$/);
});

test('a model on the server without a noted source is named', async (t) => {
  const { unknownModels } = await import('../runtime/backup-setup.mjs'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nimbus-srv-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'model-sources.json'), JSON.stringify([{ file: 'M\\a.gguf', url: 'x', sha256: 'y' }])); fs.writeFileSync(path.join(dir, 'server.json'), '\ufeff' + JSON.stringify({ modelFiles: [{ file: 'm\\A.gguf' }, { file: 'M\\new.gguf' }, { file: 'M\\note.txt' }] }));
  assert.deepEqual(unknownModels(dir).map((g) => g.path), ['Jesse-server: M\\new.gguf, nobody noted where it came from']);
  assert.match(unknownModels(path.join(dir, 'none'))[0].path, /cannot be read/);
});

test('the model of this PC belongs to a restore, also while its switch is off', async () => {
  const { nodeModels } = await import('../runtime/backup-setup.mjs');
  assert.deepEqual(nodeModels({ local: { nodes: [{ start: 'here', enabled: false, file: 'a.gguf', images: 'b.gguf' }, { start: 'there', enabled: true, url: 'x' }, { start: 'here', enabled: true, file: 'c.gguf' }] } }), ['a.gguf', 'b.gguf', 'c.gguf']); assert.deepEqual(nodeModels({}), []);
});
