import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {localService} from '../runtime/service-status.js';

// Real server + Chromium, with a stand-in for the model server. No idle time is configured on the
// private Nimbus, so it never wakes or parks real models; the sleeping view uses stubbed answers.
const MAIN = 'Main-35B-Q5-00001-of-00002', HELPER = 'Small-3B';
const listen = server => new Promise(r => server.listen(0, '127.0.0.1', () => r(server.address().port)));
async function open(t) {
  let harness, app;
  try { harness = await import('../scripts/ui-harness.mjs'); } catch (error) { t.skip('Playwright unavailable: ' + error.message); return null; }
  const requests = [];
  const answer = (req, res) => {
    requests.push(req.method + ' ' + req.url); res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(req.url === '/v1/models' ? {data: [{id: MAIN, loaded: true}]} : req.url === '/v1/status' ? {active_model: MAIN, loaded: [MAIN]} : {ok: true}));
  };
  const studio = http.createServer(answer), helper = http.createServer(answer), port = await listen(studio), helperPort = await listen(helper);
  t.after(() => { for (const s of [studio, helper]) { s.closeAllConnections(); s.close(); } });
  const server = await harness.startServer(); t.after(() => server.stop());
  try { app = await harness.openApp(server); } catch (error) { t.skip('Chromium unavailable: ' + error.message); return null; }
  t.after(() => app.browser.close());
  const agent = await harness.seedBot(server);
  const call = async (path, method, body) => {
    const r = await fetch(server.base + path, {method, headers: {'content-type': 'application/json', 'x-nimbus-admin': server.adminToken}, body: JSON.stringify(body)});
    assert.equal(r.status, 200, path + ' ' + await r.clone().text()); return r.json();
  };
  const config = await call('/api/runtime/config', 'PUT', {local: {enabled: true, external: true, serverName: 'Big-PC', baseUrl: `http://127.0.0.1:${port}/v1`, healthUrl: `http://127.0.0.1:${port}/api/health`,
    model: MAIN, contextTokens: 65536, managed: {enabled: false, autoStart: false}, fast: {enabled: true, port: helperPort, model: HELPER, contextTokens: 32768}}});
  assert.equal(config.local.serverIdleMinutes, undefined, 'the private Nimbus must not manage real models');
  return {server, requests, agent, ...app};
}
const menuItem = async (page, label) => { await page.click('[data-act="user-menu"]'); await page.locator('.popover button, .popover [role="menuitem"]', {hasText: label}).last().click(); };
const openAgent = async page => { await page.locator('.side-list [data-key^="bot:"]').first().click(); await page.click('[data-act="edit-bot"]'); };
const pill = (page, text) => page.waitForFunction(text => document.querySelector('[data-svc="local"]')?.textContent === text, text);
const appErrors = errors => errors.filter(e => !/favicon|manifest|ERR_|Failed to load resource/.test(e));

