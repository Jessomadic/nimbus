// The order in which a new memory card is filled.
import test from 'node:test';
import assert from 'node:assert/strict';
import {inOrder} from '../runtime/voice/moves.js';

test('first how he is all the time under the sky of now, then under all others, then what he does', () => {
  const list = ['alarm_clock_da', 'ball_cd', 'ball_da', 'idle_breath_da', 'idle_cd', 'idle_da', 'idle_n4', 'party', 'talking_cd', 'talking_da', 'asleep_cd', 'idle_breath_cd'].map(name => ({name, size: 1})), names = (l, s) => inOrder(l, s).map(m => m.name);
  const a = names(list, 'cd'); assert.deepEqual(a.slice(0, 3), ['idle_cd', 'talking_cd', 'asleep_cd']); assert.deepEqual(a.slice(3, 7), ['idle_da', 'idle_n4', 'talking_da', 'ball_cd']); assert.equal(a[7], 'idle_breath_cd'); assert.equal(a.length, 12); assert.deepEqual([...a].sort(), list.map(m => m.name).sort(), 'nothing is lost');
  assert.equal(names(list, 'da')[0], 'idle_da'); assert.ok(names(list, null).length === 12); assert.deepEqual(inOrder([], 'da'), []); assert.equal(list[0].name, 'alarm_clock_da', 'the list itself stays as it was');
});
