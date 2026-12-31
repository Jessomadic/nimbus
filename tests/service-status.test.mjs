import test from 'node:test';
import assert from 'node:assert/strict';
import {localService, openaiService, claudeService, serviceStatuses} from '../runtime/service-status.js';

const c = (local = {}) => ({local: {enabled: true, baseUrl: 'http://127.0.0.1:8888/v1', model: 'gemma', ...local}, cloud: {enabled: true}});
const key = {configured: true, valid: true};

test('Unsloth reports off, missing or rejected key, running, startable and unreachable with the real reason', () => {
  assert.equal(localService({c: c({enabled: false})}).state, 'off');
  assert.equal(localService({c: c(), key: {configured: false}}).label, 'No API key');
  assert.equal(localService({c: c(), key: {configured: true, valid: false, message: 'Unsloth rejected this key'}}).detail, 'Unsloth rejected this key');
  const running = localService({c: c(), key, catalog: {ok: true, models: [{id: 'gemma', loaded: true}, {id: 'other', loaded: false}]}});
  assert.equal(running.state, 'connected'); assert.match(running.detail, /127\.0\.0\.1:8888 · gemma loaded/);
  assert.match(localService({c: c(), key, catalog: {ok: true, models: []}}).detail, /gemma loads when a task needs it/);
  assert.equal(localService({c: c(), key: {configured: true, valid: null}, catalog: {ok: false, code: 'local_auth', error: 'Unsloth: API key rejected'}}).label, 'Key rejected');
  const startable = localService({c: c(), key: {configured: true, valid: null}, catalog: {ok: false, error: 'fetch failed'}, availability: {available: true, startable: true}});
  assert.equal(startable.state, 'warning'); assert.equal(startable.label, 'Not running');
  const down = localService({c: c(), key: {configured: true, valid: null}, catalog: {ok: false, error: 'fetch failed'}, availability: {available: false, reason: 'Unsloth: not running at 127.0.0.1:8888 and cannot be started (managed start disabled)'}});
  assert.equal(down.state, 'error'); assert.match(down.detail, /cannot be started/);
});

test('OpenAI and Claude report subscription, limit and sign-in problems without inventing a connection', () => {
  assert.equal(openaiService({c: {cloud: {enabled: false}}}).state, 'off');
  assert.deepEqual(openaiService({c: c(), openai: {ok: true, subscription: true, plan: 'pro'}}), {id: 'openai', name: 'OpenAI', state: 'connected', label: 'Connected', detail: 'ChatGPT through Codex', plan: 'pro'});
  assert.equal(openaiService({c: c(), openai: {ok: true, subscription: false}}).label, 'Not a subscription');
  assert.equal(openaiService({c: c(), openai: {ok: false, error: 'Not logged in'}}).detail, 'Not logged in');
  assert.equal(claudeService({claude: {enabled: false}}).state, 'off');
  assert.equal(claudeService({claude: {enabled: true, ok: true, limited: true}}).state, 'warning');
  assert.equal(claudeService({claude: {enabled: true, ok: false, limited: true}}).label, 'Usage limit reached');
  assert.equal(claudeService({claude: {enabled: true, ok: true, mode: 'token', plan: 'max'}}).detail, 'Saved Claude token');
  assert.equal(claudeService({claude: {enabled: true, ok: false, error: 'claude: not signed in'}}).detail, 'claude: not signed in');
  assert.deepEqual(serviceStatuses({c: c({enabled: false}), openai: {ok: false}, claude: {enabled: false}}).map(s => s.id), ['local', 'openai', 'claude']);
});

