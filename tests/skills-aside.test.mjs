// The look through the skills must not stop everything else (2026-12-29: two seconds of silence while Lumos was speaking).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {listSkills} from '../runtime/skills-aside.js';
import {discoverSkills} from '../runtime/skills.js';
test('beside the main thread it finds the same, and the main thread goes on', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nimbus-skills-'));
  try {
    for (let i = 0; i < 300; i++) { fs.mkdirSync(path.join(root, 's' + i)); fs.writeFileSync(path.join(root, 's' + i, 'SKILL.md'), `---\nname: skill ${i}\ndescription: number ${i}\n---\n` + 'text '.repeat(4000)); }
    const read = fs.readFileSync; let here = 0; fs.readFileSync = (...a) => { if (String(a[0]).startsWith(root)) here++; return read(...a); };
    let got; try { got = await listSkills([root], {query: 'number', limit: 20}); } finally { fs.readFileSync = read; }
    assert.equal(here, 0, 'nothing is read in the main thread');
    assert.equal(got.total, 300); assert.deepEqual(got, JSON.parse(JSON.stringify(discoverSkills([root], {query: 'number', limit: 20}))));
    await assert.rejects(listSkills([root], {limit: 0}), RangeError);
  } finally { fs.rmSync(root, {recursive: true, force: true}); }
});
