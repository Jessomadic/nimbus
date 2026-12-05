// Records whether each header action is visible and inside the viewport (or
// reachable through the opened "Conversation actions" menu) across widths and resizes.
import {execFileSync} from 'node:child_process';
import {startServer, openApp, seedBot} from './ui-harness.mjs';
// ORIGINAL=1 serves HEAD's mobile-shell.js and mobile.css to reproduce the defect.
const original = process.env.ORIGINAL === '1';
const acts = ['routines', 'plugins', 'memory', 'reset', 'panel', 'edit-bot'];
const server = await startServer();
try {
  const bot = await seedBot(server);
  const {browser, page, errors} = await openApp(server, {width: 1280, height: 837});
  if (original) for (const f of ['mobile-shell.js', 'mobile.css']) {
    const body = execFileSync('git', ['show', 'HEAD:public/' + f], {encoding: 'utf8', cwd: process.cwd()});
    await page.route('**/' + f, r => r.fulfill({contentType: f.endsWith('.js') ? 'text/javascript' : 'text/css', body}));
  }
  console.log(original ? 'MODE: ORIGINAL (HEAD) mobile-shell.js + mobile.css' : 'MODE: current working tree');
  await page.goto(server.base + '/');
  await page.waitForSelector('header.head', {timeout: 15000});
  await page.waitForTimeout(800);
  async function measure(label, w) {
    if (w) await page.setViewportSize({width: w, height: 837});
    await page.waitForTimeout(400);
    const row = {};
    const vp = page.viewportSize();
    const probe = () => page.evaluate(acts => acts.map(a => {
      const els = [...document.querySelectorAll(`.head [data-act="${a}"]`)];
      const el = els.find(e => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; });
      if (!el) return [a, els.length ? 'hidden' : 'absent', els.length];
      const r = el.getBoundingClientRect();
      const inside = r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      const top = document.elementFromPoint(cx, cy);
      return [a, inside && top && (top === el || el.contains(top)) ? 'REACHABLE' : 'clipped', els.length];
    }), acts);
    let res = await probe();
    const needMenu = res.some(([, s]) => s !== 'REACHABLE');
    let via = 'inline';
    if (needMenu) {
      const summary = page.locator('.head summary[aria-label="Conversation actions"]');
      if (await summary.count() && await summary.first().isVisible()) {
        await summary.first().click(); await page.waitForTimeout(250);
        res = await probe(); via = 'menu';
        await page.keyboard.press('Escape');
      } else via = 'no-menu-visible';
    }
    console.log(label.padEnd(18), String(vp.width).padStart(5), via.padEnd(15), res.map(([a, s, n]) => `${a}:${s}${n > 1 ? '(x' + n + ')' : ''}`).join(' '));
  }
  console.log('label              width via              acts');
  for (const w of [1280, 981, 900, 768, 390]) { await page.setViewportSize({width: 1280, height: 837}); await measure('fresh@' + w, w); }
  for (const w of [1280, 981, 1280, 390, 1280]) await measure('resize->' + w, w);
  // popover interaction then resize
  await page.setViewportSize({width: 1280, height: 837});
  await page.click('.head .effort, .head [data-act="effort"]').catch(() => {});
  await page.keyboard.press('Escape');
  await measure('after-popover', 981);
  // Real use: click an action on desktop (opens a modal), close it, then look again.
  await page.setViewportSize({width: 1280, height: 837});
  await page.click('.head [data-act="routines"]').catch(() => {}); await page.waitForTimeout(300); await page.keyboard.press('Escape'); await page.waitForTimeout(300);
  await measure('after-action-click', 1280);
  await measure('then-resize', 981);
  console.log('errors:', errors.length ? errors : 'none');
  await browser.close();
} finally { await server.stop(); }
