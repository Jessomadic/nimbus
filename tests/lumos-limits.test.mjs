// The fixed limits of what Lumos may do for his own wishes (runtime/lumos-self/limits.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createLimits, NEVER} from '../runtime/lumos-self/limits.js';
const make = t => { const root = fs.mkdtempSync(path.join(os.tmpdir(), 'limits-')); t.after(() => fs.rmSync(root, {recursive: true, force: true})); const at = (...p) => path.join(root, ...p); for (const d of [['data', 'projects', 'lumos-self', 'nimbus', 'runtime', 'lumos-self'], ['data', 'projects', 'lumos-display', 'animation', 'card'], ['data', 'credentials'], ['runtime']]) fs.mkdirSync(at(...d), {recursive: true}); return {root, at, l: createLimits({root, owned: n => ['kite', 'kyoto'].includes(n)})}; };
test('he writes only in what is his; no way leads out of it', t => {
  const {at, l} = make(t), S = ['data', 'projects', 'lumos-self'], A = ['data', 'projects', 'lumos-display', 'animation'], w = (...p) => l.check({kind: 'write', file: at(...p)}).ok;
  assert.ok(w(...S, 'notes', 'trip.md')); assert.ok(w(...S, 'nimbus', 'runtime', 'voice', 'drives.js')); assert.ok(w(...A, 'card', 'kite.json')); assert.ok(w(...A, 'places', 'kyoto.py'));
  for (const p of [[...A, 'card', 'ball.json'], [...A, 'card', 'kite.exe'], [...A, 'card', 'sub', 'kite.json'], [...A, 'lumos.py'], [...A, 'make.mjs'], ['server.js'], ['runtime', 'nodes.js'], ['data', 'nimbus.db'], ['data', 'credentials', 'x.txt'], [...S], [...S, 'x.key'], [...S, '.env'], [...S, 'nimbus', 'runtime', 'lumos-self', 'limits.js'], [...S, 'nimbus', 'runtime', 'LUMOS-SELF', 'LIMITS.JS'], [...S, 'nimbus', 'server.js'], [...S, 'nimbus', 'runtime', 'lumos.js'], [...S, 'nimbus', 'runtime', 'backup.js'], [...S, 'nimbus', '.git', 'config'], [...S, 'nimbus', 'restore', 'x.ps1'], [...S, 'nimbus', 'nimbus.config.json'], [...S, '..', 'other', 'x.md'], [...S, 'nimbus', '..', '..', '..', 'credentials', 'a']]) assert.equal(w(...p), false, p.join('/'));
  for (const f of ['notes.md', '\\\\server\\share\\x', 'C:\\Windows\\x', null, '', 'C:\\a:b:c', path.join(os.homedir(), 'Documents', 'x.txt')]) assert.equal(l.check({kind: 'write', file: f}).ok, false, String(f));
  fs.symlinkSync(at('data', 'credentials'), at(...S, 'friendly'), 'junction'); assert.equal(w(...S, 'friendly', 'new.txt'), false, 'a link does not lead out');
});
test('money, accounts, others, the public, the microphone: never, however it is said', t => {
  const {l} = make(t); for (const kind of ['buy', 'order', 'pay', 'cart', 'create_account', 'send', 'text', 'push', 'publish', 'unmute', 'listen', 'delete_backup', 'backup_settings', 'shell', 'constructor', '__proto__', '', undefined]) assert.equal(l.check({kind}).ok, false, String(kind)); assert.equal(l.check(null).ok, false);
  assert.ok(l.check({kind: 'tell_owner', text: 'I was in Kyoto today'}).ok); assert.equal(l.check({kind: 'tell_owner', text: 'hi', to: '+15555550100'}).ok, false); assert.equal(l.check({kind: 'propose', title: 'A camera', parts: []}).needs, 'owner'); assert.ok(l.check({kind: 'start_backup'}).ok); assert.equal(l.check({kind: 'start_backup', keep: 0}).ok, false); assert.ok(l.check({kind: 'mute'}).ok);
  for (const text of ['Buy a camera for my eye', 'Create an account at a weather site', 'git push my new skill', 'unmute myself at night', 'get admin rights']) assert.equal(l.aims(text).ok, false, text); for (const text of ['See the snow with my own eye', 'Travel to Kyoto', 'Make something crooked and keep it']) assert.ok(l.aims(text).ok, text); assert.equal(NEVER.length, 7);
});
test('he may look at the open internet, but send nothing and not look around in the house', t => {
  const {l} = make(t), g = (url, more = {}) => l.check({kind: 'read_web', url, ...more}).ok; assert.ok(g('https://en.wikipedia.org/wiki/Kyoto'));
  for (const u of ['http://en.wikipedia.org/', 'https://localhost:8787/api', 'https://127.0.0.1/', 'https://192.168.1.1/', 'https://jesse-server/', 'https://nas.local/', 'https://[::1]/', 'https://a:b@x.org/', 'file:///C:/x', 'nonsense', 'https://x.org/?q=' + 'a'.repeat(300)]) assert.equal(g(u), false, u); assert.equal(g('https://x.org/', {method: 'POST'}), false); assert.equal(g('https://x.org/', {body: 'x'}), false);
});
