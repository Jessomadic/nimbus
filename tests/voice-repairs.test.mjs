// What he had to leave out is put right by itself (the owner, 2026-12-29).
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createRepairs} from '../runtime/voice/repairs.js';
import {inOrder} from '../runtime/voice/moves.js';
const setup = (o = {}) => { const s = {at: 1e12}; const r = createRepairs({db: new DatabaseSync(':memory:'), now: () => s.at, log: {}, ...o}); return {s, r, state: n => r.list().find(x => x.name === n)?.state}; };

test('finished but not on the card: it is loaded before everything else, and then it is done', async () => {
  const {r, state} = setup(); assert.equal(r.missed([{name: 'happy_cn', broken: false}, {name: 'happy'}, {name: '../x_cn'}, null, 5]), true); assert.equal(r.list().length, 1, 'only names with a sky');
  await r.tick({known: new Set(['happy_cn', 'idle_cn']), card: new Set(['idle_cn'])}); assert.equal(state('happy_cn'), 'loading');
  assert.deepEqual(inOrder([{name: 'ball_da'}, {name: 'idle_cn'}, {name: 'happy_cn'}], 'cn', r.urgent()).map(m => m.name), ['happy_cn', 'idle_cn', 'ball_da']);
  await r.tick({known: new Set(['happy_cn']), card: null}); assert.equal(state('happy_cn'), 'loading', 'without a screen nobody knows');
  await r.tick({known: new Set(['happy_cn']), card: new Set(['happy_cn'])}); assert.equal(state('happy_cn'), 'done'); assert.equal(r.urgent().size, 0);
});
test('broken on the card: loaded again', async () => {
  const {r, state} = setup(), known = new Set(['sorry_da']), card = new Set(['sorry_da']); r.missed([{name: 'sorry_da', broken: true}]); await r.tick({known, card}); assert.equal(state('sorry_da'), 'loading'); assert.ok(r.broken().has('sorry_da'));
  r.loaded('sorry_da'); assert.equal(r.broken().size, 0); await r.tick({known, card}); assert.equal(state('sorry_da'), 'done');
});
test('never made: rendered one at a time when the PC is free; not for this sky is no fault; three failures are enough until it is missed again', async () => {
  const made = []; let free = false, fail = false; const known = new Set(), {r, s, state} = setup({may: () => free, make: async (b, sc) => { made.push(b + '/' + sc); if (fail) throw new Error('no light'); if (b === 'butterfly') return 'not here'; known.add(b + '_' + sc); return 'made'; }});
  r.missed([{name: 'proud_td'}]); await r.tick({known, card: null}); assert.deepEqual(made, []); free = true; await r.tick({known, card: null}); assert.deepEqual(made, ['proud/td']); await r.tick({known, card: new Set(['proud_td'])}); assert.equal(state('proud_td'), 'done');
  r.missed([{name: 'butterfly_wn'}]); await r.tick({known, card: null}); assert.equal(state('butterfly_wn'), 'done');
  fail = true; r.missed([{name: 'hello_fd'}]); for (let i = 0; i < 5; i++) await r.tick({known, card: null}); assert.equal(made.filter(x => x === 'hello/fd').length, 3); assert.equal(state('hello_fd'), 'failed');
  r.missed([{name: 'hello_fd'}]); assert.equal(state('hello_fd'), 'failed'); s.at += 2 * 3600e3; r.missed([{name: 'hello_fd'}]); assert.equal(state('hello_fd'), 'open', 'later it is tried again');
});

test('signs that are no movements are not repaired', () => {
  const {r} = setup(); assert.equal(r.missed([{name: 'cancel_cn'}], new Set(['happy', 'idle'])), false); assert.equal(r.missed([{name: 'happy_cn'}], new Set(['happy'])), true); assert.equal(r.list().length, 1);
});
