import test from 'node:test';
import assert from 'node:assert/strict';

// Real server + Chromium through scripts/ui-harness.mjs (skipped when Playwright or Chromium is unavailable).
async function open(t) {
  let harness, app;
  try { harness = await import('../scripts/ui-harness.mjs'); } catch (error) { t.skip('Playwright unavailable: ' + error.message); return null; }
  const server = await harness.startServer();
  t.after(() => server.stop());
  try { app = await harness.openApp(server); } catch (error) { t.skip('Chromium unavailable: ' + error.message); return null; }
  t.after(() => app.browser.close());
  await harness.seedBot(server);
  return {server, ...app};
}
const menuItem = async (page, label) => {
  await page.click('[data-act="user-menu"]');
  await page.locator('.popover button, .popover [role="menuitem"], .popover *', {hasText: label}).last().click();
};
const appErrors = errors => errors.filter(e => !/favicon|manifest|ERR_|Failed to load resource/.test(e));

test('Settings shows the Unsloth key status and saves and removes a key', async t => {
  const ctx = await open(t); if (!ctx) return;
  const {page, errors, server} = ctx;
  await page.goto(server.base + '/');
  await page.waitForSelector('header.head');
  await page.click('[data-act="settings"]'); await page.click('[data-set="local"]');
  await page.waitForSelector('[data-local-key-status]');
  assert.match(await page.textContent('h3:has-text("Local models (Unsloth)")'), /Local models \(Unsloth\)/);
  assert.ok(await page.locator('label.field:has-text("Unsloth API address")').count());
  assert.ok(await page.locator('label.field:has-text("Model")').count());
  await page.waitForFunction(() => /Not set/.test(document.querySelector('[data-local-key-status]').textContent));
  // Every service shows its connection state beside its heading.
  const pill = id => page.locator('[data-svc="' + id + '"]');
  const settled = id => page.waitForFunction(id => !/Checking/.test(document.querySelector('[data-svc="' + id + '"]').textContent), id);
  for (const id of ['local', 'openai', 'claude']) await settled(id);
  assert.equal(await pill('local').textContent(), 'Off');
  assert.equal(await pill('openai').textContent(), 'Off');
  assert.match(await pill('claude').getAttribute('class'), /svc-status (connected|warning|error|off)/);
  await page.click('#rt-local-enabled');
  await page.waitForFunction(() => document.querySelector('[data-svc="local"]').textContent === 'No API key');
  assert.match(await pill('local').getAttribute('class'), /error/);
  assert.match(await page.textContent('[data-svc-detail="local"]'), /Save an Unsloth API key/);
  const input = page.locator('#rt-local-key');
  assert.equal(await input.getAttribute('type'), 'password');
  assert.equal(await input.getAttribute('placeholder'), 'sk-unsloth-…');
  assert.match(await page.textContent('.modal'), /Create a key in Unsloth Studio → Settings → API\. It’s encrypted for this Windows account\./);

  await input.fill('sk-unsloth-TESTTESTTESTTESTTEST');
  await page.click('[data-local-key-save]');
  await page.waitForFunction(() => /Saved · (not checked|Unsloth rejected it)/.test(document.querySelector('[data-local-key-status]').textContent));
  assert.equal(await input.inputValue(), '', 'the input is cleared after saving');
  assert.ok(!(await page.content()).includes('TESTTESTTEST'), 'the key is not left in the page');
  // The fixture may not start Unsloth: the real reason shows. On a PC where Unsloth already runs at
  // the default address, it rejects this fake key, matching the key line above.
  await page.waitForFunction(() => !['No API key', 'Checking…'].includes(document.querySelector('[data-svc="local"]').textContent));
  const after = await pill('local').textContent(), reason = await page.textContent('[data-svc-detail="local"]');
  if (after === 'Key rejected') assert.match(reason, /rejected/i);
  else { assert.equal(after, 'Not connected'); assert.match(reason, /not running|cannot be started|did not answer/i); }
  assert.match(await pill('local').getAttribute('class'), /error/);

  await page.click('[data-local-key-remove]');
  await page.waitForFunction(() => /Not set/.test(document.querySelector('[data-local-key-status]').textContent));
  await page.waitForFunction(() => document.querySelector('[data-svc="local"]').textContent === 'No API key');
  assert.deepEqual(appErrors(errors), []);
});

test('the passkey dialog shows the live passkey-only switch and changes it with the current password', async t => {
  const ctx = await open(t); if (!ctx) return;
  const {page, errors, server} = ctx;
  let enabled = true; const puts = [];
  await page.route('**/api/passkeys', route => route.fulfill({json: {available: true, required: true, username: 'owner', origin: server.base, passkeys: [{id: 'a', label: 'Phone', createdAt: 1700000000}]}}));
  await page.route('**/api/mfa', route => route.fulfill({json: {available: false}}));
  await page.route('**/api/auth/passkey-only', route => {
    if (route.request().method() === 'PUT') { const body = route.request().postDataJSON(); puts.push(body); enabled = body.enabled; return route.fulfill({json: {enabled, default: true, passkeys: 1}}); }
    return route.fulfill({json: {enabled, default: true, passkeys: 1}});
  });
  await page.goto(server.base + '/');
  await page.waitForSelector('header.head');
  await menuItem(page, 'Sign-in & security');
  const toggle = page.locator('[data-passkey-only]');
  await toggle.waitFor();
  assert.equal(await toggle.isChecked(), true, 'shows the effective (default on) state');
  assert.match(await page.textContent('.modal'), /On: the sign-in page offers a passkey button that needs no username or password \(your device’s Windows Hello, Face ID or PIN is still required\)\. Off: username, password and passkey are always required\./);

  await toggle.click();   // no password yet
  assert.equal(await toggle.isChecked(), true, 'reverts without a password');
  assert.match(await page.textContent('[data-passkey-status]'), /Enter your current password/);
  assert.equal(puts.length, 0);

  await page.fill('[data-passkey-password]', 'fixture-password');
  await page.locator('[data-passkey-only]').click();
  await page.waitForFunction(() => /Passkey-only sign-in is off/.test(document.querySelector('[data-passkey-status]').textContent));
  assert.deepEqual(puts, [{enabled: false, password: 'fixture-password'}]);
  assert.equal(await page.locator('[data-passkey-only]').isChecked(), false);
  assert.equal(await page.inputValue('[data-passkey-password]'), '');
  assert.deepEqual(appErrors(errors), []);
});
