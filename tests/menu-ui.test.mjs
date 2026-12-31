import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {SLASH_COMMANDS} from '../runtime/slash.js';

const read = file => fs.readFileSync(new URL('../public/' + file, import.meta.url), 'utf8');

test('the composer slash hint lists every server command plus the client-side /new and /compact', () => {
  const app = read('app.js');
  const block = app.slice(app.indexOf('const SLASH = ['), app.indexOf('function slashHint'));
  const listed = [...block.matchAll(/\['(\/[a-z]+)'/g)].map(m => m[1]);
  for (const [command] of SLASH_COMMANDS) assert.ok(listed.includes(command), command + ' is missing from the hint list');
  assert.ok(listed.includes('/new') && listed.includes('/compact') && listed.includes('/waterfall'));
});

test('/new is handled in the page and never posted as a message', () => {
  const app = read('app.js');
  const handler = app.slice(app.indexOf("document.addEventListener('submit'"));
  assert.ok(handler.indexOf('newChat(bot(S.current.id))') > 0 && handler.indexOf('newChat(bot(S.current.id))') < handler.indexOf('/messages'));
  assert.match(app, /case 'reset': return newChat\(cur\)/);
});

test('removed no-op and duplicate entry points stay removed', () => {
  const app = read('app.js');
  assert.ok(!app.includes('data-effort-select'));
  assert.ok(!app.includes('data-connect'));
  assert.ok(!app.includes('connectModal'));
  assert.ok(!app.includes('id="f-default-model"') && !app.includes('id="f-model"'));
  assert.ok(!/class="plus" data-act="\$\{isBot \? 'plugins'/.test(app));
  assert.ok(!/data-act="edit-bot" title="Settings"/.test(app));
});

test('global keydown handlers tolerate a non-Element target', () => {
  assert.match(fs.readFileSync(new URL('../public/sidebar-drag.js', import.meta.url), 'utf8'), /event\.target instanceof Element\?event\.target\.closest/);
});

test('header actions are placed by the shared phone query on every mount and breakpoint change', () => {
  const shell = read('mobile-shell.js');
  assert.match(shell, /const placeActions = \(\) =>/);
  assert.match(shell, /narrow\.addEventListener\('change', \(\) => \{ const details[^}]*mount\(\); \}\);/);
  assert.match(read('mobile.css'), /\.phone-context\[hidden\] \{ display: none !important; \}/);
});

test('header actions stay reachable at every width and after resizes', async t => {
  let harness, app;
  try { harness = await import('../scripts/ui-harness.mjs'); } catch (error) { return t.skip('Playwright unavailable: ' + error.message); }
  const server = await harness.startServer();
  t.after(() => server.stop());
  try { app = await harness.openApp(server); } catch (error) { return t.skip('Chromium unavailable: ' + error.message); }
  t.after(() => app.browser.close());
  const agent = await harness.seedBot(server);
  const {page} = app;
  await page.goto(server.base + '/#bot:' + agent.id);
  await page.waitForSelector('header.head');
  const acts = ['routines', 'plugins', 'memory', 'thread-new', 'panel', 'edit-bot', 'threads-menu'];
  const reachable = async () => {
    const probe = () => page.evaluate(list => list.map(a => {
      const el = [...document.querySelectorAll(`.head [data-act="${a}"]`)].find(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
      if (!el) return false;
      const r = el.getBoundingClientRect(), top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight && !!top && el.contains(top);
    }), acts);
    let state = await probe();
    if (state.every(Boolean)) return state;
    const summary = page.locator('.head summary[aria-label="Conversation actions"]');
    if (await summary.first().isVisible().catch(() => false)) { await summary.first().click(); state = await probe(); await page.keyboard.press('Escape'); }
    return state;
  };
  for (const width of [1280, 981, 900, 768, 390, 1280, 981, 1280]) {
    await page.setViewportSize({width, height: 837});
    await page.waitForTimeout(300);
    assert.deepEqual(await reachable(), acts.map(() => true), 'unreachable actions at width ' + width);
    // Desktop: use an action, close its modal, and confirm the header survived.
    if (width >= 900) { await page.click('.head [data-act="routines"]'); await page.waitForSelector('.modal'); await page.keyboard.press('Escape'); await page.waitForTimeout(300); assert.deepEqual(await reachable(), acts.map(() => true), 'unreachable after using an action at width ' + width); }
  }
});
test('a window does not take the cursor away from somebody who already types in it', async t => {
  let harness, app; try { harness = await import('../scripts/ui-harness.mjs'); } catch (error) { return t.skip('Playwright unavailable: ' + error.message); }
  const server = await harness.startServer(); t.after(() => server.stop()); try { app = await harness.openApp(server); } catch (error) { return t.skip('Chromium unavailable: ' + error.message); } t.after(() => app.browser.close());
  const {page} = app; await page.goto(server.base + '/'); await page.waitForSelector('.side-list');
  const at = quick => page.evaluate(async quick => { document.querySelector('[data-act="new-menu"]').click(); document.querySelector('.popover [data-act="new-project"]').click(); if (quick) document.querySelector('#pf-brief').focus(); await new Promise(r => setTimeout(r, 120)); const id = document.activeElement.id; document.querySelector('#modal-root [data-close]').click(); await new Promise(r => setTimeout(r, 400)); return id; }, quick);
  assert.equal(await at(false), 'pf-name', 'otherwise the first field has it'); assert.equal(await at(true), 'pf-brief');
});
