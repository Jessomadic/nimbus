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
