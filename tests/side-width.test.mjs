// The width of the sidebar (public/side-width.js).
import {artifactDirectory} from './helpers/artifact-directory.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {chromium} from 'playwright';
import {sidebarFixture} from './helpers/sidebar-fixture.mjs';
import {sideWidth} from '../public/side-width.js';
test('the width stays usable: never tiny, never more than half of the window', () => { assert.deepEqual([sideWidth(100, 1600), sideWidth(400.4, 1600), sideWidth(900, 1600), sideWidth(900, 1000), sideWidth(300, 400)], [230, 400, 620, 500, 230]); });
test('the sidebar grows with the window, its edge can be dragged, and the width stays', {timeout: 60000}, async t => {
  const {api} = await sidebarFixture(t), browser = await chromium.launch({headless: true}); t.after(() => browser.close()); await api('/api/projects', 'POST', {name: 'Garden planner'}); const page = await browser.newPage({viewport: {width: 1200, height: 860}}), errors = []; page.setDefaultTimeout(6000); page.on('pageerror', e => errors.push(e.message));
  await page.goto((await api('/api/admin/login-ticket', 'POST', {})).value.url); await page.locator('.side-list').waitFor(); const width = () => page.evaluate(() => Math.round(document.getElementById('side').getBoundingClientRect().width)), edge = page.locator('#side-edge'), at = async () => { const b = await page.locator('#side').boundingBox(); return [b.x + b.width, b.y + 400]; };
  assert.equal(await width(), 280); await page.setViewportSize({width: 1900, height: 860}); assert.equal(await width(), 361); await page.setViewportSize({width: 3400, height: 860}); assert.equal(await width(), 400); await page.setViewportSize({width: 1500, height: 860}); assert.equal(await width(), 285);
  const drag = async by => { const [x, y] = await at(); await page.mouse.move(x + 1, y); await page.mouse.down(); await page.mouse.move(x + by / 2, y, {steps: 3}); await page.mouse.move(x + 1 + by, y, {steps: 3}); await page.mouse.up(); };
  await drag(120); assert.equal(await width(), 405); assert.equal(await page.locator('body.side-sizing').count(), 0); await page.locator('[data-project-team]').click(); const names = page.locator('[data-project-team-body] .name'); assert.deepEqual((await names.allTextContents()).sort(), ['Automation Engineer', 'Builder', 'Orchestrator', 'QA Engineer']); assert.ok(await names.evaluateAll(list => list.every(e => e.scrollWidth <= e.clientWidth)), 'every name is whole'); await page.screenshot({path: path.join(artifactDirectory('side-width'), 'wide.png')});
  await page.reload(); await page.locator('.side-list').waitFor(); assert.equal(await width(), 405, 'kept'); await drag(-400); assert.equal(await width(), 230); await page.setViewportSize({width: 900, height: 860}); await drag(600); assert.equal(await width(), 450, 'half of the window'); await page.setViewportSize({width: 1500, height: 860});
  await edge.focus(); await page.keyboard.press('ArrowLeft'); assert.equal(await width(), 434); assert.equal(await edge.getAttribute('aria-valuenow'), '434'); const [x, y] = await at(); await page.mouse.dblclick(x + 1, y); assert.equal(await width(), 285, 'a double click brings the automatic width back'); await page.reload(); await page.locator('.side-list').waitFor(); assert.equal(await width(), 285);
  await page.setViewportSize({width: 390, height: 844}); assert.equal(await edge.isVisible(), false); await page.locator('[data-act="menu"]').click(); await page.waitForTimeout(400); assert.equal(await width(), 390, 'the whole phone, as before'); assert.deepEqual(errors, []);
});
