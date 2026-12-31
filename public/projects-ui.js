// Agent projects in the web app: sidebar folders, the project form, menus and header context.
// Projects are display and context only; membership calls go to /api/projects (runtime/projects.js).
import {hierarchyRows} from './team-tree.js';

export const PROJECT_COLORS = ['#7aa2f7', '#9ece6a', '#e0af68', '#f7768e', '#bb9af7', '#7dcfff', '#ff9e64', '#73daca'];
const ACTIVE = ['working', 'running', 'routing'];
const WAITING = /^waiting(?:_|$)|^(?:paused|needs_review)$/;
const FOLDER = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';
const DOTS = '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>';

// c: {state, esc, $, api, toast, modal, closeModal, popover, ICON, DISPLAY_GROUPS, openThread, refreshState,
//     renderSide, unreadThread, threadKey, stamp, prefs, savePrefs, revealed, query, bot, isRoot, botModal}
export function createProjectsUI(c) {
  const {esc} = c;
  const projects = () => c.state()?.projects || [];
  const find = id => projects().find(p => p.id === Number(id));
  const visible = () => projects().length > 0;
  const lead = p => c.bot(p.orchestrator_bot_id);
  const colorOf = p => /^#[0-9a-f]{6}$/i.test(p.color || '') ? p.color : PROJECT_COLORS[0];

  // ----- sidebar -----
  const expandedKey = id => 'project:' + id;
  function isExpanded(p) { return !!c.query() || c.revealed.has(expandedKey(p.id)) || c.prefs().collapsed[expandedKey(p.id)] !== true; }
  // The team is folded away until it is opened, searched for, or one of its agents' own chats is open.
  const teamKey = id => 'team:' + id;
  function teamOpen(p, members) { return !!c.query() || c.prefs().collapsed[teamKey(p.id)] === false || members.some(i => i.key === c.threadKey() && i.key !== 'bot:' + p.orchestrator_bot_id); }
  function counts(list) {
    const keys = new Set(list.map(i => i.key));
    return {
      working: list.filter(i => ACTIVE.includes(i.state)).length,
      waiting: list.filter(i => WAITING.test(i.state)).length,
      queued: list.filter(i => i.state === 'queued').length,
      unread: list.reduce((n, i) => n + (c.unreadThread(i.key) ? 1 : 0) + c.threadsUnread(i), 0),
      approvals: (c.state().approvals || []).filter(a => keys.has(a.thread) || keys.has('bot:' + a.bot_id)).length
    };
  }
  function badges(n, current) {
    return [current ? {kind: 'current', text: 'Current'} : null, n.working ? {kind: 'working', text: n.working + ' working'} : null, n.waiting ? {kind: 'waiting', text: n.waiting + ' waiting'} : null,
      n.queued ? {kind: 'queued', text: n.queued + ' queued'} : null, n.approvals ? {kind: 'approval', text: n.approvals + (n.approvals === 1 ? ' approval' : ' approvals')} : null,
      n.unread ? {kind: 'unread', text: n.unread + ' unread'} : null].filter(Boolean);
  }
  // Inside its project an agent needs no project in its name: "Automation Engineer" instead of "Garden Automation Engineer".
  const shortName = (name, p) => name.toLowerCase().startsWith(p.name.toLowerCase() + ' ') ? name.slice(p.name.length + 1) : name;
  function row(item, p, context) {
    const key = c.threadKey(), unread = c.unreadThread(item.key), isLead = item.key === 'bot:' + p.orchestrator_bot_id;
    return `<button class="side-item ${item.depth ? 'subagent' : ''} ${key === item.key ? 'active' : ''} ${unread ? 'unread' : ''} ${context ? 'search-context' : ''} ${isLead ? 'project-lead' : ''}" style="--worker-depth:${Math.min(item.depth, 4)}" data-open="${item.key}" data-key="${item.key}" data-order-parent="${item.parent && item.parentKnown ? item.parent : ''}" data-depth="${item.depth}" ${isLead ? 'data-no-drag' : ''} ${key === item.key ? 'aria-current="page"' : ''} ${unread ? `aria-label="${esc(item.name)}, unread update"` : ''}>
      <span class="av-wrap">${item.pic ? item.pic(30) : item.av}${item.state !== 'idle' ? `<span class="dot ${esc(item.state)}"></span>` : ''}</span>
      <span class="meta"><span class="row1"><span class="name" title="${esc(item.name)}">${esc(shortName(item.name, p))}</span>${unread ? '<span class="side-unread-dot" aria-hidden="true"></span>' : ''}<span class="time">${item.last ? c.stamp(item.last.at) : ''}</span></span><span class="sub">${isLead && !/orchestrator$/i.test(item.name) ? '<span class="project-lead-badge">Orchestrator</span> ' : ''}${esc(item.last ? (item.last.author === 'user' ? 'You: ' : '') + item.last.text : item.fallback || 'Say hi')}</span></span>
    </button>`;
  }
  function folder(p, items, archived) {
    const query = c.query(), members = items.filter(i => i.project === p.id), leadKey = 'bot:' + p.orchestrator_bot_id;
    const ordered = [...members.filter(i => i.key === leadKey), ...members.filter(i => i.key !== leadKey)];
    const known = new Set(ordered.map(i => i.key));
    const withKnown = ordered.map(i => ({...i, parentKnown: !!(i.parent && known.has(i.parent))}));
    const nameMatch = !!query && p.name.toLowerCase().includes(query);
    const matches = query ? withKnown.filter(i => nameMatch || i.name.toLowerCase().includes(query)) : withKnown;
    if (query && !matches.length && !c.projectRows(p)) return '';
    const visibleKeys = new Set(matches.map(i => i.key));
    if (query) for (const m of matches) { let parent = m.parent; const seen = new Set(); while (parent && known.has(parent) && !seen.has(parent)) { seen.add(parent); visibleKeys.add(parent); parent = withKnown.find(i => i.key === parent)?.parent; } }
    const rows = hierarchyRows(withKnown).filter(i => !query || visibleKeys.has(i.key));
    const expanded = archived ? (!!query || c.revealed.has(expandedKey(p.id)) || c.prefs().collapsed[expandedKey(p.id)] === false) : isExpanded(p);
    const n = counts(members), current = c.projectOf(c.threadKey()) === p.id, bs = badges(n, current), bodyId = 'side-project-' + p.id;
    const label = `${p.name}, ${members.length} ${members.length === 1 ? 'agent' : 'agents'}${bs.length ? ', ' + bs.map(b => b.text).join(', ') : ''}`;
    return `<section class="side-display-group side-project ${expanded ? 'expanded' : 'collapsed'}" ${archived ? 'data-project-archived' : 'data-project'}="${p.id}" data-display-section="project:${p.id}" style="--project-color:${esc(colorOf(p))}">
      <div class="side-project-head">
        <button type="button" class="side-project-chevron" data-project-toggle="${p.id}" aria-expanded="${expanded}" aria-controls="${bodyId}" aria-label="${expanded ? 'Collapse' : 'Expand'} ${esc(p.name)}, ${members.length} agents" ${query ? 'aria-disabled="true"' : ''}>${c.ICON.chevron}</button>
        <button type="button" class="side-project-open" data-open-project="${p.id}" ${c.openPage() === p.id ? 'aria-current="page"' : ''} aria-label="Open the project ${esc(label)}" title="Open ${esc(p.name)}">
          <span class="side-project-dot" aria-hidden="true"></span><span class="side-project-name">${esc(p.name)}</span><span class="side-group-count" aria-hidden="true">${members.length}</span>
          ${bs.length ? `<span class="side-group-badges" aria-hidden="true">${bs.map(b => `<span class="side-group-badge side-badge-${b.kind}" data-project-badge="${b.kind}">${esc(b.text)}</span>`).join('')}</span>` : ''}
        </button>
        <button type="button" class="side-project-more" data-project-menu="${p.id}" aria-haspopup="menu" aria-label="Actions for project ${esc(p.name)}" title="Project actions">${DOTS}</button>
      </div>
      <div class="side-group-members" id="${bodyId}" data-project-body="${p.id}" ${expanded ? '' : 'hidden'}><div class="side-project-threads" role="group" aria-label="Threads of ${esc(p.name)}">${c.projectRows(p)}</div>
        ${rows.length ? `<button type="button" class="side-team-head" data-project-team="${p.id}" aria-expanded="${teamOpen(p, members)}" aria-controls="side-team-${p.id}" ${query ? 'aria-disabled="true"' : ''}>${c.ICON.chevron}<span>Team</span><span class="side-group-count" aria-hidden="true">${members.length}</span></button>
        <div id="side-team-${p.id}" data-project-team-body="${p.id}" ${teamOpen(p, members) ? '' : 'hidden'}>${rows.map(i => row(i, p, query && !matches.some(m => m.key === i.key))).join('')}</div>` : ''}</div>
    </section>`;
  }
  function compose(agentSections, roomSections, items) {
    const query = c.query(), all = projects();
    const live = all.filter(p => !p.archived_at), archived = all.filter(p => p.archived_at);
    const liveHtml = live.map(p => folder(p, items, false)).join(''), archivedHtml = archived.map(p => folder(p, items, true)).join('');
    const archivedOpen = !!query || c.revealed.has('archived') || c.prefs().collapsed.archived === false;
    const head = `<div class="side-projects-head"><span>Projects</span><button type="button" class="side-projects-add" data-act="new-project" aria-label="New project" title="New project">${c.ICON.plus}</button></div>`;
    const projectsHtml = (liveHtml || archivedHtml || !query) ? `<section class="side-projects" aria-label="Projects">${head}${liveHtml || (query ? '' : '<div class="side-empty">All projects are archived.</div>')}
      ${archivedHtml ? `<div class="side-archived"><button type="button" class="side-unassigned-head" data-archived-toggle aria-expanded="${archivedOpen}" aria-controls="side-archived-body" ${query ? 'aria-disabled="true"' : ''}><span class="side-group-label">${c.ICON.chevron}<span>Archived</span><span class="side-group-count" aria-hidden="true">${archived.length}</span></span></button><div id="side-archived-body" ${archivedOpen ? '' : 'hidden'}>${archivedHtml}</div></div>` : ''}</section>` : '';
    const unassigned = items.filter(i => !i.project && !i.rootCandidate && (i.agent || i.key.startsWith('bot:')));
    const open = !!query || c.revealed.has('unassigned') || c.prefs().collapsed.unassigned !== true;
    const wrapper = agentSections ? `<section class="side-unassigned" data-unassigned>
      <button type="button" class="side-unassigned-head" data-unassigned-toggle data-unassigned-drop aria-expanded="${open}" aria-controls="side-unassigned-body" aria-label="Unassigned agents, ${unassigned.length} agents. Agents not in any project." ${query ? 'aria-disabled="true"' : ''}><span class="side-group-label">${c.ICON.chevron}<span>Unassigned agents</span><span class="side-group-count" aria-hidden="true">${unassigned.length}</span></span></button>
      <div id="side-unassigned-body" ${open ? '' : 'hidden'}>${agentSections}</div></section>` : '';
    return projectsHtml + wrapper + roomSections;
  }

  // ----- header context -----
  function headInfo(b) {
    if (!b?.project_id) return null;
    const p = find(b.project_id);
    if (!p) return null;
    return {project: p, crumb: p.name};
  }
  function headTitle(b, nameHtml) {
    const info = headInfo(b);
    if (!info) return nameHtml;
    return `<span class="title-stack">${info.crumb ? `<span class="title-crumb" data-open-project="${info.project.id}" title="Open the project">${esc(info.crumb)} <span aria-hidden="true">›</span></span>` : ''}${nameHtml}${info.sub ? `<span class="title-sub">${esc(info.sub)}</span>` : ''}</span>`;
  }

  // ----- membership actions -----
  async function run(work, done) {
    try { await work(); await c.refreshState(); if (done) done(); } catch (error) { c.toast(error.message); await c.refreshState().catch(() => {}); }
  }
  const addTo = (projectId, ids) => c.api(`/api/projects/${projectId}/members`, {method: 'POST', body: {bot_ids: ids}});
  const removeFrom = (projectId, id) => c.api(`/api/projects/${projectId}/members/${id}`, {method: 'DELETE'});
  // Move agents into a project (or out, with projectId null); leaving the previous project first.
  async function moveAgents(ids, projectId) {
    for (const id of ids) { const b = c.bot(id); if (b?.project_id && b.project_id !== projectId) await removeFrom(b.project_id, id); }
    if (projectId !== null) { const fresh = ids.filter(id => c.bot(id)?.project_id !== projectId); if (fresh.length) await addTo(projectId, fresh); }
  }
  function moveMenu(botId, anchor) {
    const b = c.bot(botId);
    if (!b || c.isRoot(b) || find(b.project_id)?.orchestrator_bot_id === b.id) return false;
    const items = projects().filter(p => !p.archived_at && p.id !== b.project_id).map(p => ['project-move:' + botId + ':' + p.id, 'Move to ' + p.name, FOLDER]);
    if (b.project_id) items.push(['project-move:' + botId + ':none', 'Remove from project (unassigned)', c.ICON.close]);
    if (!items.length) return false;
    c.popover(anchor, items);
    document.querySelector('.popover button')?.focus();
    return true;
  }
  function openProjectMenu(anchor, id) {
    const p = find(id);
    if (!p) return;
    c.popover(anchor, [['project-open:' + p.id, 'Open project', FOLDER], ['project-thread:' + p.id, 'New thread in this project', c.ICON.plus], ['project-settings:' + p.id, 'Project settings', c.ICON.gear], ['project-new-agent:' + p.id, 'New agent in this project', c.ICON.plus]]);
    document.querySelector('.popover button')?.focus();
  }
  // Handles toggles and popover actions; returns true when the click was consumed.
  function click(t, event) {
    const prefs = c.prefs();
    if (t.hasAttribute('data-project-toggle')) {
      if (c.query()) return true;
      const key = expandedKey(t.dataset.projectToggle);
      prefs.collapsed[key] = t.getAttribute('aria-expanded') === 'true'; c.revealed.delete(key); c.savePrefs(); c.renderSide();
      document.querySelector(`[data-project-toggle="${t.dataset.projectToggle}"]`)?.focus({preventScroll: true}); return true;
    }
    if (t.hasAttribute('data-project-team')) {
      if (c.query()) return true;
      prefs.collapsed[teamKey(t.dataset.projectTeam)] = t.getAttribute('aria-expanded') === 'true'; c.savePrefs(); c.renderSide();
      document.querySelector(`[data-project-team="${t.dataset.projectTeam}"]`)?.focus({preventScroll: true}); return true;
    }
    if (t.dataset.openProject) { c.openProject(Number(t.dataset.openProject)); return true; }
    if (t.hasAttribute('data-unassigned-toggle') || t.hasAttribute('data-archived-toggle')) {
      if (c.query()) return true;
      const key = t.hasAttribute('data-archived-toggle') ? 'archived' : 'unassigned', isOpen = t.getAttribute('aria-expanded') === 'true';
      prefs.collapsed[key] = key === 'archived' ? !isOpen ? false : true : isOpen; c.revealed.delete(key); c.savePrefs(); c.renderSide();
      document.querySelector(`[data-${key}-toggle]`)?.focus({preventScroll: true}); return true;
    }
    if (t.hasAttribute('data-project-menu')) { event.stopPropagation(); openProjectMenu(t, t.dataset.projectMenu); return true; }
    return false;
  }
  function action(act) {
    if (act === 'new-project') { projectModal(null); return true; }
    const [name, a, b] = String(act).split(':');
    if (name === 'project-open') { c.openProject(Number(a)); return true; }
    if (name === 'project-thread') { const p = find(a); if (p) c.newThread(c.bot(p.orchestrator_bot_id)); return true; }
    if (name === 'project-settings') { projectModal(find(a)); return true; }
    if (name === 'project-new-agent') { c.botModal(null, {projectId: Number(a)}); return true; }
    if (name === 'project-move') { const id = Number(a), target = b === 'none' ? null : Number(b); run(() => moveAgents([id], target), () => { if (target !== null) c.revealed.add(expandedKey(target)); c.renderSide(); }); return true; }
    return false;
  }

  // ----- agent settings: Project select -----
  function botField(b, isNew, preset) {
    const current = b.project_id ?? preset ?? null, p = find(current), leads = p && p.orchestrator_bot_id === b.id, root = c.isRoot(b);
    const options = projects().filter(x => !x.archived_at || x.id === current).map(x => `<option value="${x.id}" ${current === x.id ? 'selected' : ''}>${esc(x.name)}${x.archived_at ? ' (archived)' : ''}</option>`).join('');
    const hint = root ? 'The main Orchestrator stays above all projects.' : leads ? 'This agent leads the project. Change the orchestrator or delete the project in Project settings.' : 'Adding an agent to a project makes the Project Orchestrator its parent unless its parent is already in the project. Settings, memory, history and model order stay as they are.';
    return `<label class="field">Project<select id="f-project" ${root || leads ? 'disabled' : ''}><option value="">None (unassigned)</option>${options}</select><span class="hint">${esc(hint)}</span></label>`;
  }
  function botValue(el) {
    const select = el.querySelector('#f-project');
    return select && !select.disabled ? {project_id: select.value ? Number(select.value) : null} : {};
  }

  // ----- project form -----
  function projectModal(project) {
    const isNew = !project, state = c.state();
    let color = project ? colorOf(project) : PROJECT_COLORS[projects().length % PROJECT_COLORS.length];
    const taken = new Set(projects().map(p => p.orchestrator_bot_id));
    const coordinators = state.bots.filter(b => b.template === 'orchestrator' && !c.isRoot(b) && !taken.has(b.id) && !b.project_id);
    const free = state.bots.filter(b => !b.project_id && !c.isRoot(b));
    const groups = c.DISPLAY_GROUPS.map(g => ({g, list: free.filter(b => (b.display_group ?? '') === g.id)})).filter(x => x.list.length);
    const leadBot = project ? lead(project) : null;
    const el = c.modal(`
      <div class="modal-head"><h2>${isNew ? 'New project' : 'Project settings'}</h2><button class="icon-btn" data-close aria-label="Close">${c.ICON.close}</button></div>
      <form id="pf" novalidate>
      <label class="field">Name<input id="pf-name" value="${esc(project?.name || '')}" maxlength="80" placeholder="e.g. Marketing site" required></label>
      <label class="field">Brief<textarea id="pf-brief" rows="4" maxlength="4000" placeholder="What this project is for. Every agent in it sees this.">${esc(project?.brief || '')}</textarea></label>
      <label class="field">Folder<input id="pf-dir" value="${esc(project?.working_dir || '')}" placeholder="C:\\Projects\\Site" autocomplete="off" spellcheck="false"><span class="hint">The tasks of this project work here. ${isNew ? 'Leave it empty and Nimbus makes a new folder.' : 'Tasks that already run keep the folder they began in.'}</span></label>
      <div class="field"><span id="pf-color-label">Colour</span><div class="swatches" role="group" aria-labelledby="pf-color-label">${PROJECT_COLORS.map(x => `<button type="button" class="swatch" data-pcolor="${x}" style="background:${x}" aria-pressed="${x === color}" aria-label="Colour ${x}"></button>`).join('')}</div></div>
      ${isNew ? `<div class="field"><span>Team</span><span class="pf-static">Orchestrator, Builder, QA Engineer and Automation Engineer</span><span class="hint">Made for this project, with a memory of their own. The Orchestrator can add more specialised agents, and so can you.</span></div>
      <details class="pf-more"><summary>More choices</summary><fieldset class="field pf-lead"><legend>Orchestrator</legend>
        <label class="pf-radio"><input type="radio" name="pf-lead" value="new" checked> <span>Create a new Orchestrator <small>named after the project, reporting to the main Orchestrator</small></span></label>
        <label class="pf-radio"><input type="radio" name="pf-lead" value="existing" ${coordinators.length ? '' : 'disabled'}> <span>Use an existing coordinator${coordinators.length ? '' : ' <small>(none available)</small>'}</span></label>
        <select id="pf-lead-existing" aria-label="Existing coordinator" ${coordinators.length ? '' : 'disabled'} hidden>${coordinators.map(b => `<option value="${b.id}">${esc(b.name)}</option>`).join('')}</select></fieldset>
      <fieldset class="field pf-members"><legend>Include unassigned agents</legend>${groups.length ? groups.map(({g, list}) => `<div class="pf-group"><b>${esc(g.label)}</b>${list.map(b => `<label class="pf-check"><input type="checkbox" data-member="${b.id}"> <span>${esc(b.name)}${b.role ? `<small>${esc(b.role)}</small>` : ''}</span></label>`).join('')}</div>`).join('') : '<span class="hint">Every agent is already in a project.</span>'}
        <span class="hint">Agents whose parent is outside the project will report to the Project Orchestrator. Nothing else about them changes. A Builder, QA or Automation Engineer you choose here takes that place in the team.</span></fieldset></details>`
      : `<div class="field"><span>Orchestrator</span><span class="pf-static">${esc(leadBot?.name || 'Unknown')}</span><span class="hint">${project.member_ids.length} agents are in this project; drag agents in and out in the sidebar or use each agent's settings.</span></div>`}
      <div class="pf-error" id="pf-error" role="alert" hidden></div>
      <div class="pf-confirm" id="pf-confirm" hidden>
        <p><b>Delete “${esc(project?.name || '')}”?</b> Its folder and files stay in any case.</p>
        <label class="pf-radio"><input type="radio" name="pf-del" value="keep" checked> <span>Keep the ${project ? project.member_ids.length : 0} agents <small>with their chats, threads and memory; they stand under Unassigned agents</small></span></label>
        <label class="pf-radio"><input type="radio" name="pf-del" value="team"> <span>Delete the team too <small>${project ? project.member_ids.map(x => esc(c.bot(x)?.name || '')).filter(Boolean).join(', ') : ''}, with all their chats and threads. This cannot be undone.</small></span></label>
        <div class="modal-foot"><button type="button" class="btn" id="pf-del-cancel">Keep project</button><button type="button" class="btn danger" id="pf-del-go">Delete project</button></div>
      </div>
      <div class="modal-foot" id="pf-foot">
        ${isNew ? '' : `<button type="button" class="btn danger left" id="pf-delete">Delete…</button><button type="button" class="btn" id="pf-archive">${project.archived_at ? 'Restore' : 'Archive'}</button>`}
        <button type="button" class="btn" data-close>Cancel</button><button type="submit" class="btn primary" id="pf-save">${isNew ? 'Create project' : 'Save'}</button>
      </div></form>`, {wide: true});
    const error = text => { const box = el.querySelector('#pf-error'); box.textContent = text; box.hidden = !text; if (text) box.scrollIntoView({block: 'nearest'}); };
    const val = id => el.querySelector(id).value;
    for (const radio of el.querySelectorAll('[name="pf-lead"]')) radio.addEventListener('change', () => { el.querySelector('#pf-lead-existing').hidden = el.querySelector('[name="pf-lead"]:checked').value !== 'existing'; });
    el.addEventListener('click', async event => {
      const sw = event.target.closest('[data-pcolor]');
      if (sw) { color = sw.dataset.pcolor; el.querySelectorAll('[data-pcolor]').forEach(x => x.setAttribute('aria-pressed', x === sw)); return; }
      if (event.target.closest('[data-close]')) return c.closeModal();
      if (event.target.id === 'pf-delete') { el.querySelector('#pf-confirm').hidden = false; el.querySelector('#pf-foot').hidden = true; el.querySelector('#pf-del-cancel').focus(); return; }
      if (event.target.id === 'pf-del-cancel') { el.querySelector('#pf-confirm').hidden = true; el.querySelector('#pf-foot').hidden = false; return; }
      if (event.target.id === 'pf-del-go') {
        try { await c.api('/api/projects/' + project.id, {method: 'DELETE', body: {delete_team: el.querySelector('[name="pf-del"]:checked').value === 'team'}}); c.closeModal(); if (c.openPage() === project.id) c.openHome(); await c.refreshState(); c.renderMain(); c.toast('Project deleted'); }
        catch (err) { error(err.message); }
        return;
      }
      if (event.target.id === 'pf-archive') {
        try { await c.api('/api/projects/' + project.id, {method: 'PATCH', body: {archived: !project.archived_at}}); c.closeModal(); await c.refreshState(); if (c.openPage() === project.id) c.renderMain(); }
        catch (err) { error(err.message); }
      }
    });
    el.querySelector('#pf').addEventListener('submit', async event => {
      event.preventDefault(); error('');
      const name = val('#pf-name').trim();
      if (!name) { error('Give the project a name'); el.querySelector('#pf-name').focus(); return; }
      const body = {name, brief: val('#pf-brief'), working_dir: val('#pf-dir').trim() || null, color};
      try {
        if (isNew) {
          body.orchestrator = el.querySelector('[name="pf-lead"]:checked').value === 'existing' ? Number(val('#pf-lead-existing')) : 'new';
          body.member_ids = [...el.querySelectorAll('[data-member]:checked')].map(x => Number(x.dataset.member));
          if (!body.working_dir) delete body.working_dir;
          const made = await c.api('/api/projects', {method: 'POST', body});
          c.closeModal(); c.revealed.add(expandedKey(made.id)); await c.refreshState(); c.openProject(made.id);
        } else {
          await c.api('/api/projects/' + project.id, {method: 'PATCH', body}); c.closeModal(); await c.refreshState(); if (c.openPage() === project.id) c.renderMain();
        }
      } catch (err) { error(err.message); }
    });
  }

  return {colorOf, visible, compose, headInfo, headTitle, click, action, moveMenu, moveAgents, botField, botValue, projectModal, find, run, expandedKey};
}
