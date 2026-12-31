// The Files page: documents and pictures from all agents and projects, newest first, and what the owner sent.
// c: {S, api, esc, $, ICON, bot, project, projects, stamp, toast, show}
import {fileSize, PICTURE} from './file-view.js';

const KINDS = [['document', 'Documents'], ['media', 'Pictures and films'], ['code', 'Code and data'], ['sent', 'Sent by you'], ['all', 'Everything']];
const NOTHING = {document: 'No documents yet. When an agent writes one or names one in its answer, it appears here.', media: 'No pictures or films yet.', code: 'No code or data yet.', sent: 'You have not sent any files yet.', all: 'No files yet.'};

export function createFilesPage(c) {
  const {S, esc, $, ICON} = c;
  let kind = 'document', text = '', from = '', files = null, next = null, filling = false, asked = 0, loadedAt = 0, timer = null, error = '';
  const folder = p => p.slice(0, Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/')));
  const who = f => f.source === 'sent' ? 'Sent by you' : [f.projectId && c.project(f.projectId)?.name, c.bot(f.botId)?.name || 'Deleted agent'].filter(Boolean).join(' › ');
  function line(f) {
    const picture = PICTURE.test(f.name) && f.size < 4194304 ? `<img class="fp-thumb" src="/api/library/${f.id}/file?view=1" alt="" loading="lazy">` : `<span class="fp-thumb">${ICON.doc}</span>`;
    return `<button type="button" class="home-row fp-row" data-fp="${f.id}" title="${esc(f.path)}">${picture}<span class="hr-meta"><b>${esc(f.name)}</b><small>${esc(who(f))}${f.versions ? ` · ${f.versions} earlier ${f.versions === 1 ? 'version' : 'versions'}` : ''}</small><small class="fp-folder">${esc(folder(f.path))}</small></span><span class="fp-when"><span>${esc(c.stamp(f.at))}</span><span>${fileSize(f.size)}</span></span></button>`;
  }
  function list() {
    if (error) return `<p class="home-none">The files could not be read: ${esc(error)}</p>`; if (!files) return '<p class="home-none">Reading…</p>';
    return (filling ? '<p class="home-none">Nimbus is still looking through earlier results. More files appear in a moment.</p>' : '') + (files.length ? `<div class="${kind === 'media' ? 'fp-grid' : ''}">${files.map(line).join('')}</div>${next === null ? '' : '<button type="button" class="btn fp-more" data-fp-more>Show more</button>'}` : `<p class="home-none">${text || from ? 'Nothing matches.' : NOTHING[kind]}</p>`);
  }
  const chips = () => KINDS.map(([id, label]) => `<button type="button" class="fp-chip" data-fp-kind="${id}" aria-pressed="${id === kind}">${label}</button>`).join('');
  function html() {
    const option = (value, label) => `<option value="${value}" ${value === from ? 'selected' : ''}>${esc(label)}</option>`, agents = S.data.bots.slice().sort((a, b) => a.name.localeCompare(b.name));
    return `<header class="head"><button class="icon-btn menu-btn" data-act="menu" aria-label="Menu">${ICON.menu}</button><b class="home-title">Files</b><div class="actions"><button class="icon-btn" data-act="panel" title="Activity" aria-label="Activity">${ICON.bell}${S.data.approvals.length ? `<i class="count hot">${S.data.approvals.length}</i>` : ''}</button></div></header>
      <div class="thread home" id="files-page"><div class="home-inner">
        <div class="fp-tools"><label class="search fp-search">${ICON.search}<span class="sr">Find a file</span><input id="fp-q" placeholder="Find a file by name or folder" value="${esc(text)}" autocomplete="off"></label>
          <label class="fp-from"><span class="sr">From</span><select id="fp-from">${option('', 'From everywhere')}${c.projects().length ? `<optgroup label="Projects">${c.projects().map(p => option('p' + p.id, p.name)).join('')}</optgroup>` : ''}<optgroup label="Agents">${agents.map(b => option('b' + b.id, b.name)).join('')}</optgroup></select></label></div>
        <div class="fp-chips" role="group" aria-label="Kind of file">${chips()}</div><section class="home-card fp-list" id="fp-list" aria-live="polite">${list()}</section></div></div>`;
  }
  const draw = () => { const box = $('#fp-list'); if (box) box.innerHTML = list(); };
  async function load({more = false} = {}) {
    const mine = ++asked, query = new URLSearchParams({kind, q: text, offset: more ? next : 0}); if (from[0] === 'p') query.set('project', from.slice(1)); if (from[0] === 'b') query.set('bot', from.slice(1)); loadedAt = Date.now();
    try { const r = await c.api('/api/library?' + query); if (mine !== asked) return; const known = new Set(more ? files.map(f => f.id) : []); files = more ? files.concat(r.files.filter(f => !known.has(f.id))) : r.files; next = r.next; filling = r.filling; error = ''; } catch (e) { if (mine !== asked) return; error = e.message; }
    draw(); clearTimeout(timer); if (filling) timer = setTimeout(() => { if ($('#files-page')) load(); }, 4000);
  }
  const again = (wait = 0) => { files = null; clearTimeout(timer); timer = setTimeout(load, wait); if (!wait) draw(); };
  const shown = () => load();
  // New results appear by themselves while nobody has scrolled on.
  function update() { if ($('#files-page') && Date.now() - loadedAt > 20000 && (files?.length || 0) <= 60 && $('#files-page').scrollTop < 80) load(); }

  document.addEventListener('input', e => { if (e.target.id === 'fp-q') { text = e.target.value.trim(); again(250); } });
  document.addEventListener('change', e => { if (e.target.id === 'fp-from') { from = e.target.value; again(); } });
  document.addEventListener('click', e => {
    const t = e.target.closest?.('[data-fp],[data-fp-kind],[data-fp-more]'); if (!t) return;
    if (t.dataset.fpKind) { kind = t.dataset.fpKind; for (const chip of document.querySelectorAll('[data-fp-kind]')) chip.setAttribute('aria-pressed', chip === t); return again(); }
    if (t.hasAttribute('data-fp-more')) { t.disabled = true; return load({more: true}); }
    const f = files?.find(x => x.id === Number(t.dataset.fp)), route = `/api/library/${t.dataset.fp}`; if (!f) return;
    c.show({name: f.name, path: f.path, size: f.size, url: route + '/file', botId: f.botId, info: esc(who(f)) + ' · ' + esc(c.stamp(f.at)), ...(f.thread ? {chat: {thread: f.thread, message: f.messageId}} : {}), ...(f.versions ? {versions: {list: async () => (await c.api(route + '/versions')).versions, url: id => `${route}/versions/${id}`, restore: id => c.api(`${route}/versions/${id}/restore`, {method: 'POST'})}} : {}), changed: () => load()});
  });
  return {html, shown, update, load: () => {}, from: id => { from = id; files = null; }};
}
