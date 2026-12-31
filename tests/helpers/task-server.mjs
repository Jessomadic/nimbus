// The real server with a stand-in for the model, for tests that need whole tasks. No other model can be reached.
// answer(messages, body) returns {content} or call(name, args), or a list of calls.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';

const sleep = ms => new Promise(r => setTimeout(r, ms)), listen = s => new Promise(r => s.listen(0, '127.0.0.1', () => r(s.address().port)));
let calls = 0;
export const call = (name, args) => ({tool_calls: [{index: 0, id: 'c' + ++calls, type: 'function', function: {name, arguments: JSON.stringify(args)}}]});
// codex: {picture, log} lets agents make pictures with a stand-in for the ChatGPT program (fake-codex.mjs).
export async function taskServer(t, answer, {codex = null} = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nimbus-tasks-')), data = path.join(dir, 'data'), seen = []; fs.mkdirSync(data); let app, out = '';
  const model = http.createServer(async (req, res) => {
    let raw = ''; for await (const c of req) raw += c; const json = v => { res.writeHead(200, {'content-type': 'application/json'}); res.end(JSON.stringify(v)); };
    if (req.url === '/v1/models') return json({data: [{id: 'm', loaded: true, context_length: 131072}]}); if (req.url === '/v1/status') return json({active_model: 'm', loaded: ['m'], context_length: 131072}); if (req.url === '/api/health') return json({status: 'ok'}); if (req.url !== '/v1/chat/completions') { res.writeHead(404); return res.end('{}'); }
    const body = JSON.parse(raw); seen.push(body.messages); let delta; try { delta = await answer(body.messages, body); } catch (error) { delta = {content: 'STAND-IN FAILED: ' + error.message}; }
    res.writeHead(200, {'content-type': 'text/event-stream'}); res.write('data: ' + JSON.stringify({model: 'm', choices: [{index: 0, delta}]}) + '\n\n'); res.write('data: ' + JSON.stringify({choices: [{index: 0, delta: {}, finish_reason: delta.tool_calls ? 'tool_calls' : 'stop'}], usage: {prompt_tokens: 10, completion_tokens: 5}}) + '\n\n'); res.end('data: [DONE]\n\n');
  });
  const m = 'http://127.0.0.1:' + await listen(model), reserve = http.createServer(), port = await listen(reserve); await new Promise(r => reserve.close(r));
  t.after(async () => { if (app && app.exitCode === null) { app.kill(); await new Promise(r => app.once('exit', r)); } model.closeAllConnections(); model.close(); fs.rmSync(dir, {recursive: true, force: true}); });
  const config = path.join(dir, 'config.json'); fs.writeFileSync(config, JSON.stringify({cloud: codex ? {enabled: true, codexBin: process.execPath} : {enabled: false}, routing: {cloudBotIds: []}, claude: {enabled: false}, browser: {enabled: false}, mcpServers: {}, workers: {permissionMode: 'all'}, local: {enabled: true, external: true, baseUrl: m + '/v1', healthUrl: m + '/api/health', model: 'm', approvedModels: ['m'], contextTokens: 131072, managed: {enabled: false, autoStart: false}}}));
  const env = {}; for (const [k, v] of Object.entries(process.env)) if (!/^(NIMBUS_|HOST$|PORT$|NODE_TEST_CONTEXT$)/i.test(k)) env[k] = v;
  if (codex) Object.assign(env, {NODE_OPTIONS: '--import ' + new URL('./fake-codex.mjs', import.meta.url).href, FAKE_CODEX_PICTURE: codex.picture, FAKE_CODEX_LOG: codex.log});
  app = spawn(process.execPath, ['--no-warnings', 'server.js'], {cwd: fileURLToPath(new URL('../../', import.meta.url)), env: {...env, HOST: '127.0.0.1', PORT: String(port), NIMBUS_HTTPS_PORT: '0', NIMBUS_DATA: data, NIMBUS_CONFIG: config, NIMBUS_PASSWORD: 'x'.repeat(40)}, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']}); app.stdout.on('data', d => out += d); app.stderr.on('data', d => out += d);
  for (let i = 0; ; i++) { try { if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) break; } catch {} if (i > 200 || app.exitCode !== null) throw new Error(out.slice(-900)); await sleep(100); }
  const api = async (method, route, body) => { const r = await fetch(`http://127.0.0.1:${port}${route}`, {method, headers: {'content-type': 'application/json', 'x-nimbus-admin': fs.readFileSync(path.join(data, 'admin.token'), 'utf8').trim()}, body: body && JSON.stringify(body)}), v = await r.json().catch(() => null); if (!r.ok) throw Object.assign(new Error(route + ' ' + r.status + ' ' + JSON.stringify(v)), {status: r.status, value: v}); return v; };
  const database = fn => { const db = new DatabaseSync(path.join(data, 'nimbus.db')); try { db.exec('PRAGMA busy_timeout=5000'); return fn(db); } finally { db.close(); } };
  // Sends a message and waits for the answer of the agent in this chat.
  const say = async (key, text, body = {}) => {
    const route = '/api/threads/' + encodeURIComponent(key) + '/messages', sent = await api('POST', route, {text, ...body});
    for (let i = 0; i < 350; i++) { const found = (await api('GET', route)).find(x => x.id > sent.id && x.author !== 'user' && ['text', 'error'].includes(x.kind)); if (found) return found.body; await sleep(80); }
    throw new Error('no answer in ' + key + ' ' + JSON.stringify(database(db => db.prepare('SELECT id,bot_id,status,last_error FROM runs').all())) + out.slice(-400));
  };
  return {base: `http://127.0.0.1:${port}`, dir, data, seen, api, database, say, log: () => out};
}
