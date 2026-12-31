// Ctrl+K: jump to an agent, a chat, a setting or an action by typing a few letters. Messages are searched too.
// Adapted from Nimbus by Brandon-Rios (MIT, see vendor/nimbus-upstream-LICENSE.txt), version 2.11.1.
// c: {api, esc, plain, $, ICON, modal, closeModal, entries, threadName, run}
//   entries(): [{act, label, group, icon, hint}], run(act): does it.
const RECENT = 'nimbus.palette.recent';

// 0: no match. Whole words count more than letters in order ("btc" finds "Build The Cabinet"), the start of the name most.
export function score(label, words) {
  const text = label.toLowerCase();
  let total = 1;
  for (const word of words) {
    if (text.includes(word)) { total += 4; continue; }
    let i = 0; for (const letter of text) if (letter === word[i]) i++;
    if (i < word.length) return 0;
    total += 1;
  }
  return total + (text.startsWith(words[0]) ? 4 : text.split(/[\s-]+/).some(part => part.startsWith(words[0])) ? 2 : 0);
}

export function createPalette(c) {
  const {esc, $} = c;
  const recent = () => { try { const list = JSON.parse(localStorage.getItem(RECENT) || '[]'); return Array.isArray(list) ? list.filter(a => typeof a === 'string') : []; } catch { return []; } };
  const isOpen = () => !!document.querySelector('#modal-root .scrim:not(.closing) .palette');

  function open() {
    if (isOpen()) return;
    c.closeModal(true);
    const el = c.modal(`<div class="palette"><label class="search pal-search">${c.ICON.search}<span class="sr">Jump to</span><input id="pal-q" role="combobox" aria-expanded="true" aria-controls="pal-list" aria-autocomplete="list" placeholder="Jump to an agent, a setting or an action…" autocomplete="off" spellcheck="false"></label>
      <div class="pal-list" id="pal-list" role="listbox" aria-label="Results"></div><div class="pal-hint">↑↓ to move · Enter to open · Esc to close</div></div>`, {cls: 'pal-modal', label: 'Jump to'});
    const all = c.entries(), last = recent(), input = $('#pal-q', el), box = $('#pal-list', el);
    const latest = last.map(act => all.find(e => e.act === act)).filter(Boolean).map(e => ({...e, group: 'Recent'}));
    const start = [...latest, ...all.filter(e => !last.includes(e.act))];
    let shown = start, hits = [], selected = 0, request = 0, timer;

    const list = () => [...shown.slice(0, 40), ...hits];
    function draw() {
      const rows = list(); let group = '';
      selected = Math.max(0, Math.min(selected, rows.length - 1));
      box.innerHTML = rows.map((e, i) => {
        const head = e.group !== group ? `<div class="pal-sec" role="presentation">${esc(e.group)}</div>` : ''; group = e.group;
        return `${head}<button type="button" class="pal-item ${i === selected ? 'sel' : ''}" role="option" id="pal-${i}" aria-selected="${i === selected}" tabindex="-1" data-pal="${i}">${e.icon || ''}<span class="pal-label">${esc(e.label)}</span>${e.hint ? `<small>${esc(e.hint)}</small>` : ''}</button>`;
      }).join('') || '<p class="pal-empty">Nothing matches.</p>';
      input.setAttribute('aria-activedescendant', rows.length ? 'pal-' + selected : '');
      box.querySelector('.sel')?.scrollIntoView({block: 'nearest'});
    }
    function run(entry) {
      if (!entry) return;
      if (!entry.act.startsWith('message:')) try { localStorage.setItem(RECENT, JSON.stringify([entry.act, ...last.filter(a => a !== entry.act)].slice(0, 5))); } catch {}
      c.closeModal(true);
      c.run(entry.act);
    }
    input.addEventListener('input', () => {
      const text = input.value.trim().toLowerCase(), words = text.split(/\s+/).filter(Boolean), mine = ++request;
      // Best matches first, but one group stays together: groups follow their best entry.
      const found = words.length ? all.map(e => ({e, s: score(e.label, words)})).filter(x => x.s).sort((a, b) => b.s - a.s).map(x => x.e) : null;
      shown = found ? [...new Set(found.map(e => e.group))].flatMap(g => found.filter(e => e.group === g)) : start;
      hits = []; selected = 0; draw();
      clearTimeout(timer);
      if (text.length >= 2) timer = setTimeout(async () => {
        const answer = await c.api('/api/search?q=' + encodeURIComponent(text)).catch(() => null);
        if (mine !== request || !input.isConnected || !answer) return;
        hits = (answer.results || []).slice(0, 8).map(m => ({act: `message:${m.thread}:${m.id}`, label: c.plain(m.snippet), group: 'Messages', icon: c.ICON.search, hint: c.threadName(m.thread)}));
        draw();
      }, 200);
    });
    input.addEventListener('keydown', event => {
      const n = list().length;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); selected = n ? (selected + (event.key === 'ArrowDown' ? 1 : n - 1)) % n : 0; draw(); }
      else if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); run(list()[selected]); }
    });
    box.addEventListener('click', event => { const b = event.target.closest('[data-pal]'); if (b) run(list()[Number(b.dataset.pal)]); });
    draw(); input.focus();
  }
  return {open, isOpen, toggle: () => isOpen() ? c.closeModal(true) : open()};
}