test('models on another computer show where they run, both states, sleep and a failed start', () => {
  const far = c({external: true, serverName: 'Big-PC', serverIdleMinutes: 20, model: 'Main-35B-Q5-00001-of-00002', contextTokens: 65536, fast: {enabled: true, port: 1, model: 'Small-3B', contextTokens: 32768}});
  const up = {ok: true, models: [{id: 'Main-35B-Q5-00001-of-00002', loaded: true}]}, down = {ok: false, error: 'fetch failed'}, wakes = {available: true, startable: true};
  const ready = localService({c: far, key, catalog: up, fast: true});
  assert.deepEqual([ready.state, ready.label, ready.detail], ['connected', 'Ready', 'Running on Big-PC. The models sleep after 20 idle minutes and wake when Nimbus needs them.']);
  assert.deepEqual(ready.models, [{role: 'main', name: 'Main-35B-Q5', contextTokens: 65536, state: 'ready'}, {role: 'helper', name: 'Small-3B', contextTokens: 32768, state: 'ready'}]);
  const helper = localService({c: far, key, catalog: up, fast: false}); assert.equal(helper.label, 'Helper is off'); assert.deepEqual(helper.models.map(m => m.state), ['ready', 'off']);
  const asleep = localService({c: far, key, catalog: down, availability: wakes, fast: false}); assert.deepEqual([asleep.state, asleep.label], ['off', 'Asleep']); assert.match(asleep.detail, /wakes them on Big-PC/); assert.deepEqual(asleep.models.map(m => m.state), ['asleep', 'asleep']);
  assert.equal(localService({c: far, key, catalog: down, availability: wakes, pool: {waking: true}}).label, 'Waking up');
  assert.equal(localService({c: far, key, catalog: {ok: true, models: [], loadInFlight: true}}).label, 'Loading');
  const broken = localService({c: far, key, catalog: down, availability: wakes, pool: {failure: 'Server models could not wake.'}}); assert.deepEqual([broken.state, broken.detail], ['error', 'Server models could not wake.']);
  // Each request checks the servers first: models that answer stay Ready during that check.
  assert.equal(localService({c: far, key, catalog: up, fast: true, pool: {waking: true}}).label, 'Ready');
  const helperWakes = localService({c: far, key, catalog: up, fast: false, pool: {waking: true}}); assert.equal(helperWakes.label, 'Waking up'); assert.deepEqual(helperWakes.models.map(m => m.state), ['ready', 'waking']);
  assert.match(helper.detail, /tries to start it with the next local task/); assert.match(localService({c: far, key, catalog: up, fast: false, pool: {failure: 'could not wake'}}).detail, /could not wake/);
  const other = localService({c: far, key, catalog: {ok: true, models: [{id: 'Other-7B', loaded: true}]}}); assert.deepEqual([other.state, other.label], ['error', 'Different model']); assert.match(other.detail, /Big-PC runs Other-7B/);
  assert.match(localService({c: far, key, catalog: {ok: false, code: 'local_timeout'}, availability: wakes}).detail, /Big-PC did not answer in time/);
  assert.equal(localService({c: far, key, catalog: {ok: false, error: 'HTTP 500'}, availability: {available: true, reason: 'Unsloth is running'}}).detail, 'HTTP 500');
  assert.match(localService({c: far, key: {configured: false}}).detail, /under Connection/);
  assert.equal(localService({c: far, key, catalog: {ok: false, code: 'local_auth', error: 'no'}}).label, 'Key rejected');
  const one = localService({c: c({external: true, serverName: 'Big-PC', model: 'gemma'}), key, catalog: {ok: true, models: [{id: 'gemma', loaded: true}]}}); assert.equal(one.detail, 'Running on Big-PC.'); assert.equal(one.models.length, 1);
});
test('a model that is switched off stays in the list and says so; the others decide what is ready', () => {
  const local = {external: true, serverName: 'Big-PC', serverIdleMinutes: 20, model: 'Main-35B', contextTokens: 65536, fast: {enabled: false, port: 1, model: 'Small-3B', contextTokens: 32768}}, up = {ok: true, models: [{id: 'Main-35B', loaded: true}]};
  const helper = localService({c: c(local), key, catalog: up, fast: false}); assert.deepEqual([helper.label, helper.detail], ['Ready', 'Running on Big-PC. The model sleeps after 20 idle minutes and wakes when Nimbus needs it.']); assert.deepEqual(helper.models.map(m => [m.role, m.state, m.enabled]), [['main', 'ready', undefined], ['helper', 'off', false]]);
  const node = (state, x = {}) => ({id: 'pc', role: 'node', name: 'Q', place: 'My-PC', contextTokens: 65536, enabled: true, state, ...x}), without = nodes => localService({c: c({...local, mainEnabled: false}), key, catalog: up, fast: false, nodes});
  assert.deepEqual([without([node('ready')]).label, without([node('ready')]).detail], ['Ready', 'Running on My-PC.']); assert.equal(without([node('ready')]).models[0].enabled, false);
  assert.deepEqual([without([node('asleep')]).state, without([node('asleep')]).label], ['off', 'Asleep']); assert.equal(without([node('waking')]).label, 'Waking up'); assert.equal(without([node('off', {reason: 'Paused: rendering'})]).detail, 'Paused: rendering');
  for (const nodes of [[], [node('off', {enabled: false})]]) assert.deepEqual([without(nodes).label, without(nodes).detail], ['Off', 'Every model is switched off. Agents use ChatGPT and Claude.']);
});
test('the settings window lists the models on the server and escapes their names', async () => {
  const {serverModelRows} = await import('../public/runtime.js'), rows = serverModelRows([{role: 'main', name: '<b>', contextTokens: 65536, state: 'ready'}, {role: 'helper', name: 'Small', state: 'asleep'}], x => String(x).replaceAll('<', '&lt;'));
  assert.match(rows, /&lt;b>.*Main model.*64K context.*connected.*Ready.*Small.*Helper.*Asleep/s); assert.equal(serverModelRows(undefined), '');
});
