// The page of a project: a box to start a thread, what needs the owner, its threads, its team, the notes all threads
// share, and what lies in its folder. Built like Home (home.js) and drawn the same way.
// c: {S, api, esc, $, ICON, avatar, bot, md, plain, describeTool, stamp, timeAgo, popover, closePopover, modal, closeModal, toast,
//     refreshState, openThread, start, find, colorOf, chats, dot, view, menu}
import {questionPresentation} from './question-card.js';

const FEW = 8;
export const fileSize = n => n >= 1048576 ? (n / 1048576).toFixed(n >= 10485760 ? 0 : 1) + ' MB' : n >= 1024 ? Math.round(n / 1024) + ' KB' : n + ' B';
const PICTURE = /\.(png|jpe?g|gif|webp|avif|svg)$/i, WORDS = /\.(md|txt|log|json|jsonl|js|mjs|cjs|ts|tsx|jsx|css|html?|xml|ya?ml|toml|ini|cfg|csv|tsv|py|ps1|sh|bat|cmd|sql|c|cc|cpp|h|hpp|rs|go|java|kt|rb|php|lua)$/i, MOST_WORDS = 400000;

export function createProjectPage(c) {
  const {S, esc, $, ICON} = c;
  let id = null, draft = '', who = null, questions = [], notes = null, files = null, loadedAt = 0, loading = null, sending = false, drawn = '';
  const open = {threads: false, archived: false, files: false};
  const project = () => c.find(id), team = p => S.data.bots.filter(b => b.project_id === p.id).sort((a, b) => (b.id === p.orchestrator_bot_id) - (a.id === p.orchestrator_bot_id) || a.id - b.id);
  const asked = p => team(p).find(b => b.id === who) || c.bot(p.orchestrator_bot_id);

  const card = (title, body, cls = '', right = '') => `<section class="home-card ${cls}"><h3>${title}${right}</h3>${body}</section>`;
  const more = (what, text) => `<button type="button" class="link pp-more" data-pp-more="${what}">${text}</button>`;
  const row = (key, picture, title, text, right = '') => `<button type="button" class="home-row" data-open="${esc(key)}">${picture}<span class="hr-meta"><b>${esc(title)}</b><small>${esc(text)}</small></span>${right}</button>`;
  const when = text => `<span class="hr-when">${esc(text)}</span>`;

  function needsYou(p) {
    const mine = new Set(team(p).map(b => b.id));
    const waiting = questions.filter(q => q.thread && mine.has(q.coordinatorBotId)).map(q => { const about = questionPresentation(q.questions?.[0] || {}); return row(q.thread, c.avatar(c.bot(q.coordinatorBotId), 30), about.title && about.title !== 'A question about this task' ? about.title : c.bot(q.coordinatorBotId)?.name || 'A question', about.prompt || about.context || 'Open the chat to answer', '<span class="hr-tag">Question</span>'); })
      .concat(S.data.approvals.filter(a => mine.has(a.bot_id)).map(a => row(a.thread, c.avatar(c.bot(a.bot_id), 30), c.bot(a.bot_id)?.name || 'Agent', c.describeTool(a.tool, a.input), `<span class="hr-tag">Approval</span>${when(c.timeAgo(a.created_at))}`)));
    return waiting.length ? card(`${ICON.lock} Needs you`, waiting.join(''), 'urgent wide') : '';
  }
  function threads(p) {
    const list = c.chats(p), old = c.chats(p, {archived: true}), shown = open.threads ? list : list.slice(0, FEW);
    const line = t => row(t.key, c.avatar(c.bot(t.botId), 30), t.name, (t.botId === p.orchestrator_bot_id ? '' : (c.bot(t.botId)?.name || '') + ' · ') + (t.last ? (t.last.author === 'user' ? 'You: ' : '') + c.plain(t.last.text) : 'Nothing said yet'), `${c.dot(t.key)}${t.unread ? '<span class="side-unread-dot" aria-label="New"></span>' : ''}${t.last ? when(c.stamp(t.last.at)) : ''}`);
    return card('Threads', shown.map(line).join('') + (list.length > shown.length ? more('threads', `Show all ${list.length}`) : '') + (old.length ? more('archived', open.archived ? 'Hide archived threads' : `Archived threads (${old.length})`) + (open.archived ? old.map(line).join('') : '') : ''), 'wide pp-threads');
  }
  function people(p) {
    const line = b => row('bot:' + b.id, c.avatar(b, 30), b.name, b.status?.state && b.status.state !== 'idle' ? b.status.label : b.role || '', `${b.added_by ? `<span class="hr-tag quiet" title="${esc(b.added_reason || '')}">Added</span>` : ''}${b.status?.state && b.status.state !== 'idle' ? `<span class="dot ${esc(b.status.state)}"></span>` : ''}`);
    return card('Team', team(p).map(line).join(''), 'pp-team', p.archived_at ? '' : `<button type="button" class="btn small" data-act="project-new-agent:${p.id}">${ICON.plus} Add agent</button>`);
  }
  function noted() {
    const text = notes?.text?.trim();
    return card('Notes', notes?.error ? `<p class="home-none">The notes could not be read: ${esc(notes.error)}</p>` : !notes ? '<p class="home-none">Reading…</p>' : text ? `<div class="md pp-notes">${c.md(text)}</div>` : '<p class="home-none">Nothing yet. What stands here is known in every thread of this project. The Orchestrator keeps it up to date, and you can write here too.</p>', 'pp-noted', notes && !notes.error ? `<button type="button" class="btn small" data-pp-notes>${text ? 'Edit' : 'Write'}</button>` : '');
  }
  function lying(p) {
    const list = files?.files || [], shown = open.files ? list : list.slice(0, FEW);
    const line = f => { const at = f.path.lastIndexOf('/'); return `<button type="button" class="home-row pp-file" data-pp-file="${esc(f.path)}">${ICON.doc}<span class="hr-meta"><b>${esc(f.name)}</b><small>${esc(at > 0 ? f.path.slice(0, at) + ' · ' : '')}${fileSize(f.size)}</small></span>${when(c.stamp(f.mtime))}</button>`; };
    const body = files?.error ? `<p class="home-none">The folder could not be read: ${esc(files.error)}</p>` : !files ? '<p class="home-none">Reading…</p>' : files.missing ? '<p class="home-none">The folder of this project is not there. Choose another one in the project settings.</p>'
      : list.length ? shown.map(line).join('') + (list.length > shown.length ? more('files', `Show ${list.length === files.total ? 'all' : 'the newest'} ${list.length}`) : '') + (files.partly ? '<p class="home-none">This folder is very large; only a part of it was looked through.</p>' : '') : '<p class="home-none">The folder is still empty.</p>';
    return card('Files', (p.working_dir ? `<code class="pp-folder" data-copy-path title="Copy the path">${esc(p.working_dir)}</code>` : '') + body, 'pp-files');
  }
  const live = p => `${p.archived_at ? `<div class="pp-archived" role="note"><span>This project is archived.</span><button type="button" class="btn small" data-pp-restore>Restore</button></div>` : ''}<div class="home-grid">${needsYou(p)}${threads(p)}${people(p)}${noted()}${lying(p)}</div>`;
  function summary(p) {
    const list = c.chats(p), n = team(p).filter(b => ['working', 'running', 'routing'].includes(b.status?.state)).length, fresh = list.filter(t => t.unread).length;
    return [`${list.length} ${list.length === 1 ? 'thread' : 'threads'}`, n ? `${n} working` : '', fresh ? `${fresh} unread` : ''].filter(Boolean).join(' · ');
  }
  const picker = b => `${c.avatar(b, 24)}<span>${esc(b.name)}</span>${ICON.chevron}`;

  function html() {
    const p = project(), b = asked(p), title = `<span class="side-project-dot" style="--project-color:${esc(c.colorOf(p))}" aria-hidden="true"></span>`;
    return `<header class="head"><button class="icon-btn menu-btn" data-act="menu" aria-label="Menu">${ICON.menu}</button>${title}<b class="home-title">${esc(p.name)}</b>
        <div class="actions"><button type="button" class="icon-btn" data-project-menu="${p.id}" aria-haspopup="menu" title="Project" aria-label="Actions for this project">${ICON.dots}</button><button class="icon-btn" data-act="panel" title="Activity" aria-label="Activity">${ICON.bell}${S.data.approvals.length ? `<i class="count hot">${S.data.approvals.length}</i>` : ''}</button></div></header>
      <div class="thread home" id="project-page" data-project-page="${p.id}"><div class="home-inner">
        <div class="home-welcome"><h1 class="home-hi">${title}${esc(p.name)}</h1><p class="pp-brief">${p.brief ? esc(p.brief) : `<button type="button" class="link" data-act="project-settings:${p.id}">Say what this project is for</button>`}</p><p class="home-sub" id="pp-sub" role="status">${summary(p)}</p>
          ${p.archived_at || !b ? '' : `<form class="home-ask" id="pp-ask" autocomplete="off"><button type="button" class="home-pick" data-pp-who aria-haspopup="menu" aria-label="Who to ask: ${esc(b.name)}">${picker(b)}</button>
            <label for="pp-q" class="sr">First message of the new thread</label><textarea id="pp-q" rows="1" placeholder="Start a thread in ${esc(p.name)}…">${esc(draft)}</textarea><button class="btn primary" type="submit">Start</button></form>`}</div>
        <div id="pp-live">${drawn = live(p)}</div>
      </div></div>`;
  }
  function update() {
    const box = $('#pp-live'), p = project(); if (!box || !p) return;
    const next = live(p);
    if (next !== drawn) {
      const at = box.contains(document.activeElement) ? document.activeElement : null, same = at && [...at.attributes].find(a => /^data-(open|pp-)/.test(a.name));
      drawn = next; box.innerHTML = next; box.classList.add('settled');
      if (same) [...box.querySelectorAll(`[${same.name}]`)].find(el => el.getAttribute(same.name) === same.value)?.focus({preventScroll: true});
    }
    const sub = $('#pp-sub'), line = summary(p); if (sub && sub.textContent !== line) sub.textContent = line;
  }
  function load({force = false} = {}) {
    if (loading) return loading;
    if (!force && Date.now() - loadedAt < 15000) return Promise.resolve();
    loadedAt = Date.now(); const of = id;
    const read = (path, put) => c.api(`/api/projects/${of}/${path}`).then(v => { if (of === id) put(v); }, error => { if (of === id) put({error: error.message}); }).then(() => { if (of === id) update(); });
    return loading = Promise.all([c.api('/api/questions').then(list => { questions = Array.isArray(list) ? list : []; update(); }, () => {}), read('notes', v => { notes = v; }), read('files', v => { files = v; })]).finally(() => { loading = null; if (of !== id) load({force: true}); });
  }
  function show(next) { if (next !== id) { id = next; who = null; draft = ''; notes = files = null; Object.assign(open, {threads: false, archived: false, files: false}); } }
  function shown() { const area = $('#pp-q'); if (area) c.start(area); load({force: true}); }

  function pickWho(anchor) {
    const p = project(); c.popover(anchor, []); const pop = document.querySelector('.popover'); pop.classList.add('home-agents');
    pop.innerHTML = team(p).map(b => `<button type="button" data-pp-ask="${b.id}">${c.avatar(b, 24)}<span>${esc(b.name)}</span></button>`).join('');
    const r = anchor.getBoundingClientRect(); pop.style.maxHeight = Math.max(200, innerHeight - r.bottom - 16) + 'px'; pop.style.top = r.bottom + 6 + 'px'; pop.style.left = Math.max(8, Math.min(r.left, innerWidth - pop.offsetWidth - 8)) + 'px';
    pop.querySelector('button')?.focus();
  }
  function editNotes() {
    const was = notes.text, el = c.modal(`<div class="modal-head"><h2>Notes of ${esc(project().name)}</h2><button class="icon-btn" data-close aria-label="Close">${ICON.close}</button></div>
      <p class="muted">Every new thread of this project begins with the first ${notes.max.toLocaleString()} characters of these notes.</p>
      <form id="pp-edit"><label class="field"><span class="sr">Notes</span><textarea id="pp-text" rows="16" spellcheck="true">${esc(was)}</textarea></label><p class="pf-error" role="alert" hidden></p><div class="modal-foot"><span class="muted" id="pp-count"></span><button type="button" class="btn" data-close>Cancel</button><button class="btn primary" type="submit">Save</button></div></form>`, {wide: true, sticky: true});
    const area = el.querySelector('#pp-text'), count = () => { el.querySelector('#pp-count').textContent = `${area.value.length.toLocaleString()} characters`; }; area.addEventListener('input', count); count();
    el.addEventListener('click', e => { if (e.target.closest('[data-close]')) c.closeModal(); });
    let known = was; el.querySelector('form').addEventListener('submit', async e => {
      e.preventDefault(); const box = el.querySelector('.pf-error');
      try { notes = {...notes, ...await c.api(`/api/projects/${id}/notes`, {method: 'PUT', body: {text: area.value, was: known}})}; c.closeModal(); update(); c.toast('Notes saved'); }
      catch (error) { const now = /meantime/.test(error.message) ? await c.api(`/api/projects/${id}/notes`).catch(() => null) : null; if (now) known = now.text; box.hidden = false; box.textContent = now ? 'The Orchestrator changed the notes while you were writing. Save again to replace its version with yours, or cancel to see it.' : error.message; }
    });
  }
  // Pictures and texts open here; everything else is saved.
  async function openFile(name) {
    const url = `/api/projects/${id}/file?path=${encodeURIComponent(name)}`, f = files?.files.find(x => x.path === name), save = () => { const a = document.createElement('a'); a.href = url; a.download = name.split('/').at(-1); document.body.append(a); a.click(); a.remove(); };
    const picture = PICTURE.test(name) && f?.size < 3e7, words = WORDS.test(name) && f?.size <= MOST_WORDS; if (!picture && !words) return save();
    let blob; try { const r = await fetch(url); if (!r.ok) throw new Error('This file is not there any more'); blob = await r.blob(); } catch (error) { return c.toast(error.message); }
    const type = {svg: 'image/svg+xml', jpg: 'image/jpeg'}[name.split('.').at(-1).toLowerCase()] || 'image/' + name.split('.').at(-1).toLowerCase(), src = picture ? URL.createObjectURL(new Blob([blob], {type})) : '', text = picture ? '' : await blob.text();
    const el = c.modal(`<div class="modal-head"><h2>${esc(name.split('/').at(-1))}</h2><button class="icon-btn" data-close aria-label="Close">${ICON.close}</button></div><p class="muted">${esc(name)} · ${fileSize(f.size)}</p>
      ${picture ? `<img class="pp-picture" src="${src}" alt="${esc(name)}">` : /\.md$/i.test(name) ? `<div class="md pp-text">${c.md(text)}</div>` : `<pre class="pp-text">${esc(text)}</pre>`}<div class="modal-foot"><button type="button" class="btn primary" data-pp-save>Download</button></div>`, {wide: true});
    el.addEventListener('click', e => { if (e.target.closest('[data-pp-save]')) return save(); if (e.target.closest('[data-close]')) c.closeModal(); });
    if (src) setTimeout(() => URL.revokeObjectURL(src), 60000);
  }

  document.addEventListener('click', async e => {
    const t = e.target.closest?.('[data-pp-who],[data-pp-ask],[data-pp-more],[data-pp-notes],[data-pp-file],[data-pp-restore]'); if (!t) return;
    if (t.hasAttribute('data-pp-who')) return setTimeout(() => pickWho(t)); // after the click that closes open menus
    if (t.dataset.ppAsk) { who = Number(t.dataset.ppAsk); c.closePopover(); const pick = $('[data-pp-who]'), b = c.bot(who); pick.innerHTML = picker(b); pick.setAttribute('aria-label', 'Who to ask: ' + b.name); return $('#pp-q').focus(); }
    if (t.dataset.ppMore) { open[t.dataset.ppMore] = !open[t.dataset.ppMore]; return update(); }
    if (t.hasAttribute('data-pp-notes')) return editNotes();
    if (t.dataset.ppFile) return openFile(t.dataset.ppFile);
    if (t.hasAttribute('data-pp-restore')) { try { await c.api('/api/projects/' + id, {method: 'PATCH', body: {archived: false}}); await c.refreshState(); c.view(id); } catch (error) { c.toast(error.message); } }
  });
  document.addEventListener('input', e => { if (e.target.id === 'pp-q') draft = e.target.value; });
  document.addEventListener('submit', async e => {
    if (e.target.id !== 'pp-ask') return; e.preventDefault();
    const area = $('#pp-q'), text = area.value.trim(), b = asked(project()); if (!text) return area.focus(); if (sending) return;
    sending = true; const button = e.target.querySelector('[type=submit]'); button.disabled = true;
    try {
      const {key} = await c.api('/api/threads', {method: 'POST', body: {botId: b.id}});
      await c.api(`/api/threads/${encodeURIComponent(key)}/messages`, {method: 'POST', body: {text, mode: 'task'}});
      draft = ''; area.value = ''; await c.refreshState(); await c.openThread(key);
    } catch (error) { c.toast(error.message); } finally { sending = false; button.disabled = false; }
  });
  return {html, update, load, show, shown, project, id: () => id};
}
