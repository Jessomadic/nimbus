// Step 18: the quick models through createTurns. Paid use is never allowed,
// the warm client is handed out and prepared again after every codex-family turn.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createTurns} from '../runtime/voice/turns.js';

const wait = ms => new Promise(r => setTimeout(r, ms));
const turn = {instructions: 'I', messages: [{role: 'user', content: 'q'}], tools: ['T'], callTool: async () => {}, signal: 'S', live: 'L'};

function setup(overrides = {}) {
  const calls = [];
  const warm = {n: 0, take: () => 'client', async prepare() { this.n++; if (overrides.warmThrows) throw new Error('ignored'); }};
  const t = createTurns({
    getConfig: () => ({billing: {allowPaidUsage: true}, x: 1}),
    cwd: 'C',
    codexTurn: async o => { calls.push(['codex', o]); return {text: 'from codex'}; },
    claudeTurn: async o => { calls.push(['claude', o]); return {text: 'from claude'}; },
    nodeChat: async (m, o) => { calls.push(['local', m, o]); return {message: {content: 'from local'}}; },
    cloudModel: async n => 'gpt-' + n,
    claudeModel: n => 'id-' + n,
    warm,
    ...overrides.turns,
  });
  return {t, calls, warm};
}

test('every model has a function and nothing else', () => {
  const {t} = setup();
  assert.deepEqual(Object.keys(t).sort(), ['astra', 'claude-haiku', 'claude-opus', 'claude-sonnet', 'local', 'luna', 'sol', 'terra']);
});

test('the codex family: right model, never paid, warm client in advance', async () => {
  const {t, calls, warm} = setup();
  assert.equal(await t.sol(turn), 'from codex');
  const c = calls[0][1];
  assert.equal(c.model, 'gpt-sol');
  assert.equal(c.effort, 'low');
  assert.deepEqual([c.instructions, c.tools, c.cwd, c.signal, c.live, c.allowPaid], ['I', ['T'], 'C', 'S', 'L', false]);
  assert.equal(c.clientFactory(), 'client');
  await wait(5);
  assert.equal(warm.n, 1, 'prepared again after the turn');
});

test('paid use is never allowed, whatever the settings say', async () => {
  const {t, calls} = setup();
  await t.terra(turn);
  await t['claude-sonnet'](turn);
  assert.deepEqual(calls.map(c => c[1].allowPaid), [false, false]);
});

test('the claude family: its own model, no warm prepare', async () => {
  const {t, calls, warm} = setup();
  assert.equal(await t['claude-opus'](turn), 'from claude');
  const c = calls[0][1];
  assert.deepEqual([c.model, c.effort, c.cwd, c.signal, c.live], ['id-claude-opus', 'low', 'C', 'S', 'L']);
  await wait(5);
  assert.equal(warm.n, 0);
});

test('local: system message first, voice session, full_lumos calls the tool', async () => {
  const {t, calls} = setup();
  assert.equal(await t.local(turn), 'from local');
  const [m, o] = calls[0].slice(1);
  assert.deepEqual(m, [{role: 'system', content: 'I'}, {role: 'user', content: 'q'}]);
  assert.deepEqual([o.think, o.priority, o.session, o.live, o.c.x], [false, true, 'voice', 'L', 1]);
  // Now the same, but the model asks for full_lumos.
  const t2 = createTurns({
    getConfig: () => ({}), cwd: 'C',
    codexTurn: async () => ({text: ''}), claudeTurn: async () => ({text: ''}),
    nodeChat: async () => ({message: {content: '', tool_calls: [{function: {name: 'full_lumos'}}]}}),
    cloudModel: async n => n, claudeModel: n => n,
  });
  let called = null;
  await t2.local({...turn, callTool: async (name, args) => { called = [name, args]; }});
  assert.deepEqual(called, ['full_lumos', {}]);
});

test('after an error the warm client is prepared again, and errors of prepare are ignored', async () => {
  const {t, warm} = setup({turns: {codexTurn: async () => { throw new Error('limit'); }}});
  await assert.rejects(t.luna(turn), /limit/);
  await wait(5);
  assert.equal(warm.n, 1, 'also after an error');
  const s2 = setup({warmThrows: true});
  assert.equal(await s2.t.sol(turn), 'from codex');
  await wait(5); // the rejected prepare must not come out as an unhandled error
});

test('without a warm client everything still works', async () => {
  const {t, calls} = setup({turns: {warm: null}});
  assert.equal(await t.sol(turn), 'from codex');
  assert.equal('clientFactory' in calls[0][1], false);
});
