// Click-through of the menus changed by the menu-consolidation work, against an
// isolated server. Providers are disabled in the test instance, so /api/runtime and
// the not-yet-merged waterfall endpoints are stubbed at the network layer where noted.
import {execFileSync} from 'node:child_process';
import {startServer, openApp, seedBot} from './ui-harness.mjs';

const results = [];
const note = (item, observed) => { results.push([item, observed]); console.log(item.padEnd(44), '|', observed); };
const server = await startServer();
let browser;
try {
  const bot = await seedBot(server);
  const app = await openApp(server, {width: 1280, height: 837});
  browser = app.browser;
  const {page, errors, context} = app;
  const requests = [];
  page.on('request', r => { if (r.method() !== 'GET' && r.url().includes('/api/')) requests.push(r.method() + ' ' + new URL(r.url()).pathname + (r.postData() ? ' ' + r.postData() : '')); });

  // Stubbed runtime status (the test instance has no providers).
  await page.route('**/api/runtime', async route => {
    const real = await (await route.fetch()).json();
    real.cloud = {ok: true, subscription: true, plan: 'plus', tiers: ['luna', 'terra', 'sol'], models: [], error: null};
    real.claude = {ok: true, enabled: true, plan: 'pro', allowedTiers: ['claude-haiku', 'claude-sonnet'], excludedTiers: ['claude-opus', 'claude-fable'], models: [], mode: 'login'};
    real.local = {...(real.local || {}), models: real.local?.models || [], error: 'Unsloth: not running at 127.0.0.1:8888'};
    await route.fulfill({json: real});
  });
  // Notification state is controlled per step.
  await page.addInitScript(() => {
    window.__np = 'default';
    Object.defineProperty(Notification, 'permission', {get: () => window.__np});
    Notification.requestPermission = async () => { window.__np = window.__npNext || 'granted'; return window.__np; };
  });
  // Waterfall backend is not merged yet; serve a stub only when asked.
  let waterfallMode = '404';
  let patchBody = null, savedCustom = null;
  await page.route(/\/api\/bots\/\d+\/waterfall$/, async route => {
    if (waterfallMode === '404') return route.fulfill({status: 404, json: {error: 'Not found'}});
    return route.fulfill({json: {custom: savedCustom, effective: savedCustom || ['claude-sonnet', 'luna', 'local'], status: [
      {tier: 'claude-sonnet', available: true, reason: ''}, {tier: 'luna', available: false, reason: 'Usage limit reached until 14:00'},
      {tier: 'local', available: false, reason: 'Unsloth: not running at 127.0.0.1:8888'}, {tier: 'claude-opus', available: false, reason: 'Not in your Claude plan'}]}});
  });
  await page.route(new RegExp('/api/bots/' + bot.id + '$'), async route => {
    if (route.request().method() === 'PATCH') { patchBody = route.request().postDataJSON(); if ('model_waterfall' in patchBody) savedCustom = patchBody.model_waterfall; return route.fulfill({json: {...bot, ...patchBody}}); }
    return route.continue();
  });

  await page.goto(server.base + '/');
  await page.waitForSelector('header.head', {timeout: 15000});
  await page.waitForTimeout(600);
  const text = async sel => (await page.locator(sel).first().innerText()).replace(/\s+/g, ' ').trim();
  const popoverItems = async () => (await page.locator('.popover button').allInnerTexts()).map(t => t.replace(/\s+/g, ' ').trim());

  // 2. keydown with a non-Element target: reproduce on the original file, then on the fixed one.
  const original = execFileSync('git', ['show', 'HEAD:public/sidebar-drag.js'], {cwd: new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'), encoding: 'utf8'});
  const probe = async () => { const before = errors.length; await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', {key: 'a'}))); await page.waitForTimeout(100); return errors.slice(before); };
  const fixedProbe = await probe();
  note('2 keydown on document (fixed file)', fixedProbe.length ? 'ERRORS ' + JSON.stringify(fixedProbe) : 'no error');
  {
    const p2 = await context.newPage(); const e2 = [];
    p2.on('pageerror', e => e2.push(e.message));
    await p2.route('**/sidebar-drag.js', r => r.fulfill({contentType: 'text/javascript', body: original}));
    await p2.goto(server.base + '/'); await p2.waitForSelector('header.head'); await p2.waitForTimeout(500);
    await p2.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', {key: 'a'}))); await p2.waitForTimeout(100);
    note('2 keydown on document (ORIGINAL file)', e2.length ? 'pageerror: ' + e2[0] : 'no error (could not reproduce)');
    await p2.close();
  }

  // 12. header gear / composer plus removed, title is the settings entry
  note('12 header actions', JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('.head .actions [data-act]')].map(b => b.dataset.act))));
  note('12 composer buttons', JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('#composer button')].map(b => b.getAttribute('aria-label')))));
  note('12 title button', await page.evaluate(() => { const t = document.querySelector('.head .title'); return `title="${t.title}" chevron=${!!t.querySelector('.title-chevron svg')}`; }));
  await page.click('.head .title'); await page.waitForSelector('.modal');
  note('12 title click opens', await text('.modal .modal-head h2'));
  note('11 bot modal has old model fields', String(await page.locator('#f-model, #f-default-model').count()) + ' (expect 0)');
  await page.waitForSelector('#f-model-order .mo-note');
  note('11 bot modal Model order (404)', await text('#f-model-order'));
  await page.click('.modal [data-close]'); await page.waitForTimeout(300);

  // 11. waterfall editor with stub backend
  waterfallMode = 'ok';
  await page.click('.head .title'); await page.waitForSelector('#f-model-order .mo-row');
  const rows = async () => page.locator('.mo-row').evaluateAll(r => r.map(x => x.dataset.tier + (x.querySelector('.mo-state').classList.contains('warn') ? '(!)' : '')));
  note('11 editor initial rows', JSON.stringify(await rows()));
  note('11 row status text', (await page.locator('.mo-state').allInnerTexts()).join(' / '));
  await page.click('.mo-row[data-i="2"] [data-mo="up"]');
  note('11 move local up (button)', JSON.stringify(await rows()) + ' focus=' + await page.evaluate(() => document.activeElement.getAttribute('aria-label')));
  // drag handle: move row 0 below row 2 through real mouse DnD
  await page.locator('.mo-row[data-i="0"] .mo-handle').dragTo(page.locator('.mo-row[data-i="2"]'));
  note('11 drag row 0 onto row 2', JSON.stringify(await rows()));
  await page.click('.mo-row[data-i="1"] [data-mo="remove"]');
  note('11 remove row 1', JSON.stringify(await rows()));
  const options = await page.locator('#f-mo-add option').evaluateAll(o => o.map(x => x.textContent + (x.disabled ? ' [disabled]' : '')));
  note('11 add-model options', options.join(' | '));
  await page.selectOption('#f-mo-add', 'claude-haiku');
  note('11 after add Claude Haiku', JSON.stringify(await rows()));
  await page.check('#f-allow-paid');
  await page.click('#f-save'); await page.waitForTimeout(600);
  note('11 PATCH body on save', JSON.stringify(patchBody));
  patchBody = null;
  await page.click('.head .title'); await page.waitForSelector('#f-model-order .mo-row');
  await page.click('[data-mo="reset"]');
  note('11 reset button', await text('#f-model-order .mo-note'));
  await page.click('#f-save'); await page.waitForTimeout(600);
  note('11 PATCH after reset', JSON.stringify(patchBody));
  await page.waitForTimeout(300);

  // 3/13. slash hint
  await page.fill('#msg', '/');
  const hints = (await page.locator('#slash-hint button').allInnerTexts()).map(t => t.replace(/\s+/g, ' '));
  note('3/13 slash hint', hints.join(' || '));
  // /new: confirm cancel then accept
  requests.length = 0;
  await page.fill('#msg', '/new');
  page.once('dialog', d => { note('3 /new confirm text', d.message()); d.dismiss(); });
  await page.press('#msg', 'Enter'); await page.waitForTimeout(400);
  note('3 /new dismissed -> requests', JSON.stringify(requests));
  await page.fill('#msg', '/new');
  page.once('dialog', d => d.accept());
  await page.press('#msg', 'Enter'); await page.waitForTimeout(600);
  note('3 /new accepted -> requests', JSON.stringify(requests));
  requests.length = 0;
  page.once('dialog', d => d.accept());
  await page.click('.head [data-act="reset"]'); await page.waitForTimeout(600);
  note('3 header New chat -> requests', JSON.stringify(requests));

  // 13 effort popover vs slash
  await page.click('.head [data-act="effort-menu"]');
  note('effort popover', JSON.stringify(await popoverItems()));
  await page.keyboard.press('Escape');

  // user menu: shared password session
  for (const [np, label] of [['default', 'default'], ['denied', 'denied'], ['granted', 'granted']]) {
    await page.evaluate(v => { window.__np = v; }, np);
    await page.click('.foot-item.user');
    await page.waitForSelector('.popover');
    note(`6/7/13 user menu (permission ${label})`, (await popoverItems()).join(' | '));
    await page.click('.popover [data-act="notify"]'); await page.waitForSelector('.modal');
    note(`7 notifications dialog (${label})`, (await text('.modal')).slice(0, 230));
    if (np === 'default') { await page.click('#nt-allow'); await page.waitForTimeout(400); note('7 after allow', 'permission now ' + await page.evaluate(() => window.__np)); }
    else if (np === 'granted') {
      await page.click('#nt-toggle'); await page.waitForTimeout(400);
      note('7 turned off -> localStorage', await page.evaluate(() => localStorage.getItem('nimbus.notifications')));
      await page.click('.foot-item.user'); await page.waitForSelector('.popover');
      note('7 user menu after off', (await popoverItems()).filter(t => /Notif/.test(t)).join(''));
      await page.click('.popover [data-act="notify"]'); await page.waitForSelector('.modal');
      note('7 dialog after off', (await text('.modal')).slice(0, 120));
      await page.click('#nt-toggle'); await page.waitForTimeout(300);
      note('7 turned on -> localStorage', String(await page.evaluate(() => localStorage.getItem('nimbus.notifications'))));
    } else { await page.click('.modal [data-close]'); }
    await page.waitForTimeout(300);
    if (await page.locator('.modal').count()) { await page.keyboard.press('Escape'); await page.waitForTimeout(300); }
  }
  // Shared-password session: neither passkeys nor 2FA apply, so the item is hidden.
  await page.click('.foot-item.user'); await page.waitForSelector('.popover');
  note('6 menu items (shared password)', (await popoverItems()).join(' | '));
  await page.keyboard.press('Escape');
  // Owner/account sessions: stub the two status endpoints to see the merged item.
  await page.route('**/api/passkeys', r => r.fulfill({json: {available: true, required: true, passkeys: [{id: 'a', name: 'Laptop'}, {id: 'b', name: 'Phone'}]}}));
  await page.route('**/api/mfa', r => r.fulfill({json: {available: true, enabled: false, recoveryLeft: 0}}));
  await page.click('.foot-item.user'); await page.waitForSelector('.popover');
  note('6 menu items (stubbed 2 passkeys, 2FA off)', (await popoverItems()).filter(x => /Sign-in/.test(x)).join(''));
  await page.click('.popover [data-act="signin"]'); await page.waitForSelector('.modal');
  note('6 Sign-in & security dialog', (await text('.modal')).slice(0, 200));
  await page.keyboard.press('Escape'); await page.waitForTimeout(300);
  await page.unroute('**/api/passkeys'); await page.unroute('**/api/mfa');
  // appearance
  await page.click('.foot-item.user'); await page.click('.popover [data-act="appearance"]'); await page.waitForSelector('.modal');
  note('13 Appearance opens', await text('.modal .modal-head h2'));
  await page.keyboard.press('Escape'); await page.waitForTimeout(300);

  // 8. server settings
  await page.click('.foot-item.user'); await page.click('.popover [data-act="server"]'); await page.waitForSelector('.modal');
  await page.waitForTimeout(500);
  const settingsText = await text('.modal');
  const section = (a, b) => settingsText.slice(settingsText.indexOf(a), b ? settingsText.indexOf(b) : undefined);
  note('8 OpenAI section', section('OpenAI subscription', 'Claude subscription'));
  note('8 Claude section', section('Claude subscription', 'Paid usage'));
  note('8 Paid usage section', section('Paid usage', 'Context and memory'));
  note('8 Shared local inference has OpenAI task input', String(await page.locator('#rt-cloud').evaluate(e => !!e.closest('label').previousElementSibling && true)) + ' / max tasks under: ' + await page.locator('#rt-cloud').evaluate(e => { let n = e.closest('label'); while (n && n.tagName !== 'H3') n = n.previousElementSibling; return n?.textContent; }));
  note('8 stale copy gone', JSON.stringify(['local router uses this starting point', 'local model selects the task route', 'No automatic paid API billing'].map(x => settingsText.includes(x))));
  requests.length = 0;
  await page.check('#rt-paid');
  await page.click('[data-save]'); await page.waitForTimeout(800);
  note('8 save PUT config', (requests.find(r => r.includes('/api/runtime/config')) || 'none').replace(/\{"context.*?"billing"/, '{...,"billing"').slice(0, 300));
  const cfg = await (await context.request.get(server.base + '/api/runtime/config')).json();
  note('8 persisted billing/claude', JSON.stringify({billing: cfg.billing, claudeMax: cfg.claude?.maxConcurrent}));

  // 9. team overview + 10 plugins copy
  await page.click('.foot-item[data-act="team"]'); await page.waitForSelector('.modal'); await page.waitForTimeout(800);
  const team = await text('.modal');
  note('9 team overview local error', team.includes('Unsloth: not running at 127.0.0.1:8888') ? 'verbatim server message shown' : 'MISSING');
  note('9 team overview routing copy', JSON.stringify({newCopy: team.includes('Each agent tries its model order top to bottom'), stale1: team.includes('The local model selects the task route'), stale2: team.includes('No automatic paid API billing'), fetchFailed: team.includes('fetch failed')}));
  await page.keyboard.press('Escape'); await page.waitForTimeout(300);
  await page.click('.head [data-act="plugins"]'); await page.waitForSelector('.modal');
  note('10 plugins copy', (await text('.modal p')).slice(0, 200));
  await page.keyboard.press('Escape'); await page.waitForTimeout(300);

  // 5. marketplace
  await page.click('.side [data-act="new-menu"]'); 
  note('12 New menu', (await popoverItems()).join(' | '));
  await page.click('.popover [data-act="market"]'); await page.waitForSelector('.market .m-row'); await page.waitForTimeout(300);
  note('5 marketplace builtin row', await page.evaluate(() => { const r = [...document.querySelectorAll('.m-row')].find(x => /Browser groups/.test(x.textContent)); return r ? r.querySelector('.m-status')?.textContent + ' | buttons:' + r.querySelectorAll('button').length + ' | data-connect:' + r.querySelectorAll('[data-connect]').length : 'row missing'; }));
  await page.keyboard.press('Escape'); await page.waitForTimeout(300);

  // 12. empty state: no bot selected
  await page.goto(server.base + '/#'); await page.waitForTimeout(300);
  const appErrors = errors.filter(e => !/\/waterfall\]$/.test(e));
  console.log('\nconsole/page errors from app code:', appErrors.length ? appErrors : 'none');
  console.log(`(excluded ${errors.length - appErrors.length} browser log line(s) for the deliberate stubbed 404 on /waterfall)`);
} finally {
  await browser?.close();
  await server.stop();
}
