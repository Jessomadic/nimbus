import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { createGraphicsCard } from '../runtime/graphics-card.js';

const setup = (t, over = {}) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nimbus-card-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })); const s = { dir, at: 1000, log: [], living: new Set([11, 12]), free: () => fs.existsSync(path.join(dir, 'free.json')), ask: (pid, reason = 'Blender') => fs.writeFileSync(path.join(dir, pid + '.json'), JSON.stringify({ reason })) };
  s.card = createGraphicsCard({ dir, config: () => ({}), living: (p) => s.living.has(p), now: () => s.at, log: { log: (x) => s.log.push(x) }, borrow: async (c, { reason }) => { s.log.push('borrowed ' + reason); return { release: () => s.log.push('released') }; }, ...over }); return s; };
test('the model steps aside once, and comes back a little after the last program has ended, also after a crash', async (t) => {
  const s = setup(t); await s.card.look(); assert.deepEqual(s.log, []); s.ask(11); await s.card.look(); await s.card.look(); assert.deepEqual(s.log, ['borrowed Blender']); assert.ok(s.free());
  s.ask(12); fs.unlinkSync(path.join(s.dir, '11.json')); await s.card.look(); assert.ok(s.card.held()); s.living.delete(12); await s.card.look(); assert.ok(s.card.held(), 'not at once: often the next one follows'); assert.ok(!fs.existsSync(path.join(s.dir, '12.json')), 'the request of a crashed program is cleared away');
  s.at += 6000; await s.card.look(); assert.deepEqual(s.log, ['borrowed Blender', 'released']); assert.ok(!s.free());
});
test('while something else uses it, it is asked again, and told once', async (t) => {
  let n = 0; const s = setup(t, { borrow: async () => { if (++n < 3) throw new Error('Jesse-PC is already in use for subtitles'); return { release() {} }; } }); s.ask(11); await s.card.look(); await s.card.look(); assert.ok(!s.free()); await s.card.look(); assert.ok(s.free()); assert.equal(s.log.length, 1);
});
test('a real program asks, waits, works and leaves nothing behind; without Nimbus it just goes on', async (t) => {
  const s = setup(t, { living: undefined }), data = fs.mkdtempSync(path.join(os.tmpdir(), 'nimbus-card-data-')); t.after(() => fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const run = () => new Promise((r) => { const p = spawn(process.execPath, ['--input-type=module', '-e', `import {needGraphicsCard as n} from ${JSON.stringify(pathToFileURL(path.resolve('runtime/graphics-card.mjs')).href)}; console.log(n('test', {data: process.env.D, seconds: 20}))`], { env: { ...process.env, D: data } }); let o = ''; p.stdout.on('data', (d) => { o += d; }); p.on('close', () => r(o.trim())); });
  assert.equal(await run(), 'false'); fs.writeFileSync(path.join(data, 'server.pid'), String(process.pid)); const dir = path.join(data, 'graphics-card'), log = [], card = createGraphicsCard({ dir, config: () => ({}), borrow: async () => { log.push('b'); return { release: () => log.push('r') }; } }).start(); t.after(() => card.stop());
  assert.equal(await run(), 'true'); assert.deepEqual(log, ['b']); assert.deepEqual(fs.readdirSync(dir), ['free.json']); void s;
});
