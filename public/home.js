// Home: what needs you, what is running, and a place to hand out the next task.
// The layout follows Nimbus by Brandon-Rios (MIT, see vendor/nimbus-upstream-LICENSE.txt); the content is what this Nimbus knows.
// c: {S, api, esc, $, ICON, watch, avatar, bot, items, threads, workplace, projects, unread, describeTool, stamp, timeAgo, whenNext, clock, userName, openThread, popover, toast, start}
import {questionPresentation} from './question-card.js';

const BUSY = ['working', 'running', 'routing'];
const CHOSEN = 'nimbus.home.agent';
const FAILED = ['error', 'interrupted', 'needs_review'];

export function createHome(c) {
  const {S, esc, $, ICON} = c;
  let draft = '', questions = [], day = null, loadedAt = 0, loading = null, sending = false;

  const greeting = () => { const h = new Date().getHours(); return h < 5 ? 'Up late' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'; };
  const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
  // Everyone who can be asked: each agent once, Lumos by his own conversation.
  const agents = () => c.items().filter(item => item.agent || item.key.startsWith('bot:'));
  function chosen() {
    let saved = ''; try { saved = localStorage.getItem(CHOSEN) || ''; } catch {}
    const list = agents();
    return list.find(item => item.key === saved) || list.find(item => item.rootCandidate) || list[0] || null;
  }

  const card = (title, body, cls = '', attrs = '') => `<section class="home-card ${cls}" ${attrs}><h3>${title}</h3>${body}</section>`;
  const row = (key, picture, title, text, right = '', attrs = '') => `<button type="button" class="home-row" data-open="${esc(key)}" ${attrs}>${picture}<span class="hr-meta"><b>${esc(title)}</b><small>${esc(text)}</small></span>${right}</button>`;
  const when = text => `<span class="hr-when">${esc(text)}</span>`;

  function needsYou() {
    const asked = questions.map(q => {
      const about = questionPresentation(q.questions?.[0] || {}), who = c.bot(q.coordinatorBotId);
      return q.thread ? row(q.thread, c.avatar(who, 30), about.title && about.title !== 'A question about this task' ? about.title : who?.name || 'A question', about.prompt || about.context || 'Open the chat to answer', '<span class="hr-tag">Question</span>') : '';
    }).join('');
    const waiting = S.data.approvals.map(a => row(a.thread, c.avatar(c.bot(a.bot_id), 30), c.bot(a.bot_id)?.name || 'Agent', c.describeTool(a.tool, a.input), `<span class="hr-tag">Approval</span>${when(c.timeAgo(a.created_at))}`)).join('');
    return asked || waiting ? card(`${ICON.lock} Needs you`, asked + waiting, 'urgent wide') : '';
  }
  function lastDay() {
    if (!day) return card('Last 24 hours', '<p class="home-none">Counting…</p>');
    if (day.error) return card('Last 24 hours', `<p class="home-none">The activity could not be read: ${esc(day.error)}</p>`);
    const of = list => day.counts.filter(r => list.includes(r.status)).reduce((sum, r) => sum + r.n, 0), failed = of(FAILED);
    const busiest = [...day.counts.reduce((m, r) => m.set(r.bot_id, (m.get(r.bot_id) || 0) + r.n), new Map())].sort((a, b) => b[1] - a[1]).slice(0, 3);
    return card('Last 24 hours', `<div class="home-figures"><span><b>${of(['done'])}</b> finished</span>${failed ? `<span class="bad"><b>${failed}</b> failed</span>` : ''}</div>
      ${busiest.length ? `<p class="home-none">Most active: ${busiest.map(([id, n]) => `${esc(c.bot(id)?.name || 'Deleted agent')} (${n})`).join(', ')}</p>` : ''}
      <button type="button" class="link" data-act="log">View activity</button>`);
  }
  function live() {
    const d = S.data, all = [...c.items(), ...c.threads()], working = all.filter(item => BUSY.includes(item.state)), unread = all.filter(item => c.unread(item.key)), recent = all.filter(item => item.last).slice().sort((a, b) => b.last.at - a.last.at).slice(0, 6);
    const text = item => (item.last.author === 'user' ? 'You: ' : '') + item.last.text;
    const status = item => { const own = c.bot(item.key.startsWith('bot:') ? item.key.slice(4) : null); return own?.status?.label || 'Working…'; };
    return `<div class="home-grid">
      ${needsYou()}
      ${c.watch.card()}
      ${working.length ? card('Working now', working.map(item => row(c.workplace(item), item.pic(30), item.name, status(item), '<span class="dot working"></span>')).join('')) : ''}
      ${unread.length ? card('Unread', unread.slice(0, 6).map(item => row(item.key, item.pic(30), item.name, text(item), when(c.stamp(item.last.at)))).join('') + (unread.length > 6 ? `<p class="home-none">And ${unread.length - 6} more in the sidebar.</p>` : '')) : ''}
      ${lastDay()}
      ${c.projects().length ? card('Projects', c.projects().map(p => `<button type="button" class="home-row" data-open-project="${p.id}"><span class="side-project-dot" style="--project-color:${esc(p.color)}" aria-hidden="true"></span><span class="hr-meta"><b>${esc(p.name)}</b><small>${esc(p.text)}</small></span>${p.working ? '<span class="dot working"></span>' : ''}${p.unread ? '<span class="side-unread-dot" aria-label="New"></span>' : ''}</button>`).join('')) : ''}
      ${card('Up next', d.upNext.length ? d.upNext.slice(0, 4).map(r => row('bot:' + r.bot_id, c.avatar(c.bot(r.bot_id), 30), c.bot(r.bot_id)?.name || 'Agent', r.prompt.slice(0, 90), when(c.whenNext(r.next)))).join('') : '<p class="home-none">No routines are scheduled.</p>')}
      ${d.learned.length ? card('Learned recently', d.learned.slice(-3).reverse().map(l => `<p class="home-learned"><b>${esc(c.bot(l.botId)?.name || '')}</b>${esc(l.text)}</p>`).join('')) : ''}
      ${recent.length ? card('Recent conversations', recent.map(item => row(item.key, item.pic(30), item.name, text(item), when(c.stamp(item.last.at)))).join(''), 'wide') : ''}
    </div>`;
  }
  function summary() {
    const d = S.data, n = c.items().filter(item => BUSY.includes(item.state)).length, waiting = d.approvals.length + questions.length, unread = [...c.items(), ...c.threads()].filter(item => c.unread(item.key)).length;
    const parts = [n ? `${plural(n, 'agent')} ${n === 1 ? 'is' : 'are'} working` : d.bots.length ? 'Your team is ready' : 'Create your first agent to get started'];
    if (c.watch.line()) parts.push(c.watch.line());
    if (waiting) parts.push(`<b>${waiting} waiting for you</b>`);
    if (unread) parts.push(`${unread} unread`);
    return parts.join(' · ');
  }
  function picker(item) { return `${item ? item.pic(24) + `<span>${esc(item.name)}</span>` : '<span>Choose an agent</span>'}${ICON.chevron}`; }

  // The whole page. The message box is drawn once; update() only touches what changes around it.
  function html() {
    const agent = chosen(), name = S.data.user?.username || (S.data.user?.email ? c.userName() : '');
    return `<header class="head"><button class="icon-btn menu-btn" data-act="menu" aria-label="Menu">${ICON.menu}</button><b class="home-title">Home</b>
        <div class="actions"><button type="button" class="btn small home-jump" data-act="palette">${ICON.search}<span>Jump to…</span><kbd>Ctrl K</kbd></button><button class="icon-btn" data-act="panel" title="Activity" aria-label="Activity">${ICON.bell}${S.data.approvals.length ? `<i class="count hot">${S.data.approvals.length}</i>` : ''}</button></div></header>
      <div class="thread home" id="home"><div class="home-inner">
        <div class="home-welcome"><h1 class="home-hi">${greeting()}${name ? ', ' + esc(name) : ''}.</h1><p class="home-sub" id="home-sub" role="status">${summary()}</p>
          ${agent ? `<form class="home-ask" id="home-ask" autocomplete="off"><button type="button" class="home-pick" data-act="home-agent" aria-haspopup="menu" aria-label="Who to ask: ${esc(agent.name)}">${picker(agent)}</button>
            <label for="home-q" class="sr">Message</label><textarea id="home-q" rows="1" placeholder="Ask ${esc(agent.name)}…">${esc(draft)}</textarea><button class="btn primary" type="submit">Send</button></form>`
          : `<div class="home-first"><button class="btn primary" data-act="market">${ICON.grid} Browse Marketplace</button><button class="btn" data-act="new-bot">${ICON.plus} New bot</button></div>`}</div>
        <div id="home-live">${live()}</div>
      </div></div>`;
  }
  let drawn = '';
  function update() {
    const box = $('#home-live'); if (!box) return;
    const next = live();
    if (next !== drawn) {
      const focused = box.contains(document.activeElement) ? document.activeElement.dataset.open : null;
      drawn = next; box.innerHTML = next; box.classList.add('settled'); // later updates come without the entrance animation
      if (focused) [...box.querySelectorAll('[data-open]')].find(el => el.dataset.open === focused)?.focus({preventScroll: true});
    }
    const sub = $('#home-sub'), line = summary(); if (sub && sub.innerHTML !== line) sub.innerHTML = line;
  }
  // Questions and the last day are read when Home opens and at most every 20 seconds while it is open.
  function load({force = false} = {}) {
    if (loading) return loading;
    if (!force && Date.now() - loadedAt < 20000) return Promise.resolve();
    loadedAt = Date.now();
    return loading = Promise.all([
      c.api('/api/questions').then(list => { questions = Array.isArray(list) ? list : []; }, () => {}),
      c.api('/api/activity?days=1&summary=1').then(a => { day = {counts: Array.isArray(a?.counts) ? a.counts : []}; }, error => { day = {error: error.message}; })
    ]).finally(() => { loading = null; update(); });
  }
  function shown() { drawn = ''; const area = $('#home-q'); if (area) c.start(area); load({force: true}); }

  function pickAgent(anchor) {
    const list = agents();
    c.popover(anchor, []);
    const pop = document.querySelector('.popover'); pop.classList.add('home-agents');
    pop.innerHTML = list.map(item => `<button type="button" data-home-agent="${esc(item.key)}">${item.pic(24)}<span>${esc(item.name)}</span></button>`).join('');
    const r = anchor.getBoundingClientRect(), below = innerHeight - r.bottom - 16;
    pop.style.maxHeight = Math.max(200, below) + 'px'; pop.style.top = r.bottom + 6 + 'px'; pop.style.left = Math.max(8, Math.min(r.left, innerWidth - pop.offsetWidth - 8)) + 'px';
    pop.addEventListener('click', event => {
      const key = event.target.closest('[data-home-agent]')?.dataset.homeAgent; if (!key) return;
      try { localStorage.setItem(CHOSEN, key); } catch {}
      pop.remove();
      const item = chosen(), button = $('.home-pick'), area = $('#home-q');
      if (button) { button.innerHTML = picker(item); button.setAttribute('aria-label', 'Who to ask: ' + item.name); }
      if (area) { area.placeholder = `Ask ${item.name}…`; area.focus(); }
    });
  }
  const requests = new Map(); // The same text to the same agent keeps its number, so a second try is not a second task.
  async function ask() {
    const area = $('#home-q'), text = area?.value.trim(), agent = chosen();
    if (!text || !agent || sending) return area?.focus();
    if (!navigator.onLine) return c.toast('You’re offline. Your message has not been sent.');
    const id = agent.key + '\n' + text; if (!requests.has(id)) requests.set(id, crypto.randomUUID());
    const button = $('#home-ask .btn.primary'); sending = true; if (button) button.disabled = true;
    try {
      await c.api(`/api/threads/${encodeURIComponent(agent.key)}/messages`, {method: 'POST', body: {text, files: [], requestId: requests.get(id), mode: 'context'}});
      requests.delete(id); if (area.value.trim() === text) area.value = ''; // what was typed meanwhile stays
      draft = area.value;
      if ($('#home-ask')) await c.openThread(agent.key);
    } catch (error) { c.toast(error.message); }
    finally { sending = false; if (button) button.disabled = false; }
  }
  // A request that the owner only has to read and send. It goes to the main Orchestrator.
  function suggest(text) {
    const area = $('#home-q'), root = agents().find(item => item.rootCandidate), button = $('.home-pick'); if (!area) return;
    if (root) { try { localStorage.setItem(CHOSEN, root.key); } catch {} if (button) { button.innerHTML = picker(root); button.setAttribute('aria-label', 'Who to ask: ' + root.name); } area.placeholder = `Ask ${root.name}…`; }
    area.value = draft = (area.value.trim() ? area.value.trim() + '\n\n' : '') + text; area.dispatchEvent(new Event('input', {bubbles: true})); area.scrollIntoView({block: 'center'}); area.focus();
  }
  return {html, update, load, shown, pickAgent, ask, suggest, keep: () => { const area = $('#home-q'); if (area) draft = area.value; }};
}
