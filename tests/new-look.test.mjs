import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';
import {md, plain} from '../public/markdown.js';
import {stripHtml, resetsIn} from '../public/usage-strip.js';
import {score} from '../public/palette.js';
import {THEMES} from '../public/themes.js';
import {sidebarFixture} from './helpers/sidebar-fixture.mjs';

test('a reply can never add its own HTML, in any part of it', () => {
  const bad = '<img src=x onerror=alert(1)>';
  const page = md([bad, '# ' + bad, '- ' + bad, '1. ' + bad, '`' + bad + '`', '**' + bad + '**', '| ' + bad + ' | b |\n|---|---|\n| ' + bad + ' | ' + bad + ' |', '```js\n' + bad + '\n```', '```' + bad + '\n' + bad + '\n```', '[' + bad + '](https://a.b)', '[x](javascript:alert(1))', 'https://a.b/"onmouseover="alert(1)', '\u00000\u0000 `code`'].join('\n\n'));
  assert.doesNotMatch(page, /<img|<script|href="javascript|"onmouseover="/);
  assert.match(page, /<h3>/); assert.match(page, /<ul><li>/); assert.match(page, /<ol start="1"><li>/); assert.match(page, /<table>/); assert.match(page, /class="codeblk"/);
});
test('downloads, links, mentions and file names keep working', () => {
  assert.match(md('[plan](/api/bots/12/download?path=a.md)'), /<a href="\/api\/bots\/12\/download\?path=a\.md" download>plan<\/a>/);
  assert.match(md('See https://example.com/a_(b).'), /href="https:\/\/example\.com\/a_\(b\)"[^>]*>https:\/\/example\.com\/a_\(b\)<\/a>\./);
  assert.match(md('Ask @Builder about `a **b** c`'), /<strong class="mention">@Builder<\/strong>[^]*<code>a \*\*b\*\* c<\/code>/);
  assert.match(md('Open `F:\\Nimbus\\server.js`'), /class="path" data-copy-path/);
  assert.equal(plain('**Three** fit | a | b |\n|---|--:|\n# Head `x` [l](http://a)'), 'Three fit a b Head x l');
});
test('the strip says only what is known', () => {
  const now = Date.UTC(2026, 11, 31, 12);
  assert.equal(stripHtml({plan: null, claude: null, model: 'Claude Opus'}), '', 'no answer: no strip');
  assert.equal(stripHtml({plan: {ok: false}, claude: {enabled: false, ok: true}}), '');
  const html = stripHtml({plan: {ok: true, windows: [{label: '5-hour limit', used: 91.6, resets: new Date(now + 90 * 60000).toISOString()}]}, claude: {enabled: true, limited: true, limitedUntil: now + 3600000}, model: '<b>', now});
  assert.match(html, /8% left/); assert.match(html, /resets in 1h 30m/); assert.match(html, /ub-win hot/); assert.match(html, /limit reached/); assert.doesNotMatch(html, /<b><\/span>/);
  assert.doesNotMatch(stripHtml({plan: null, claude: {enabled: true, ok: true}}), /%/, 'without numbers none is shown');
  const both = stripHtml({plan: null, claude: {enabled: true, ok: true, usage: {at: now, windows: [{label: '5-hour limit', used: 21, resets: null}, {label: 'Weekly limit', used: 62, resets: new Date(now + 50 * 3600000).toISOString()}]}}, now}); assert.match(both, /Claude 5-hour[^]*79% left[^]*Claude Weekly[^]*38% left/); assert.doesNotMatch(both, /available/);
  assert.doesNotMatch(stripHtml({plan: null, claude: {enabled: false, ok: true, usage: {windows: [{label: '5-hour limit', used: 21}]}}}), /Claude/, 'switched off: nothing about it');
  assert.equal(resetsIn(new Date(now + 5 * 60000).toISOString(), now), 'in 5m');
});
test('jumping finds words, beginnings and letters in order', () => {
  assert.equal(score('Knowledge Curator', ['zz']), 0);
  assert.ok(score('Builder', ['bui']) > score('Rebuilder', ['bui']));
  assert.ok(score('Knowledge Curator', ['kc']) > 0);
});
test('every theme sets all its colours, and every skin has its styles', async () => {
  const css = await readFile(new URL('../public/skins.css', import.meta.url), 'utf8');
  for (const [id, theme] of Object.entries(THEMES)) {
    if (theme.vars) assert.ok(Object.values(theme.vars).length === 18 && Object.values(theme.vars).every(Boolean), id);
    if (theme.skin) assert.ok(css.includes(`[data-skin="${theme.skin}"]`), id);
    if (theme.look) assert.ok(css.includes(`[data-look="${theme.look}"]`), id);
  }
});

test('Home reads only counts of the last day, never the task rows', async t => {
  const {api, database, bots} = await sidebarFixture(t), now = Math.floor(Date.now() / 1000);
  database(db => { const add = db.prepare('INSERT INTO runs(bot_id,thread,status,prompt,started_at,ended_at) VALUES(?,?,?,?,?,?)'); for (const [status, ago] of [['done', 60], ['done', 3600], ['error', 7200], ['done', 90000]]) add.run(bots.qa.id, 'bot:' + bots.qa.id, status, 'secret task text', now - ago, now - ago + 5); });
  const {status, value} = await api('/api/activity?days=1&summary=1');
  assert.equal(status, 200); assert.deepEqual(Object.keys(value), ['counts']); assert.deepEqual(value.counts.map(r => [r.bot_id, r.status, r.n]).sort(), [[bots.qa.id, 'done', 2], [bots.qa.id, 'error', 1]]);
});

const types = {html: 'text/html', js: 'text/javascript', css: 'text/css', woff2: 'font/woff2', svg: 'image/svg+xml', png: 'image/png', webp: 'image/webp'};
const agent = (id, name, template = '', extra = {}) => ({id, name, template, display_group: '', parent_bot_id: id === 1 ? null : 1, role: name + ' role', plugins: [], approval_rules: [], allow_rules: [], status: {state: 'idle', label: 'Idle'}, color: '#c7e3ff', effort: 'medium', waterfall_effective: ['claude-opus'], ...extra});
async function open(browser, {width = 1280, height = 860, phone = false, hash = '', usage = true} = {}) {
  const page = await browser.newPage({viewport: {width, height}, isMobile: phone, hasTouch: phone, serviceWorkers: 'block'}); page.setDefaultTimeout(6000);
  const errors = [], posts = [], puts = [], outside = []; page.on('pageerror', e => errors.push(e.message));
  const state = {bots: [agent(1, 'Orchestrator', 'orchestrator'), agent(2, 'Builder', 'builder', {status: {state: 'working', label: 'Running checks'}}), agent(3, 'Lumos')],
    rooms: [{id: 7, name: 'Lumos', members: [3], working: false}, {id: 8, name: 'Trip', members: [1, 2], working: false}], last: {'bot:1': {author: 'user', text: 'Compare **two** batteries', at: 1798700000}, 'room:7': {author: '3', text: 'Good night', at: 1798690000}},
    routines: [], upNext: [], learned: [{botId: 3, text: 'Short answers in the evening'}], approvals: [{id: 4, bot_id: 2, thread: 'bot:2', tool: 'shell', input: {command: 'git push'}, created_at: 1798700000}], installed: [], usage: {byBot: [], running: 1}, user: {username: 'owner'}, projects: [], event_seq: 'a:1'};
  const config = {workers: {maxConcurrent: 4, permissionMode: 'rules'}, local: {enabled: true, baseUrl: 'http://127.0.0.1:8888/v1', model: 'm'}, cloud: {maxConcurrent: 2}, claude: {maxConcurrent: 2}, billing: {allowPaidUsage: false}, context: {}, browser: {headless: true}};
  const answers = {'/api/state': () => state, '/api/questions': () => [{id: 5, thread: 'room:8', coordinatorBotId: 1, questions: [{title: 'Which town?', question: 'Lake or hills?', options: []}]}], '/api/activity': () => ({counts: [{bot_id: 2, status: 'done', n: 1}, {bot_id: 2, status: 'error', n: 1}], runs: [], approvals: []}),
    '/api/search': () => ({results: [{id: 31, thread: 'bot:2', author: '2', snippet: 'the **cabinet** plan', at: 1}]}), '/api/runtime/config': () => config, '/api/settings': () => ({backup_target: ''}), '/api/services/status': () => ({services: []}), '/api/passkeys': () => ({available: false, passkeys: []}),
    '/api/mfa': () => ({available: true, enabled: false}), '/api/mfa/setup': () => ({secret: 'ABCDEFGH', uri: 'otpauth://x'}), '/api/mfa/enable': () => ({recovery: ['aaaaa-bbbbb', 'ccccc-ddddd']}), '/api/backup': () => ({list: []}), '/api/backup/list': () => ({list: []}),
    '/api/plan-usage': () => usage ? {ok: true, windows: [{label: '5-hour limit', used: 20, resets: null}]} : {ok: false}, '/api/claude/status': () => usage ? {ok: true, enabled: true} : {ok: false, enabled: false}};
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.hostname !== 'nimbus.localhost') { outside.push(url.hostname); return route.abort(); }
    if (url.pathname === '/api/events') return route.fulfill({contentType: 'text/event-stream', body: 'retry: 600000\n: ready\n\n'});
    if (url.pathname.startsWith('/api/')) {
      if (request.method() === 'POST' && url.pathname.endsWith('/messages')) { posts.push([decodeURIComponent(url.pathname), request.postDataJSON()]); if (state.failSend) { state.failSend = false; return route.fulfill({status: 500, json: {error: 'Not sent'}}); } return route.fulfill({json: {}}); }
      if (request.method() === 'PUT') { puts.push([url.pathname, request.postDataJSON()]); return route.fulfill({json: config}); }
      return route.fulfill({json: answers[url.pathname]?.() ?? (url.pathname.endsWith('/messages') ? [{id: 31, thread: 'bot:2', author: 2, kind: 'text', body: 'the cabinet plan\n\n```js\nconst a = 1;\n```', created_at: 1798700000}] : {})});
    }
    try { const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1); return route.fulfill({body: await readFile(new URL('../public/' + file, import.meta.url)), contentType: types[file.split('.').at(-1)] || 'application/octet-stream'}); }
    catch { return route.fulfill({status: 404, body: 'Not found'}); }
  });
  await page.goto('http://nimbus.localhost/' + hash); await page.waitForSelector('header.head');
  return {page, errors, posts, puts, outside, state};
}

