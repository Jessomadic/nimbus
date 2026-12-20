import test from 'node:test';
import assert from 'node:assert/strict';
import {usageTotals} from '../runtime/usage.js';
// One shape for every provider, so Nimbus can show how much input came from a cache.
test('usage from Unsloth, Claude and Codex normalizes to input, cached, cache writes and output',()=>{
  assert.deepEqual(usageTotals({prompt_tokens:61000,completion_tokens:150,prompt_tokens_details:{cached_tokens:59000}}),{input:61000,cached:59000,cacheWrite:0,output:150});
  assert.deepEqual(usageTotals({inputTokens:120000,cachedInputTokens:110000,cacheWriteInputTokens:9000,outputTokens:800}),{input:120000,cached:110000,cacheWrite:9000,output:800});
  assert.deepEqual(usageTotals({}),{input:0,cached:0,cacheWrite:0,output:0});
  assert.deepEqual(usageTotals(undefined),{input:0,cached:0,cacheWrite:0,output:0});
});
