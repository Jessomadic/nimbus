// How much of the Claude plan is used (runtime/claude-usage.js), as Claude Code itself says it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nimbus-claude-usage-')); process.env.NIMBUS_DATA = dir; const {db} = await import('../db.js'), U = await import('../runtime/claude-usage.js'), {noteClaudeRateLimit} = await import('../runtime/claude.js'); test.after(() => { db.close(); fs.rmSync(dir, {recursive: true, force: true}); });
const ANSWER = 'You are currently using your subscription to power your Claude Code usage\n\nCurrent session: 21% used · 1h 50m of 5h · resets Dec 31, 6:20pm (America/New_York)\nCurrent week (all models): 62% used · day 4 of 7 · resets Jan 4, 2027, 3pm (America/New_York)\nCurrent week (Opus): 7.5% used\n\nLast 24h · 699 requests\n  95%  Start fresh';
const now = Date.UTC(2026, 11, 31, 19, 30); let started = 0;
const program = (answer, code = 0) => (bin, args) => { started++; assert.deepEqual(args.slice(0, 2), ['-p', '/usage']); const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.kill = () => {}; setTimeout(() => { child.stdout.end(typeof answer === 'string' ? answer : JSON.stringify(answer)); setTimeout(() => child.emit('close', code), 5); }, 5); return child; };
const ask = (answer, at, code) => U.claudeUsage({bin: 'claude', env: {}, c: {}, spawnProcess: program(answer, code)}, at);

test('the numbers and the times are read as Claude Code writes them', () => {
  assert.deepEqual(U.readUsage(ANSWER, now), [{label: '5-hour limit', used: 21, resets: '2026-12-31T23:20:00.000Z'}, {label: 'Weekly limit', used: 62, resets: '2027-01-04T20:00:00.000Z'}, {label: 'Weekly Opus', used: 7.5, resets: null}]); assert.deepEqual(U.readUsage('Nothing here. 95% of all'), []);
  const at = text => new Date(U.resetTime(text, now)).toISOString(); assert.equal(at('6:20pm (America/New_York)'), '2026-12-31T23:20:00.000Z'); assert.equal(at('1am (America/New_York)'), '2027-01-01T06:00:00.000Z', 'tomorrow'); assert.equal(at('Jan 2, 12am (Europe/Berlin)'), '2027-01-01T23:00:00.000Z', 'the next year'); assert.equal(at('Jan 2 at 12pm (UTC)'), '2027-01-02T12:00:00.000Z'); assert.equal(U.resetTime('soon'), null); assert.equal(U.resetTime('6pm (No/Where)'), null);
});
test('it is asked behind the answer, at most every five minutes, and one at a time', async () => {
  const first = ask({num_turns: 0, duration_api_ms: 0, result: ANSWER}, now); assert.deepEqual([first.windows, first.asking], [[], true]); ask({}, now); await U.usageSettled(); assert.equal(started, 1); const t = Date.now(), seen = ask({}, t); assert.deepEqual([seen.windows[0].used, seen.asking, started], [21, false, 1]);
  ask({num_turns: 0, result: ANSWER.replace('21%', '30%')}, t + 6 * 60000); await U.usageSettled(); assert.equal(started, 2); assert.equal(U.claudeUsage({}, t).windows[0].used, 30); assert.equal(U.claudeUsage({}, Date.UTC(2027, 0, 1)).windows[0].used, 0, 'started again since'); assert.equal(U.claudeUsage({}, Date.UTC(2027, 0, 1)).windows[1].used, 62);
});
test('what comes with an answer of Claude counts as well', () => {
  noteClaudeRateLimit({status: 'allowed', unifiedWindows: {five_hour: {utilization: 0.42, resetsAt: 4e9}, seven_day: {utilization: 0.615, resetsAt: 4e9}, other: {utilization: 1}}}); assert.deepEqual(U.claudeUsage({}).windows.map(w => [w.label, w.used]), [['5-hour limit', 42], ['Weekly limit', 61.5], ['Weekly Opus', 7.5]]); noteClaudeRateLimit({status: 'allowed'}); noteClaudeRateLimit(null); assert.equal(U.claudeUsage({}).windows[0].used, 42);
});
test('a failure keeps the last numbers, and a Claude Code that would ask the model is never asked again', async t => {
  t.mock.method(console, 'error', () => {}); const later = n => Date.now() + n * 6 * 60000; for (const [i, bad] of ['no json', {num_turns: 0, result: 'nothing'}].entries()) { ask(bad, later(i + 1)); await U.usageSettled(); } assert.equal(U.claudeUsage({}).windows[0].used, 42); const n = started;
  ask({num_turns: 1, duration_api_ms: 900, result: ANSWER}, later(9)); await U.usageSettled(); ask({num_turns: 0, result: ANSWER}, later(99)); assert.equal(started, n + 1); assert.equal(U.claudeUsage({}).windows[0].used, 42); U.forgetUsage(); assert.deepEqual(U.claudeUsage({}).windows, []);
});
