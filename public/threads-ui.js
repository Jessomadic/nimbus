// Threads: several chats with one agent. The rows under an agent in the sidebar, the switch in the chat's header and
// the list of all threads. The agent's own row stays its first chat, "General".
// c: {S, api, esc, $, ICON, avatar, bot, stamp, toast, modal, closeModal, closePopover, popover, plain, unread, query, threadKey, openThread, openHome, refreshState, renderMain, merged}
const GENERAL = 'General', SHOWN = 5;
const DOT = {queued: 'queued', waiting_tool: 'queued', waiting_input: 'waiting', waiting_approval: 'waiting'};

export function createThreadsUI(c) {
  const {S, esc, ICON} = c;
  const all = () => S.data?.threads || [], keyOf = t => 't:' + t.id, title = t => t.title || 'New thread';
  const find = key => all().find(t => keyOf(t) === key) || null;
  const at = t => S.data.last?.[keyOf(t)]?.at || t.created_at;
  const of = botId => all().filter(t => t.bot_id === Number(botId)).sort((a, b) => at(b) - at(a));
  const live = botId => of(botId).filter(t => !t.archived_at);
  const open = key => S.data.openChats?.[key] || null, working = key => { const s = open(key); return !!s && !DOT[s]; };
  const name = key => { const t = find(key); return t ? title(t) : GENERAL; };
  // Lumos has one conversation, which is his room; everybody else can have threads.
  const possible = b => !!b && !c.merged(b.id);
  const dot = key => { const s = open(key); return s ? `<span class="dot ${DOT[s] || 'working'}"></span>` : ''; };
  const time = t => S.data.last?.[keyOf(t)] ? `<span class="time">${c.stamp(at(t))}</span>` : '';

  // ----- sidebar -----
  function row(t) {
    const key = keyOf(t), current = c.threadKey() === key, unread = c.unread(key);
    return `<button type="button" class="side-sub-item ${current ? 'active' : ''} ${unread ? 'unread' : ''}" data-open="${key}" data-key="${key}" ${current ? 'aria-current="page"' : ''} ${unread ? `aria-label="${esc(title(t))}, unread update"` : ''}>${dot(key)}<span class="lbl">${esc(title(t))}</span>${unread ? '<span class="side-unread-dot" aria-hidden="true"></span>' : ''}${time(t)}</button>`;
  }
  // The open agent shows its latest threads, the others only those with something new or running.
  function rows(item) {
    const m = /^bot:(\d+)$/.exec(item.key); if (!m) return '';
    const list = live(m[1]); if (!list.length) return '';
    const query = c.query(), current = S.current?.type === 'bot' && S.current.id === Number(m[1]);
    let shown = query ? list.filter(t => title(t).toLowerCase().includes(query)) : current ? list.slice(0, SHOWN) : list.filter(t => c.unread(keyOf(t)) || open(keyOf(t))).slice(0, SHOWN);
    const mine = current && !query && list.find(t => keyOf(t) === c.threadKey());
    if (mine && !shown.includes(mine)) shown = [...shown.slice(0, SHOWN - 1), mine];
    const more = current && !query ? list.length - shown.length : 0;
    return shown.length ? `<div class="side-sub" role="group" aria-label="Threads of ${esc(item.name)}">${shown.map(row).join('')}${more ? `<button type="button" class="side-sub-item more" data-act="threads-all">${more} more</button>` : ''}</div>` : '';
  }
  const matches = (item, query) => { const m = /^bot:(\d+)$/.exec(item.key); return !!m && live(m[1]).some(t => title(t).toLowerCase().includes(query)); };
  const unreadIn = item => { const m = /^bot:(\d+)$/.exec(item.key); return m ? live(m[1]).filter(t => c.unread(keyOf(t))).length : 0; };

  // ----- header -----
  function head(b) {
    if (!possible(b)) return '';
    const now = name(c.threadKey()), others = [...(c.threadKey() === 'bot:' + b.id ? [] : ['bot:' + b.id]), ...live(b.id).map(keyOf)].some(key => c.unread(key));
    return `<button type="button" class="thread-switch" data-act="threads-menu" aria-haspopup="menu" title="Threads" aria-label="Thread: ${esc(now)}${others ? ', another thread has something new' : ''}"><span>${esc(now)}</span>${others ? '<i class="side-unread-dot" aria-hidden="true"></i>' : ''}${ICON.chevron}</button>`;
  }
  // An agent does one task after the other. In a thread that waits, the header says for which chat.
  function status(b) {
    if (b.status.state === 'idle') return '';
    const here = c.threadKey(), other = ['bot:' + b.id, ...of(b.id).map(keyOf)].find(key => key !== here && working(key));
    const text = other && !working(here) ? (open(here) ? 'Waits for ' : 'Busy in ') + name(other) : b.status.label;
    return `<span class="status ${b.status.state}">${esc(text)}</span>`;
  }
  function menu(anchor) {
    const b = c.bot(S.current?.type === 'bot' ? S.current.id : null); if (!b) return;
    const here = c.threadKey(), t = find(here), list = live(b.id), first = list.slice(0, 8); if (t && !t.archived_at && !first.includes(t)) first[first.length - 1] = t;
    const entry = (key, label, right = '') => `<button type="button" data-open="${key}" ${key === here ? 'aria-current="page"' : ''}>${key === here ? ICON.check : '<i></i>'}<span class="lbl">${esc(label)}</span>${dot(key)}${c.unread(key) ? '<i class="side-unread-dot" aria-hidden="true"></i>' : ''}${right}</button>`;
    c.popover(anchor, []);
    const pop = document.querySelector('.popover'); pop.classList.add('threads-pop');
    pop.innerHTML = `<button type="button" data-act="thread-new">${ICON.plus}<span>New thread</span></button><div class="pop-line"></div>
      <div class="pop-list">${entry('bot:' + b.id, GENERAL)}${first.map(x => entry(keyOf(x), title(x), time(x))).join('')}</div>
      ${of(b.id).length > first.length ? `<button type="button" data-act="threads-all">${ICON.box}<span>All threads (${of(b.id).length})</span></button>` : ''}
      <div class="pop-line"></div>
      ${t ? `<button type="button" data-act="thread-rename">${ICON.compose}<span>Rename this thread</span></button>` : ''}
      <button type="button" data-act="thread-fresh">${ICON.clock}<span>Start afresh here</span></button>
      ${t ? `<button type="button" data-act="thread-archive">${ICON.box}<span>${t.archived_at ? 'Bring back from the archive' : 'Archive this thread'}</span></button><button type="button" class="danger" data-act="thread-delete">${ICON.close}<span>Delete this thread</span></button>` : ''}`;
    const r = anchor.getBoundingClientRect();
    pop.style.top = r.bottom + 6 + 'px'; pop.style.maxHeight = Math.max(220, innerHeight - r.bottom - 18) + 'px'; pop.style.left = Math.max(8, Math.min(r.left, innerWidth - pop.offsetWidth - 8)) + 'px';
  }

  // ----- what can be done with a thread -----
  const attempt = async work => { try { return await work(); } catch (error) { c.toast(error.message); return null; } };
  async function create(b) {
    if (!possible(b)) return;
    const made = await attempt(() => c.api('/api/threads', {method: 'POST', body: {botId: b.id}})); if (!made) return;
    await c.refreshState(); await c.openThread(made.key);
    if (matchMedia('(pointer: fine)').matches) document.getElementById('msg')?.focus();
  }
  const change = (t, body) => attempt(async () => { await c.api('/api/threads/' + t.id, {method: 'PATCH', body}); await c.refreshState(); return true; });
  function rename(t, done = () => c.renderMain()) {
    const el = c.modal(`<div class="modal-head"><h2>Rename thread</h2><button class="icon-btn" data-close aria-label="Close">${ICON.close}</button></div>
      <form id="thread-name"><label class="field">Name<input id="th-title" maxlength="80" value="${esc(t.title)}" autocomplete="off"></label><div class="modal-foot"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary" type="submit">Save</button></div></form>`);
    el.addEventListener('click', e => { if (e.target.closest('[data-close]')) c.closeModal(); });
    el.querySelector('form').addEventListener('submit', async e => { e.preventDefault(); if (await change(t, {title: el.querySelector('#th-title').value})) { c.closeModal(); done(); } });
    el.querySelector('#th-title').select();
  }
  async function archive(t) {
    const away = !t.archived_at; if (!await change(t, {archived: away})) return;
    c.toast(away ? 'Thread archived. You find it under All threads.' : 'Thread is back');
    if (away && c.threadKey() === keyOf(t)) await c.openThread('bot:' + t.bot_id); else if (c.threadKey() === keyOf(t)) c.renderMain();
  }
  async function remove(t) {
    if (!confirm(`Delete the thread “${title(t)}” with all its messages? This cannot be undone.`)) return false;
    const here = c.threadKey() === keyOf(t);
    if (!await attempt(async () => { await c.api('/api/threads/' + t.id, {method: 'DELETE'}); return true; })) return false;
    if (here) { S.current = {type: 'bot', id: t.bot_id}; }
    await c.refreshState(); c.toast('Thread deleted'); if (here) await c.openThread('bot:' + t.bot_id); return true;
  }
  async function fresh(b) {
    const key = c.threadKey();
    if (!confirm(`Start afresh in “${name(key)}”? The messages stay here, but ${b.name} no longer goes by them. Its memory is kept.`)) return;
    await attempt(() => c.api(`/api/bots/${b.id}/reset`, {method: 'POST', body: {thread: key}}));
  }
  function list(b) {
    const el = c.modal('', {wide: true}), draw = () => {
      const query = (el.querySelector('#th-find')?.value || '').trim().toLowerCase(), found = of(b.id).filter(t => title(t).toLowerCase().includes(query)), active = found.filter(t => !t.archived_at), old = found.filter(t => t.archived_at);
      const line = t => { const last = S.data.last?.[keyOf(t)]; return `<div class="thread-line"><button type="button" class="card-item" data-th-open="${keyOf(t)}">${dot(keyOf(t))}<span><b>${esc(title(t))}</b><small>${last ? esc((last.author === 'user' ? 'You: ' : '') + c.plain(last.text)) : 'No messages yet'}</small></span>${time(t)}</button>
        <span class="thread-tools"><button type="button" class="btn small" data-th-name="${t.id}">Rename</button><button type="button" class="btn small" data-th-box="${t.id}">${t.archived_at ? 'Bring back' : 'Archive'}</button><button type="button" class="btn small danger" data-th-del="${t.id}">Delete</button></span></div>`; };
      el.querySelector('#th-list').innerHTML = (active.length ? active.map(line).join('') : `<p class="muted">${query ? 'No thread has this name.' : 'No open threads.'}</p>`) + (old.length ? `<h3>Archived</h3>${old.map(line).join('')}` : '');
    };
    el.innerHTML = `<div class="modal-head"><h2>Threads of ${esc(b.name)}</h2><button class="icon-btn" data-close aria-label="Close">${ICON.close}</button></div>
      <div class="thread-find"><label class="field"><input id="th-find" placeholder="Find a thread" aria-label="Find a thread" autocomplete="off"></label><button type="button" class="btn primary" data-th-new>${ICON.plus} New thread</button></div><div id="th-list"></div>`;
    draw(); el.querySelector('#th-find').addEventListener('input', draw);
    el.addEventListener('click', async e => {
      const t = e.target.closest('button'); if (!t) return;
      const which = id => all().find(x => x.id === Number(id));
      if (t.hasAttribute('data-close')) return c.closeModal();
      if (t.hasAttribute('data-th-new')) { c.closeModal(); return create(b); }
      if (t.dataset.thOpen) { c.closeModal(); return c.openThread(t.dataset.thOpen); }
      if (t.dataset.thName) return rename(which(t.dataset.thName), () => { c.renderMain(); list(b); });
      if (t.dataset.thBox) { await archive(which(t.dataset.thBox)); return draw(); }
      if (t.dataset.thDel) { await remove(which(t.dataset.thDel)); return draw(); }
    });
  }
  // The buttons of this file wherever they stand. true: it was one of them.
  function action(act, anchor, event) {
    if (!/^threads?-/.test(String(act))) return false;
    const b = c.bot(S.current?.type === 'bot' ? S.current.id : null), t = find(c.threadKey());
    if (act === 'threads-menu') { event?.stopPropagation(); menu(anchor); }
    else if (!b) return true;
    else if (act === 'thread-new') create(b);
    else if (act === 'threads-all') list(b);
    else if (act === 'thread-fresh') fresh(b);
    else if (t && act === 'thread-rename') rename(t);
    else if (t && act === 'thread-archive') archive(t);
    else if (t && act === 'thread-delete') remove(t);
    return true;
  }
  // The chats of a project: the first chat of its Orchestrator ("General") and every thread of its agents, latest first.
  function inProject(p, {archived = false} = {}) {
    const team = new Set(S.data.bots.filter(b => b.project_id === p.id).map(b => b.id)), lead = 'bot:' + p.orchestrator_bot_id;
    const list = all().filter(t => team.has(t.bot_id) && !!t.archived_at === archived).map(t => ({key: keyOf(t), name: title(t), botId: t.bot_id, at: at(t)}));
    if (!archived && team.has(p.orchestrator_bot_id)) list.push({key: lead, name: GENERAL, botId: p.orchestrator_bot_id, at: S.data.last?.[lead]?.at || 0});
    return list.map(x => ({...x, last: S.data.last?.[x.key], state: open(x.key), unread: c.unread(x.key)})).sort((a, b) => b.at - a.at);
  }
  // On the page of a project what runs or is new stands first.
  const byNeed = list => list.slice().sort((a, b) => (b.state ? 2 : b.unread ? 1 : 0) - (a.state ? 2 : a.unread ? 1 : 0) || b.at - a.at);
  function projectRows(p) {
    const query = c.query(), list = inProject(p), here = c.threadKey(); let shown = query ? list.filter(x => x.name.toLowerCase().includes(query)) : list.slice(0, SHOWN); const mine = !query && list.find(x => x.key === here);
    if (mine && !shown.includes(mine)) shown = [...shown.slice(0, SHOWN - 1), mine];
    const line = x => { const b = c.bot(x.botId), who = x.botId === p.orchestrator_bot_id ? '' : c.avatar(b, 16); return `<button type="button" class="side-sub-item ${here === x.key ? 'active' : ''} ${x.unread ? 'unread' : ''}" data-open="${x.key}" data-key="${x.key}" ${here === x.key ? 'aria-current="page"' : ''} aria-label="${esc(x.name)}${who ? ', with ' + esc(b?.name || '') : ''}${x.unread ? ', unread update' : ''}">${dot(x.key) || who}<span class="lbl">${esc(x.name)}</span>${x.unread ? '<span class="side-unread-dot" aria-hidden="true"></span>' : ''}${x.last ? `<span class="time">${c.stamp(x.last.at)}</span>` : ''}</button>`; };
    return shown.map(line).join('') + (!query && list.length > shown.length ? `<button type="button" class="side-sub-item more" data-open-project="${p.id}">${list.length - shown.length} more</button>` : '');
  }
  // For Home: the threads as chats of their own, and the chat in which an agent works right now.
  const chats = () => all().filter(t => !t.archived_at && c.bot(t.bot_id) && S.data.last?.[keyOf(t)]).map(t => { const b = c.bot(t.bot_id), last = S.data.last[keyOf(t)]; return {key: keyOf(t), name: `${b.name} › ${title(t)}`, pic: size => c.avatar(b, size), state: 'idle', last: {...last, text: c.plain(last.text)}}; });
  const workplace = item => { const m = /^bot:(\d+)$/.exec(item.key); return m && of(m[1]).map(keyOf).find(working) || item.key; };
  return {inProject, byNeed, projectRows, dot, chats, workplace, rows, head, status, menu, action, create, find, name, title, live, keyOf, possible, matches, unreadIn};
}