test('settings, team overview and model order show the models on another computer, ready and asleep', async t => {
  const ctx = await open(t); if (!ctx) return;
  const {page, errors, server, requests, agent} = ctx;
  await page.goto(server.base + '/#bot:' + agent.id); await page.waitForSelector('header.head');

  await page.click('[data-act="settings"]'); await page.click('[data-set="local"]'); await pill(page, 'No API key');
  assert.match(await page.textContent('[data-svc-detail="local"]'), /under Connection/);
  await page.click('.server-connection summary'); await page.fill('#rt-local-key', 'sk-unsloth-TESTTESTTESTTESTTEST'); await page.click('[data-local-key-save]');
  await pill(page, 'Ready'); await page.click('.server-connection summary');
  assert.match(await page.textContent('h3:has([data-svc="local"])'), /^Local models \(Big-PC\)/);
  const rows = page.locator('[data-server-models] .server-model');
  assert.equal(await rows.count(), 2);
  assert.match(await rows.nth(0).textContent(), /Main-35B-Q5Main model for all agents · 64K contextReady/);
  assert.match(await rows.nth(1).textContent(), /Small-3BHelper that reviews files · 32K contextReady/);
  assert.equal(await page.locator('#rt-url').isVisible(), false, 'the address, model and key are folded');
  await page.click('.server-connection summary');
  assert.equal(await page.locator('#rt-url').isVisible(), true);
  assert.match(await page.textContent('.server-connection'), /Create a key in Unsloth Studio on Big-PC/);
  // Every model has a switch of its own; it stores at once, and the row stays when it is off.
  const use = name => page.getByRole('switch', {name: 'Use ' + name}), local = async () => (await (await fetch(server.base + '/api/runtime/config', {headers: {'x-nimbus-admin': server.adminToken}})).json()).local;
  assert.equal(await use('Small-3B').isChecked(), true); await use('Small-3B').click(); await page.getByText('Small-3B is not used any more.', {exact: false}).waitFor();
  assert.equal((await local()).fast.enabled, false); assert.equal((await local()).fast.model, HELPER, 'nothing else of it is lost'); assert.equal(await use('Small-3B').isChecked(), false); assert.match(await rows.nth(1).textContent(), /Off$/);
  await use('Main-35B-Q5').click(); await page.getByText('No large model is left on', {exact: false}).waitFor(); assert.equal((await local()).mainEnabled, false); await pill(page, 'Off');
  await use('Main-35B-Q5').click(); await page.getByText('Main-35B-Q5 is used from the next step on.').waitFor(); await use('Small-3B').click(); await page.getByText('Small-3B is used from the next step on.').waitFor();
  assert.deepEqual([(await local()).mainEnabled, (await local()).fast.enabled], [true, true]); await pill(page, 'Ready');
  await page.click('#rt-local-enabled'); await page.getByText('Local models off.').waitFor(); assert.equal(await use('Main-35B-Q5').isDisabled(), true, 'all of them are off'); await page.click('#rt-local-enabled'); await page.getByText('Local models on.').waitFor(); assert.equal(await use('Main-35B-Q5').isDisabled(), false);
  await page.click('.set-close');

  // The overview names the server and does not pass this PC's memory off as the server's.
  await page.click('[data-act="team"]');
  const card = page.locator('.runtime-resources section').first(); await card.locator('.server-model').first().waitFor();
  assert.match(await card.textContent(), /Local models on Big-PC\s*Ready.*Main-35B-Q5.*Small-3B.*GPU memory on this PC.*System memory on this PC/s);
  assert.doesNotMatch(await card.textContent(), /resource ceiling|Loads on demand/);
  await page.click('.modal-head [data-close]');
  const readOnly = /^GET \/(v1\/(models|status)|api\/health|health)$/;
  assert.ok(requests.length && requests.every(r => readOnly.test(r)), 'the windows only read: ' + [...new Set(requests)]);

  await openAgent(page); await page.waitForSelector('.mo-row[data-tier="local"]');
  assert.match(await page.textContent('.mo-row[data-tier="local"] .mo-name'), /^UnslothRuns on Big-PC$/);

  // Asleep, on a narrow phone.
  const [config, runtime] = await page.evaluate(() => Promise.all(['/api/runtime/config', '/api/runtime'].map(u => fetch(u).then(r => r.json()))));
  config.local.serverIdleMinutes = 20;
  const down = {ok: false, models: [], error: 'Unsloth: not reachable', code: 'local_unreachable'};
  const asleep = localService({c: config, catalog: down, availability: {available: true, startable: true}, fast: false});
  const puts = [];
  await page.route('**/api/runtime/config', route => { if (route.request().method() === 'PUT') puts.push(route.request().postDataJSON()); return route.fulfill({json: config}); });
  await page.route('**/api/services/status', route => route.fulfill({json: {services: [asleep]}}));
  await page.route('**/api/runtime', route => route.fulfill({json: {...runtime, local: down, server: {...asleep, name: 'Big-PC'}}}));
  await page.setViewportSize({width: 360, height: 740}); await page.reload();
  await page.click('[data-phone="settings"]'); await page.click('[data-set="local"]'); await pill(page, 'Asleep');
  assert.match(await page.textContent('[data-svc-detail="local"]'), /Nimbus wakes them on Big-PC when a task needs them\./);
  assert.deepEqual(await page.locator('[data-server-models] .svc-status').allTextContents(), ['Asleep', 'Asleep']);
  await page.waitForFunction(() => /appears when the main model is awake/.test(document.querySelector('[data-local-models]').textContent));
  assert.equal(await page.textContent('#rt-model option:checked'), MAIN, 'a sleeping model is not called missing');
  const fits = () => page.evaluate(() => { const m = document.querySelector('.modal'); return m.scrollWidth <= m.clientWidth && document.documentElement.scrollWidth <= innerWidth; });
  assert.equal(await fits(), true, 'settings fit a 360 px phone');
  await page.fill('#rt-server-idle', '30'); await page.click('[data-save]');
  await page.getByText('Nimbus settings saved', {exact: true}).waitFor(); await page.click('.set-phone-head [data-set-close]'); await page.waitForFunction(() => !document.querySelector('.set-modal'));
  assert.deepEqual(puts[0].local, {baseUrl: config.local.baseUrl, model: MAIN, serverIdleMinutes: 30});
  await page.click('[data-phone="team"]'); await page.locator('.runtime-resources .server-model').first().waitFor();
  assert.match(await page.locator('.runtime-resources section').first().textContent(), /Local models on Big-PC\s*Asleep/);
  assert.equal(await page.locator('.runtime-resources section').first().locator('.runtime-warning').count(), 0, 'sleeping is not an error');
  assert.equal(await fits(), true, 'the overview fits a 360 px phone');
  assert.deepEqual(appErrors(errors), []);
});
