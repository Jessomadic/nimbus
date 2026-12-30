// The question about the state does not read the whole program again when nothing has changed (2026-12-29: once a second it stopped Nimbus).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as M from '../runtime/maintenance.js';
test('the quick look gives the same hash as the full one, and sees every change', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nimbus-quick-')); fs.mkdirSync(path.join(root, 'runtime')); const f = n => path.join(root, 'runtime', n);
  fs.writeFileSync(f('a.js'), 'one'); fs.writeFileSync(f('b.js'), 'two'); const m = new M.Maintenance({root, dataDir: path.join(root, 'data')}), same = () => assert.deepEqual(m.inventory({quick: true}), m.inventory());
  same(); const first = m.inventory({quick: true}).hash; const read = fs.readFileSync; let n = 0; fs.readFileSync = (...a) => { n++; return read(...a); }; try { assert.equal(m.inventory({quick: true}).hash, first); assert.equal(n, 0, 'nothing is read'); } finally { fs.readFileSync = read; }
  fs.writeFileSync(f('a.js'), 'two'); same(); assert.notEqual(m.inventory({quick: true}).hash, first, 'the same length, another content'); fs.rmSync(f('b.js')); same(); fs.writeFileSync(f('c.js'), 'new'); same(); fs.rmSync(root, {recursive: true, force: true});
});
