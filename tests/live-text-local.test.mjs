// Step 04: live text from the local model. createAnswerStream passes the pieces of the
// answer to a live text while the model writes; without live nothing changes.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createAnswerStream} from '../runtime/local-stream.js';

const line = delta => 'data: ' + JSON.stringify({model: 'm', choices: [{index: 0, delta}]}) + '\n\n';
const end = reason => 'data: ' + JSON.stringify({model: 'm', choices: [{index: 0, delta: {}, finish_reason: reason}], usage: {prompt_tokens: 5, completion_tokens: 3}}) + '\n\ndata: [DONE]\n\n';
const call = (args, id) => ({tool_calls: [{index: 0, ...(id ? {id} : {}), function: {...(id ? {name: 'x'} : {}), arguments: args}}]});
const notes = () => { const calls = []; return {calls, push: t => calls.push(t), restart: () => calls.push('RESTART')}; };

test('the examples of the step: thinking is silent, text goes live, a tool call restarts once', () => {
  const n = notes(), s = createAnswerStream({live: n});
  s.push(line({reasoning_content: 'let me think'}));
  assert.deepEqual(n.calls, [], 'thinking never reaches the live text');
  s.push(line({content: 'Good '}));
  s.push(line({content: 'morning'}));
  s.push(line({content: ''}));
  assert.deepEqual(n.calls, ['Good ', 'morning'], 'empty text is not pushed');
  s.push(line(call('{', 'c1')));
  assert.deepEqual(n.calls, ['Good ', 'morning', 'RESTART'], 'the first tool call part restarts the live text');
  s.push(line(call('}')));
  s.push(line(call('{}', 'c2')));
  assert.deepEqual(n.calls, ['Good ', 'morning', 'RESTART'], 'tool arguments are never pushed and it restarts only once');
  s.push(end('tool_calls'));
  const r = s.result();
  assert.equal(r.failure, null);
  assert.equal(r.data.choices[0].message.content, 'Good morning');
  assert.equal(r.data.choices[0].message.tool_calls.length, 1);
});

test('reasoning and tool arguments are never given to the live text', () => {
  const n = notes(), s = createAnswerStream({live: n});
  s.push(line({reasoning: 'plain reasoning too'}));
  s.push(line({reasoning_content: 'and this one'}));
  assert.deepEqual(n.calls, []);
  s.push(line(call('{"a": 1}')));
  s.push(end('tool_calls'));
  assert.deepEqual(n.calls, ['RESTART']);
});

test('without live nothing changes', () => {
  const s = createAnswerStream();
  s.push(line({content: 'Good '}));
  s.push(line(call('{}', 'c1')));
  s.push(end('tool_calls'));
  const r = s.result();
  assert.equal(r.failure, null);
  assert.equal(r.data.choices[0].message.content, 'Good ');
  assert.equal(r.data.choices[0].message.tool_calls.length, 1);
});
