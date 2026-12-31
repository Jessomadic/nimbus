// The page of a project (public/project-page.js): start a thread, notes, files, team, on a computer and a phone.
import {artifactDirectory} from './helpers/artifact-directory.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {chromium} from 'playwright';
import {sidebarFixture} from './helpers/sidebar-fixture.mjs';

test('the page of a project: a new thread, the notes, the files, the team, and the way there', {timeout: 100000}, async t => {
  const {api, database, bots} = await sidebarFixture(t), browser = await chromium.launch({headless: true}); t.after(() => browser.close()); const shots = artifactDirectory('project-page');
  const page = await browser.newPage({viewport: {width: 1280, height: 950}, acceptDownloads: true}), errors = []; page.setDefaultTimeout(6000); page.on('pageerror', e => errors.push(e.message)); page.on('dialog', d => d.accept());
  await page.goto((await api('/api/admin/login-ticket', 'POST', {})).value.url); await page.locator('.side-list').waitFor();
  // From the menu with nothing but a name.
  await page.locator('[data-act="new-menu"]').click(); await page.locator('.popover [data-act="new-project"]').click(); await page.fill('#pf-name', 'Garden'); await page.click('#pf-save'); await page.locator('#project-page').waitFor();
  const project = (await api('/api/state')).value.projects[0], lead = project.orchestrator_bot_id, team = page.locator('.pp-team .home-row'), folder = page.locator(`#side [data-project="${project.id}"]`); assert.equal(await team.count(), 4); assert.ok(fs.existsSync(project.working_dir)); assert.equal(await page.locator('.pp-folder').innerText(), project.working_dir);
  // A thread with somebody of the team; back by the name above it.
  await page.locator('[data-pp-who]').click(); await page.locator('[data-pp-ask]', {hasText: 'Garden Builder'}).click(); await page.fill('#pp-q', 'Build ten beds'); await page.keyboard.press('Enter');
  await page.locator('.thread-switch', {hasText: 'Build ten beds'}).waitFor(); const key = new URL(page.url()).hash.slice(1); assert.match(await page.locator('.head .title').innerText(), /Garden ›\s*Garden Builder/); assert.match(await folder.locator('.side-sub-item.active').innerText(), /Build ten beds/); assert.equal(await folder.locator('[data-project-team]').getAttribute('aria-expanded'), 'false');
  assert.equal(database(db => db.prepare('SELECT project_id FROM runs WHERE thread=?').get(key).project_id), project.id); await page.locator('.title-crumb').click(); await page.locator('.pp-threads .home-row', {hasText: 'Build ten beds'}).waitFor(); assert.equal(await page.inputValue('#pp-q'), '', 'the box is empty again'); assert.match(await page.locator('.pp-threads').innerText(), /Garden Builder · (You: Build ten beds|Task paused)/);
  // Notes: written here, and never over what the Orchestrator wrote in the meantime without saying so.
  await page.locator('[data-pp-notes]').click(); await page.fill('#pp-text', '**Ten** beds'); await page.click('#pp-edit [type=submit]'); await page.locator('.pp-notes strong', {hasText: 'Ten'}).waitFor();
  await page.locator('[data-pp-notes]').click(); await api(`/api/projects/${project.id}/notes`, 'PUT', {text: 'From the Orchestrator'}); await page.fill('#pp-text', 'Mine'); await page.click('#pp-edit [type=submit]'); await page.getByText('changed the notes while you were writing').waitFor(); assert.equal((await api(`/api/projects/${project.id}/notes`)).value.text, 'From the Orchestrator');
  await page.click('#pp-edit [type=submit]'); await page.locator('.pp-notes', {hasText: 'Mine'}).waitFor();
  // Files: texts and pictures open, the rest is saved.
  fs.mkdirSync(path.join(project.working_dir, 'plans')); fs.writeFileSync(path.join(project.working_dir, 'plans', 'a.md'), '# The plan\n<img src=x onerror=alert(1)>'); fs.writeFileSync(path.join(project.working_dir, 'data.bin'), Buffer.from([0, 1, 2])); fs.writeFileSync(path.join(project.working_dir, 'p.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="green"/></svg>');
  await page.locator('[data-act="home"]').click(); await page.locator('.home-card', {hasText: 'Projects'}).locator('.home-row', {hasText: 'Garden'}).click(); await page.locator('.pp-file', {hasText: 'a.md'}).click(); await page.locator('.pp-text h1, .pp-text h2, .pp-text h3', {hasText: 'The plan'}).waitFor(); assert.equal(await page.locator('.pp-text img').count(), 0, 'what stands in a file is never run'); await page.keyboard.press('Escape'); await page.locator('.modal').waitFor({state: 'detached'});
  await page.locator('.pp-file', {hasText: 'p.svg'}).click(); await page.waitForFunction(() => document.querySelector('.pp-picture')?.naturalWidth === 40); await page.locator('.modal [data-close]').first().click();
  const [saved] = await Promise.all([page.waitForEvent('download'), page.locator('.pp-file', {hasText: 'data.bin'}).click()]); assert.equal(saved.suggestedFilename(), 'data.bin');
  // Ctrl+K, a reload and the address lead here too. An agent made here belongs to the project.
  await page.locator(`.side-item[data-key="bot:${bots.root.id}"]`).click(); await page.keyboard.press('Control+k'); await page.keyboard.type('Garden'); await page.locator('.pal-item, [data-pal], .palette button', {hasText: 'Project'}).first().click(); await page.locator('#project-page').waitFor(); await page.reload(); await page.locator('#project-page .home-hi', {hasText: 'Garden'}).waitFor(); assert.equal(await folder.locator('.side-project-open').getAttribute('aria-current'), 'page');
  await page.locator('.pp-team .btn').click(); await page.locator('#f-name').fill('Soil Tester'); assert.equal(await page.locator('#f-project').inputValue(), String(project.id)); await page.locator('#modal-root [data-close]').first().click(); await page.screenshot({path: path.join(shots, 'desktop.png')});
  // Archived it can only be read; restored it is back.
  await page.locator('.head [data-project-menu]').click(); await page.locator('.popover [data-act^="project-settings"]').click(); await page.click('#pf-archive'); await page.locator('.pp-archived').waitFor(); assert.equal(await page.locator('#pp-ask').count(), 0); await page.locator('[data-pp-restore]').click(); await page.locator('#pp-ask').waitFor();
  await page.setViewportSize({width: 390, height: 844}); await page.reload(); await page.locator('#project-page').waitFor(); assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)); for (const el of await page.locator('#project-page button:visible').all()) assert.ok((await el.boundingBox()).height >= 34); await page.screenshot({path: path.join(shots, 'phone.png')});
  await page.locator('[data-act="menu"]').click(); await folder.locator('.side-sub-item', {hasText: 'Build ten beds'}).click(); await page.locator('.thread-switch', {hasText: 'Build ten beds'}).waitFor(); await page.locator('.title-crumb').click(); await page.locator('#project-page').waitFor();
  // Deleting it with its team, on request only, leaves the files. An open page goes Home.
  database(db => db.prepare("UPDATE runs SET status='done'").run()); await page.locator('.phone-context > summary').click(); await page.locator('.head [data-project-menu]').click(); await page.locator('.popover [data-act^="project-settings"]').click(); await page.click('#pf-delete'); await page.locator('[name="pf-del"][value="team"]').check(); await page.click('#pf-del-go'); await page.locator('#home').waitFor();
  const after = (await api('/api/state')).value; assert.deepEqual(after.projects, []); assert.deepEqual(after.threads, []); assert.ok(!after.bots.some(b => b.id === lead || b.name.startsWith('Garden'))); assert.ok(after.bots.some(b => b.id === bots.builder.id)); assert.ok(fs.existsSync(path.join(project.working_dir, 'plans', 'a.md'))); assert.deepEqual(errors, []);
});