test('Home, Ctrl+K and Settings in the browser', {timeout: 90000}, async t => {
  const browser = await chromium.launch(); t.after(() => browser.close());
  await Promise.all([
    t.test('Home shows what needs you and sends a message to the chosen agent, once', async () => {
      const {page, errors, posts, outside, state} = await open(browser);
      await page.getByText('Which town?').waitFor();
      assert.equal(await page.locator('.home-card.urgent .home-row').count(), 2, 'the question and the approval');
      assert.match(await page.locator('#home-sub').innerText(), /1 agent is working · 2 waiting for you/);
      assert.match(await page.locator('.home-figures').innerText(), /1 finished\s+1 failed/);
      assert.match(await page.locator('#home').innerText(), /You: Compare two batteries/, 'previews carry no Markdown signs');
      await page.click('.home-pick'); await page.click('[data-home-agent="room:7"]');
      assert.equal(await page.locator('[data-home-agent]').count(), 0);
      await page.fill('#home-q', 'How was your day?'); state.failSend = true; await page.keyboard.press('Enter');
      await page.getByText('Not sent', {exact: true}).waitFor(); assert.equal(await page.inputValue('#home-q'), 'How was your day?', 'nothing typed is lost');
      await page.keyboard.press('Enter'); await page.waitForFunction(() => location.hash === '#room:7');
      assert.equal(posts.length, 2); assert.equal(posts[0][0], '/api/threads/room:7/messages', 'Lumos is asked in his own conversation');
      assert.equal(posts[0][1].requestId, posts[1][1].requestId, 'a second try is the same request');
      await page.click('[data-act="home"]'); await page.waitForSelector('#home'); assert.equal(await page.inputValue('#home-q'), '');
      assert.deepEqual(errors, []); assert.deepEqual(outside, [], 'nothing is loaded from other sites');
      assert.ok(await page.evaluate(() => document.fonts.load('600 14px Inter').then(f => f.length > 0)), 'the font comes from Nimbus'); await page.close();
    }),
    t.test('Ctrl+K opens chats, settings and messages from the keyboard', async () => {
      const {page, errors} = await open(browser);
      await page.keyboard.press('Control+k'); await page.waitForSelector('#pal-q'); await page.keyboard.type('buil');
      await page.keyboard.press('Enter'); await page.waitForFunction(() => location.hash === '#bot:2'); await page.waitForSelector('#modal-root .scrim', {state: 'detached'});
      await page.keyboard.press('Control+k'); await page.keyboard.type('cabinet'); await page.locator('.pal-item', {hasText: 'the cabinet plan'}).waitFor();
      await page.keyboard.press('Enter'); await page.waitForSelector('.msg.flash');
      await page.keyboard.press('Control+k'); await page.waitForSelector('#pal-q'); await page.keyboard.type('paid usage'); await page.keyboard.press('Enter');
      await page.waitForSelector('#rt-paid'); assert.equal(await page.locator('#rt-paid').isVisible(), true); assert.equal(await page.locator('#rt-workers').isVisible(), false);
      await page.keyboard.press('Escape'); await page.waitForSelector('.set-modal', {state: 'detached'});
      assert.deepEqual(errors, []); await page.close();
    }),
    t.test('Settings keeps what was typed while looking elsewhere, and one Save stores all of it', async () => {
      const {page, errors, puts} = await open(browser);
      await page.click('[data-act="settings"]'); await page.click('[data-set="workers"]'); await page.fill('#rt-workers', '7');
      await page.click('[data-set="appearance"]'); await page.click('[data-theme-pick="nord"]'); assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim()), '#2e3440');
      await page.click('[data-set="context"]'); await page.fill('#rt-context-history', '96000');
      await page.click('[data-set="workers"]'); assert.equal(await page.inputValue('#rt-workers'), '7');
      await page.click('[data-save]'); await page.getByText('Nimbus settings saved', {exact: true}).waitFor();
      const saved = puts.find(([path]) => path === '/api/runtime/config')[1]; assert.equal(saved.workers.maxConcurrent, 7); assert.equal(saved.context.maxHistoryChars, 96000);
      assert.equal(await page.locator('.set-modal').count(), 1, 'Settings stays open after Save');
      await page.fill('#set-find', 'theme'); assert.equal(await page.locator('.set-group button:visible').count(), 1);
      await page.fill('#set-find', 'nothing like this'); assert.equal(await page.locator('.set-empty').isVisible(), true); await page.fill('#set-find', '');
      await page.click('[data-set="lumos-life"]'); assert.equal(await page.locator('[data-save]').isVisible(), false, 'his life has nothing to save');
      assert.deepEqual(errors, []); await page.close();
    }),
    t.test('a right click on a message offers to redact and to copy it', async () => {
      const {page, errors} = await open(browser, {hash: '#bot:2'});
      await page.locator('.msg.bot .bubble').first().click({button: 'right'}); await page.locator('.popover [data-redact-all]').waitFor(); assert.equal(await page.locator('.popover [data-copy-msg]').count(), 1);
      await page.mouse.click(1200, 500); await page.waitForSelector('.popover', {state: 'detached'}); // a click beside it closes it
      assert.deepEqual(errors, []); await page.close();
    }),
    t.test('recovery codes are not lost by a click beside them', async () => {
      const {page, errors} = await open(browser);
      await page.click('[data-act="settings"]'); await page.click('[data-set="signin"]'); await page.fill('#mf-code', '123456'); await page.click('#mf-on');
      await page.getByText('aaaaa-bbbbb').waitFor();
      await page.click('[data-set="appearance"]'); await page.keyboard.press('Escape'); await page.mouse.click(5, 5); await page.click('.set-close'); await page.keyboard.press('Control+k'); await page.waitForTimeout(250);
      assert.equal(await page.getByText('aaaaa-bbbbb').isVisible(), true);
      await page.getByRole('button', {name: 'I saved them'}).click(); await page.waitForFunction(() => !document.querySelector('.codes')); await page.click('.set-close'); await page.waitForSelector('.set-modal', {state: 'detached'});
      assert.deepEqual(errors, []); await page.close();
    }),
    t.test('the strip takes its room from the page, and none when nothing is known', async () => {
      const known = await open(browser, {hash: '#bot:2'}); await known.page.waitForSelector('#usage-strip');
      const box = async (page, selector) => page.locator(selector).boundingBox(), strip = await box(known.page, '#usage-strip'), composer = await box(known.page, '.composer');
      assert.equal(Math.round(strip.y + strip.height), 860); assert.ok(composer.y + composer.height <= strip.y + 1, 'the message box is above it');
      assert.match(await known.page.locator('#usage-strip').innerText(), /Claude Opus[^]*80% left/);
      await known.page.setViewportSize({width: 1280, height: 420}); await known.page.reload(); await known.page.waitForSelector('#usage-strip'); await known.page.waitForTimeout(200);
      const row = await box(known.page, '.side-item.active'), list = await box(known.page, '.side-list'); assert.ok(row.y + row.height <= list.y + list.height + 1, 'the open chat stays in view when the strip comes');
      const unknown = await open(browser, {hash: '#bot:2', usage: false}); await unknown.page.waitForTimeout(400);
      assert.equal(await unknown.page.locator('#usage-strip').count(), 0); const alone = await box(unknown.page, '.composer'); assert.equal(Math.round(alone.y + alone.height), 860);
      await known.page.close(); await unknown.page.close();
    }),
    t.test('on a phone: Home in the bar, Settings as a page, nothing too wide', async () => {
      const {page, errors} = await open(browser, {width: 360, height: 740, phone: true}); await page.waitForSelector('.phone-dock');
      const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('.home-inner, .set-nav, .set-body, .side-list')].every(e => e.scrollWidth <= e.clientWidth + 1));
      assert.equal(await page.locator('[data-phone="home"]').getAttribute('aria-current'), 'page'); assert.equal(await fits(), true); assert.equal(await page.locator('#usage-strip').isVisible(), false);
      await page.tap('[data-phone="settings"]'); assert.equal(await page.locator('.set-body').isVisible(), false); await page.tap('[data-set="workers"]'); await page.waitForSelector('#rt-workers');
      assert.equal(await page.locator('.set-nav').isVisible(), false); assert.equal(await fits(), true);
      await page.tap('[data-set-back]'); assert.equal(await page.locator('.set-nav').isVisible(), true); await page.tap('.set-phone-head [data-set-close]'); await page.waitForSelector('.set-modal', {state: 'detached'});
      await page.tap('[data-act="menu"]'); await page.waitForSelector('#side.open'); await page.locator('.side-item').first().tap(); await page.waitForSelector('#msg'); await page.tap('[data-phone="home"]'); await page.waitForSelector('#home');
      assert.deepEqual(errors, []); await page.close();
    })
  ]);
});
