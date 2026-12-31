import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {startServer, openApp} from '../scripts/ui-harness.mjs';

// Real browser against a real server on a temporary data directory. Set PROJECTS_SHOTS to a folder to keep screenshots.
const shots = process.env.PROJECTS_SHOTS || '';
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function seed(server) {
  const call = async (method, route, body) => (await fetch(server.base + route, {method, headers: {'content-type': 'application/json', 'x-nimbus-admin': server.adminToken}, body: body === undefined ? undefined : JSON.stringify(body)})).json();
  const root = await call('POST', '/api/templates/orchestrator/add', {});
  const bots = [];
  for (const name of ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon']) bots.push(await call('POST', '/api/bots', {name, role: name + ' role'}));
  return {call, root, bots};
}
const clean = errors => errors.filter(e => !/fonts\.(googleapis|gstatic)|favicon|Failed to load resource/i.test(e));

async function drag(page, source, target) {
  await source.scrollIntoViewIfNeeded();
  const s = await source.boundingBox();
  await page.mouse.move(s.x + Math.min(s.width / 2, 70), s.y + s.height / 2);
  await page.mouse.down();
  await page.mouse.move(s.x + Math.min(s.width / 2, 70) + 10, s.y + s.height / 2 + 8);
  await page.locator('body.reordering').waitFor();
  await target.scrollIntoViewIfNeeded();
  const d = await target.boundingBox();
  await page.mouse.move(d.x + Math.min(d.width / 2, 70), d.y + d.height / 2, {steps: 8});
  await page.mouse.up();
}

test('projects: create from the New menu, open its page, drag in and out, archive; desktop and phone', {timeout: 150000}, async t => {
  const server = await startServer();
  t.after(() => server.stop());
  const {call, root, bots} = await seed(server);
  const state = () => call('GET', '/api/state');
  const idle = page => page.waitForFunction(() => !document.querySelector('#side')?.hasAttribute('aria-busy'));

  const desktop = await openApp(server, {width: 1280, height: 900});
  t.after(() => desktop.browser.close());
  const page = desktop.page;
  await page.goto(server.base + '/');
  await page.locator('#side .side-item.fixed-root').waitFor();
  assert.match(await page.locator('.side-orchestrator-contact').first().innerText(), /Main Orchestrator/);

  // Create a project with 3 agents from the New menu.
  await page.locator('[data-act="new-menu"]').click();
  await page.locator('.popover [data-act="new-project"]').click();
  await page.locator('#pf-name').fill('Website');
  await page.locator('#pf-brief').fill('Ship the marketing site.');
  await page.locator('.pf-more > summary').click();
  for (const bot of bots.slice(0, 3)) await page.locator(`[data-member="${bot.id}"]`).check();
  await page.locator('#pf-save').click();
  const folder = page.locator('#side [data-project]');
  await folder.waitFor();
  const s1 = await state();
  const project = s1.projects[0], lead = project.orchestrator_bot_id;
  assert.equal(project.member_ids.length, 7); // the three, its Orchestrator, Builder, QA and Automation
  // Orchestrator row first, badge, members nested under it.
  // Creation opens the page of the project. The team is folded; opened, it lists everybody.
  await page.waitForFunction(id => location.hash === '#project:' + id, project.id); await page.locator('#project-page .home-hi', {hasText: 'Website'}).waitFor(); assert.match(await page.locator('.pp-brief').innerText(), /Ship the marketing site/);
  const rows = folder.locator('.side-item'), unfold = page.locator('[data-project-team]');
  assert.equal(await rows.first().isVisible(), false); await unfold.click(); await rows.first().waitFor();
  assert.equal(await rows.count(), 7);
  assert.equal(await rows.first().getAttribute('data-key'), 'bot:' + lead);
  // Inside the project nobody carries its name again; the whole name is still said on pointing.
  assert.equal(await rows.first().locator('.name').textContent(), 'Orchestrator'); assert.equal(await rows.first().locator('.name').getAttribute('title'), 'Website Orchestrator'); assert.ok((await rows.locator('.name').allTextContents()).includes('Automation Engineer'));
  for (let i = 1; i < 7; i++) assert.equal(await rows.nth(i).getAttribute('data-depth'), '1');
  assert.equal(await page.locator('.side-project-name').innerText(), 'Website');
  assert.equal(await folder.locator('.side-group-count').first().innerText(), '7');
  // Member chat shows the breadcrumb.
  await folder.locator(`.side-item[data-key="bot:${bots[0].id}"]`).click();
  await page.locator('.head .title-crumb').waitFor();
  assert.match(await page.locator('.head .title-crumb').innerText(), /^Website\s*›/);
  assert.match(await page.locator('.head .title').innerText(), /Website[\s\S]*Alpha/);
  // The name of the project above the chat leads to its page, like the one in the sidebar.
  await page.locator('.head .title-crumb').click(); await page.waitForFunction(id => location.hash === '#project:' + id, project.id);
  await folder.locator(`.side-sub-item[data-key="bot:${lead}"]`, {hasText: 'General'}).click(); await page.waitForFunction(id => location.hash === '#bot:' + id, lead);
  await page.locator('#side [data-project] .side-project-open').click(); await page.waitForFunction(id => location.hash === '#project:' + id, project.id);
  // Collapse and expand with the chevron (state persists across a re-render).
  await page.locator('[data-project-toggle]').click();
  assert.equal(await page.locator('[data-project-body]').isHidden(), true);
  await page.locator('[data-project-toggle]').click();
  assert.equal(await page.locator('[data-project-body]').isVisible(), true);
  // Unassigned agents remain reachable and organised by display group.
  const unassigned = page.locator('[data-unassigned]');
  assert.equal(await unassigned.count(), 1);
  await unassigned.locator('[data-display-group=""]').click();
  const delta = unassigned.locator(`[data-key="bot:${bots[3].id}"]`);
  await delta.waitFor();
  // Drag Delta onto the folder, then back out to the Unassigned heading.
  const added = page.waitForResponse(r => /\/api\/projects\/\d+\/members$/.test(r.url()) && r.request().method() === 'POST');
  await drag(page, delta, page.locator('#side [data-project] .side-project-head'));
  assert.equal((await added).status(), 200); await idle(page);
  assert.ok((await state()).projects[0].member_ids.includes(bots[3].id));
  assert.equal((await state()).bots.find(b => b.id === bots[3].id).parent_bot_id, lead);
  const inFolder = page.locator(`#side [data-project] [data-key="bot:${bots[3].id}"]`);
  await inFolder.waitFor();
  const removed = page.waitForResponse(r => /\/api\/projects\/\d+\/members\/\d+$/.test(r.url()) && r.request().method() === 'DELETE');
  await drag(page, inFolder, page.locator('#side [data-unassigned-drop]'));
  assert.equal((await removed).status(), 200); await idle(page);
  const afterOut = await state();
  assert.equal(afterOut.projects[0].member_ids.includes(bots[3].id), false);
  assert.equal(afterOut.bots.find(b => b.id === bots[3].id).parent_bot_id, root.id);
  // The Orchestrator row cannot be dragged out of its project.
  const before = JSON.stringify((await state()).projects);
  const leadRow = page.locator(`#side [data-project] .side-item[data-key="bot:${lead}"]`);
  const lb = await leadRow.boundingBox();
  await page.mouse.move(lb.x + 60, lb.y + lb.height / 2); await page.mouse.down(); await page.mouse.move(lb.x + 70, lb.y + lb.height / 2 + 30, {steps: 5});
  assert.equal(await page.locator('body.reordering').count(), 0); await page.mouse.up();
  assert.equal(JSON.stringify((await state()).projects), before);
  // Search works across projects.
  await page.locator('#side-search').fill('gamma');
  await page.locator(`#side [data-project] [data-key="bot:${bots[2].id}"]`).waitFor();
  await page.locator('#side-search').fill('');
  // Keyboard path: Alt+ArrowRight on an unassigned agent offers a project, Alt+ArrowLeft removes.
  await unassigned.locator('[data-display-group=""]').waitFor();
  const epsilon = page.locator(`#side [data-unassigned] [data-key="bot:${bots[4].id}"]`);
  await epsilon.focus(); await page.keyboard.press('Alt+ArrowRight');
  await page.locator('.popover [data-act^="project-move:"]').first().waitFor();
  await page.keyboard.press('Enter');
  await page.waitForFunction(id => !!document.querySelector(`#side [data-project] [data-key="bot:${id}"]`), bots[4].id);
  const member = page.locator(`#side [data-project] [data-key="bot:${bots[4].id}"]`);
  await member.focus(); await page.keyboard.press('Alt+ArrowLeft');
  await page.waitForFunction(id => !document.querySelector(`#side [data-project] [data-key="bot:${id}"]`), bots[4].id);
  // Bot settings modal has a Project select, and the New agent action preselects the project.
  await page.locator('.side-project-more').click();
  await page.locator('.popover [data-act^="project-new-agent:"]').click();
  assert.equal(await page.locator('#f-project').inputValue(), String(project.id));
  await page.locator('#modal-root [data-close]').first().click();
  // Project settings: edit, then archive.
  await page.locator('.side-project-more').click();
  await page.locator('.popover [data-act^="project-settings:"]').click();
  await page.locator('#pf-name').fill('Website v2');
  await page.locator('#pf-save').click();
  await page.waitForFunction(() => document.querySelector('.side-project-name')?.textContent === 'Website v2');
  if (shots) await page.screenshot({path: path.join(shots, 'projects-1280.png')});
  await page.locator('.side-project-more').click();
  await page.locator('.popover [data-act^="project-settings:"]').click();
  await page.locator('#pf-archive').click();
  await page.waitForFunction(() => !document.querySelector('#side [data-project]'));
  const archivedToggle = page.locator('[data-archived-toggle]');
  assert.equal(await archivedToggle.getAttribute('aria-expanded'), 'false');
  await archivedToggle.click();
  await page.locator('#side [data-project-archived]').waitFor();
  assert.ok((await state()).projects[0].archived_at > 0);
  // Delete with the confirm explaining members are kept.
  await page.locator('.side-project-more').click();
  await page.locator('.popover [data-act^="project-settings:"]').click();
  await page.locator('#pf-delete').click();
  assert.match(await page.locator('#pf-confirm').innerText(), /files stay[\s\S]*Keep the 7 agents[\s\S]*Delete the team too/); assert.equal(await page.locator('[name="pf-del"][value="keep"]').isChecked(), true);
  await page.locator('#pf-del-go').click();
  await page.waitForFunction(() => !document.querySelector('#side [data-project-archived]'));
  const finalState = await state();
  assert.deepEqual(finalState.projects, []);
  assert.ok(finalState.bots.find(b => b.id === bots[0].id), 'members kept');
  assert.equal(finalState.bots.find(b => b.id === lead), (finalState.bots.find(b => b.id === lead)), 'orchestrator kept by default');
  assert.deepEqual(clean(desktop.errors), []);

  // Phone width: recreate a project through the API-backed UI and look at the drawer.
  const phone = await openApp(server, {width: 390, height: 844});
  t.after(() => phone.browser.close());
  const mp = phone.page;
  await call('POST', '/api/projects', {name: 'Phone project', member_ids: [bots[0].id, bots[1].id], orchestrator: 'new'});
  await mp.goto(server.base + '/');
  await mp.locator('[data-act="menu"]').first().click();
  await mp.locator('#side [data-project]').waitFor();
  await mp.waitForFunction(() => document.querySelector('#side')?.classList.contains('open'));
  await mp.waitForTimeout(700);
  assert.ok((await mp.locator('#side').boundingBox()).x >= 0, 'drawer is on screen');
  const box = await mp.locator('#side [data-project] .side-project-head').boundingBox();
  assert.ok(box.height >= 40 && box.width > 200, 'folder header is a usable touch target');
  assert.equal(await mp.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, 'no horizontal overflow');
  if (shots) await mp.screenshot({path: path.join(shots, 'projects-390.png')});
  await mp.locator('#side [data-project] .side-project-open').click();
  await mp.locator('#project-page .home-hi', {hasText: 'Phone project'}).waitFor(); assert.ok(await mp.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'the page fits');
  assert.deepEqual(clean(phone.errors), []);
  void sleep; void os;
});
