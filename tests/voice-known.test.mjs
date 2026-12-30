// What is known is used at once and asked anew in the background; the usage of the plan is read while the owner ends his question.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createKnown} from '../runtime/voice/known.js';
import {createWarm} from '../runtime/voice/warm.js';
const settle = () => new Promise(r => setTimeout(r, 5));

test('known things do not make anybody wait, failures are not kept', async () => {
  let at = 0, n = 0, ok = true; const k = createKnown(async () => ({ok, n: ++n}), {freshMs: 100, mostMs: 1000, now: () => at});
  assert.equal((await k.get()).n, 1); at = 50; assert.equal((await k.get()).n, 1); assert.equal(n, 1, 'fresh: not asked again');
  at = 200; assert.equal((await k.get()).n, 1, 'the old one at once'); await settle(); assert.equal((await k.get()).n, 2, 'and the new one next time');
  ok = false; at = 400; assert.equal((await k.get()).n, 2); await settle(); assert.equal((await k.get()).n, 2, 'a failure does not take its place'); await settle();
  at = 2000; assert.equal((await k.get()).ok, false, 'too old: asked, and the failure is told');
  const bad = createKnown(async () => { throw new Error('off'); }); bad.prepare(); await settle(); await assert.rejects(bad.get());
});

test('the usage is read once in advance, only for the next question and only for a few seconds', async () => {
  let at = 0; const made = [], create = () => { const c = {closed: false, asked: [], initialize: async () => {}, request: async m => { c.asked.push(m); return {m, n: c.asked.length}; }, close() { c.closed = true; }}; made.push(c); return c; };
  const w = createWarm({create, now: () => at}); w.limits(); await w.prepare(); w.limits(); w.limits(); await settle();
  assert.deepEqual(made[0].asked, ['account/read', 'account/rateLimits/read'], 'read once'); at = 1000; let c = w.take();
  await c.request('account/rateLimits/read'); assert.equal(made[0].asked.length, 2, 'the question uses it'); await c.request('account/rateLimits/read'); assert.equal(made[0].asked.length, 3, 'a second time it is read anew');
  await w.prepare(); w.limits(); await settle(); at = 9000; c = w.take(); const before = made[1].asked.length; await c.request('account/rateLimits/read'); assert.equal(made[1].asked.length, before + 1, 'older than five seconds: read anew');
});

test('server.js hands the client that is prepared to the one who uses it', async () => {
  const fs = await import('node:fs'), text = fs.readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  assert.equal(text.match(/createWarm\(\{/g).length, 1, 'only one'); assert.match(text, /createVoice\(\{[^]{0,300}?warm:voiceWarm,/); assert.match(text, /createTurns\(\{warm:voiceWarm,/);
});
