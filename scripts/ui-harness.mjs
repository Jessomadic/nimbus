// Starts an isolated Nimbus server (temp data dir, ephemeral port, random shared
// password, providers disabled) and returns a signed-in Playwright page factory.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';

const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = ms => new Promise(r => setTimeout(r, ms));

export async function startServer() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nimbus-ui-audit-'));
  const data = path.join(directory, 'data'), config = path.join(directory, 'config.json');
  fs.writeFileSync(config, JSON.stringify({cloud: {enabled: false}, local: {enabled: false, managed: {enabled: false}}, browser: {enabled: false}, mcpServers: {}}));
  const reserve = http.createServer();
  await new Promise(r => reserve.listen(0, '127.0.0.1', r));
  const port = reserve.address().port;
  await new Promise(r => reserve.close(r));
  const env = {};
  for (const key of ['PATH', 'Path', 'SYSTEMROOT', 'SystemRoot', 'SystemDrive', 'TEMP', 'TMP', 'COMSPEC', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMFILES', 'USERPROFILE', 'HOME']) if (process.env[key]) env[key] = process.env[key];
  const password = randomBytes(24).toString('hex');
  Object.assign(env, {HOST: '127.0.0.1', PORT: String(port), NIMBUS_HTTPS_PORT: '0', NIMBUS_DATA: data, NIMBUS_CONFIG: config, NIMBUS_PASSWORD: password, NIMBUS_ALLOWED_EMAILS: '', NIMBUS_USERNAME: ''});
  const child = spawn(process.execPath, ['--no-warnings', 'server.js'], {cwd: repository, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']});
  let output = '';
  const retain = v => { output = (output + v).slice(-8000); };
  child.stdout.on('data', retain); child.stderr.on('data', retain);
  const base = 'http://127.0.0.1:' + port;
  let ready = false;
  for (let i = 0; i < 300 && !ready; i++) { try { ready = (await fetch(base + '/health', {signal: AbortSignal.timeout(1000)})).ok; } catch {} if (!ready) await sleep(100); }
  if (!ready) { child.kill(); throw new Error('server did not start: ' + output); }
  const adminToken = fs.readFileSync(path.join(data, 'admin.token'), 'utf8').trim();
  const stop = async () => {
    child.kill('SIGTERM'); await sleep(500); child.kill('SIGKILL');
    const abs = path.resolve(directory);
    if (path.dirname(abs) === path.resolve(os.tmpdir()) && path.basename(abs).startsWith('nimbus-ui-audit-')) fs.rmSync(abs, {recursive: true, force: true});
  };
  return {base, password, adminToken, stop, getOutput: () => output};
}

export async function openApp(server, {width = 1280, height = 837} = {}) {
  const browser = await chromium.launch();
  const context = await browser.newContext({viewport: {width, height}});
  const login = await context.request.post(server.base + '/api/login', {data: {password: server.password}});
  if (!login.ok()) throw new Error('login failed ' + login.status());
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text() + ' [' + (m.location().url || '').replace(/^https?:\/\/[^/]+/, '') + ']'); });
  return {browser, context, page, errors};
}

export async function seedBot(server, name = 'Audit Bot') {
  const r = await fetch(server.base + '/api/bots', {method: 'POST', headers: {'content-type': 'application/json', 'x-nimbus-admin': server.adminToken}, body: JSON.stringify({name, role: 'General assistant'})});
  return r.json();
}
