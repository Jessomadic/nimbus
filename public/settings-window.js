// Settings: one window with every setting in it. The list of sections is on the left; on a phone it is a page of its own.
// The layout follows Nimbus by Brandon-Rios (MIT, see vendor/nimbus-upstream-LICENSE.txt), version 2.11.1.
//
// A section is drawn by the function that used to open its own window: while a section is on show, app.js lets
// modal() draw into host() instead. The server sections are one form (runtime.js) that shows one part at a time,
// so changes in one part are still there after a look at another, and one Save stores all of them.
// c: {esc, $, ICON, modal, close, groups}
//   groups(): [{title, items: [{key, label, icon, state, words, load, open(loaded), form: the part of the server form}]}]
const LAST = 'nimbus.settings.section';
export const PHONE = '(max-width: 760px), (max-width: 960px) and (max-height: 500px) and (orientation: landscape)';

export function createSettingsWindow(c) {
  const {esc, $} = c;
  let el = null, pane = null, form = null, current = null, turn = 0;
  const phone = matchMedia(PHONE);
  const isOpen = () => !!el?.isConnected && !el.closest('.closing');
  const items = () => c.groups().flatMap(g => g.items);
  const locked = () => !!el?.querySelector('.modal.embedded.sticky'); // recovery codes: shown once, so they are not left by accident

  function open(key = null) {
    let last = null; try { last = localStorage.getItem(LAST); } catch {}
    if (isOpen()) return key ? go(key) : undefined;
    c.close(true);
    pane = form = current = null;
    el = c.modal(`<header class="set-phone-head"><button type="button" class="icon-btn" data-set-back aria-label="Back to settings">${c.ICON.back}</button><b>Settings</b><button type="button" class="icon-btn" data-set-close aria-label="Close settings">${c.ICON.close}</button></header>
      <div class="set-wrap"><nav class="set-nav" aria-label="Settings"><div class="set-title"><h2>Settings</h2></div>
        <label class="sr" for="set-find">Find a setting</label><input class="set-find" id="set-find" type="search" placeholder="Find a setting" autocomplete="off">
        <p class="set-empty" role="status" hidden>No settings found.</p>
        ${c.groups().map(g => `<div class="set-group"><small>${esc(g.title)}</small>${g.items.map(i => `<button type="button" data-set="${esc(i.key)}" data-words="${esc((g.title + ' ' + i.label + ' ' + (i.words || '')).toLowerCase())}">${i.icon}<span>${esc(i.label)}</span>${i.state ? `<em>${esc(i.state)}</em>` : ''}</button>`).join('')}</div>`).join('')}
        <button type="button" class="set-out" data-act-logout>${c.ICON.close}<span>Log out</span></button></nav>
      <div class="set-body" id="set-body"></div><button type="button" class="icon-btn set-close" data-set-close aria-label="Close settings">${c.ICON.close}</button></div>`, {cls: 'set-modal', label: 'Settings', focus: false});
    const find = $('#set-find', el), nav = $('.set-nav', el);
    find.addEventListener('input', () => {
      const words = find.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
      for (const group of nav.querySelectorAll('.set-group')) {
        let any = false;
        for (const button of group.querySelectorAll('button')) { const hit = words.every(w => button.dataset.words.includes(w)); button.hidden = !hit; any ||= hit; }
        group.hidden = !any;
      }
      $('.set-empty', el).hidden = !!nav.querySelector('.set-group:not([hidden])');
    });
    find.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); nav.querySelector('.set-group button:not([hidden])')?.click(); } });
    el.addEventListener('click', event => {
      const t = event.target.closest('button'); if (!t) return;
      if (t.dataset.set) return go(t.dataset.set);
      if (t.hasAttribute('data-set-back')) return list();
      if (t.hasAttribute('data-set-close')) return locked() ? undefined : c.close(true);
      if (t.hasAttribute('data-act-logout')) return c.logout();
    });
    if (key || !phone.matches) go(key || last);
    return el;
  }
  // On a phone: back from a section to the list of sections.
  function list() {
    if (locked()) return;
    el.classList.remove('set-detail'); $('.set-phone-head b', el).textContent = 'Settings';
    $(`[data-set="${current}"]`, el)?.focus({preventScroll: true});
  }
  async function go(key) {
    if (!isOpen() || locked()) return;
    const all = items(), item = all.find(i => i.key === key) || all[0], mine = ++turn, body = $('#set-body', el);
    current = item.key;
    try { localStorage.setItem(LAST, item.key); } catch {}
    for (const b of el.querySelectorAll('[data-set]')) { const on = b.dataset.set === item.key; b.classList.toggle('on', on); on ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'); }
    el.classList.add('set-detail'); $('.set-phone-head b', el).textContent = item.label;
    if (pane && pane !== form) pane.remove();
    body.scrollTop = 0;
    // The form stays while other sections are on show: what was typed in it is not lost.
    if (form) form.hidden = !item.form;
    if (item.form && form) { pane = form; return showPart(); }
    const host = pane = document.createElement('div');
    host.innerHTML = '<p class="muted">Loading…</p>'; body.append(host);
    if (item.form) form = host;
    const wanted = () => host.isConnected && (item.form ? form === host : mine === turn);
    try {
      const loaded = await item.load?.();
      if (!wanted()) return;
      const before = pane; pane = host; // modal() draws into this section, also when another one is on show by now
      try { await item.open(loaded); } finally { if (before !== host) pane = before; }
      if (item.form) showPart();
    } catch (error) {
      if (!wanted()) return;
      if (item.form) form = null;
      host.innerHTML = `<h2>${esc(item.label)}</h2><p class="runtime-warning">These settings could not be read: ${esc(error.message)}</p>`;
    }
  }
  // The server form has several parts; only the chosen one is on show.
  function showPart() { const panel = form?.querySelector('.modal'), item = items().find(i => i.key === current); if (panel && item?.form) for (const part of panel.querySelectorAll(':scope > [data-part]')) part.hidden = !part.dataset.part.split(' ').includes(item.form); }
  return {
    open, isOpen,
    // Where modal() draws while a section is on show; null: nothing of Settings is open.
    host: () => isOpen() && pane?.isConnected ? pane : null,
    // Done, Cancel or Save inside a section: read it again, so it shows what is stored.
    again() { if (!isOpen()) return; if (pane === form) { form?.remove(); form = null; } const sticky = el.querySelector('.modal.embedded.sticky'); sticky?.classList.remove('sticky'); go(current); },
    back() { if (isOpen() && phone.matches && el.classList.contains('set-detail')) { list(); return true; } return false; },
    locked
  };
}
