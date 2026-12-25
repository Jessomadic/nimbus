import test from 'node:test';
import assert from 'node:assert/strict';
import {startServer, openApp} from '../scripts/ui-harness.mjs';
test('an agent and its own conversation are one entry in the list; other group chats stay as they are', {timeout: 90000}, async t => {
  const server = await startServer();t.after(() => server.stop());
  const call = async (method, route, body) => (await fetch(server.base + route, {method, headers: {'content-type': 'application/json', 'x-nimbus-admin': server.adminToken}, body: body === undefined ? undefined : JSON.stringify(body)})).json();
  await call('POST', '/api/templates/orchestrator/add', {});
  const lumos = await call('POST', '/api/bots', {name: 'Lumos', role: 'Personal assistant'}), other = await call('POST', '/api/bots', {name: 'Alpha', role: 'Alpha role'});
  const own = await call('POST', '/api/rooms', {name: 'Lumos', members: [lumos.id], lead_bot_id: lumos.id});
  const app = await openApp(server, {width: 390, height: 844});t.after(() => app.browser.close());const page = app.page;
  await page.goto(server.base + '/');await page.locator('#side .side-item.fixed-root').waitFor({state: 'attached'});
  const rows = name => page.locator('#side .side-item').filter({has: page.locator('.name', {hasText: new RegExp('^' + name + '$')})});
  assert.equal(await rows('Lumos').count(), 1);assert.equal(await rows('Lumos').getAttribute('data-open'), 'room:' + own.id);assert.equal(await rows('Alpha').count(), 1);
  assert.equal(await page.locator('[data-display-section="rooms"]:not(.empty)').count(), 0, 'no group chat section for it');
  assert.match(await page.locator('[data-orchestrator-toggle]').getAttribute('aria-label'), /team, 2 agents/);
  // Opening it shows the conversation; its name leads to the agent's settings.
  await page.evaluate(key => document.querySelector(`#side [data-open="${key}"]`).click(), 'room:' + own.id);
  await page.waitForFunction(key => location.hash === '#' + key, 'room:' + own.id);
  await page.locator('header.head button.title[data-act="edit-bot"]').click();
  await page.waitForFunction(() => [...document.querySelectorAll('input,textarea')].some(e => e.value === 'Personal assistant'));
  await page.keyboard.press('Escape');
  // A real group chat keeps its own section, also when it is named after one of its agents.
  await call('POST', '/api/rooms', {name: 'Alpha', members: [lumos.id, other.id], lead_bot_id: other.id});
  await page.waitForFunction(() => document.querySelector('[data-display-section="rooms"]:not(.empty) .side-item'));
  assert.equal(await rows('Alpha').count(), 2);assert.equal(await rows('Lumos').count(), 1);
  assert.deepEqual(app.errors.filter(e => !/fonts\.(googleapis|gstatic)|favicon|Failed to load resource/i.test(e)), []);
});
