// The watchdog on screen (runtime/watchdog.js): the card on Home while something is down, and its page in Settings.
// c: {S, api, esc, ICON, modal, closeModal, toast, stamp}
export function createWatchUI(c) {
  const {S, esc} = c, LOOK = {up: 'Works', down: 'Down', waiting: 'Waiting', unknown: 'Not looked at yet', off: 'Off'};
  const down = () => S.data?.watch || [], when = ms => c.stamp(Math.floor(ms / 1000));
  const sentence = d => `${d.name} does not work${d.since ? ' since ' + when(d.since) : ''}. ${d.detail}`;
  // On Home: only what is down. The button writes the request into the message box; the owner reads it and sends it.
  const card = () => down().length ? `<section class="home-card urgent wide" id="home-watch"><h3>${c.ICON.bell} Not working</h3>${down().map(d => `<div class="watch-row"><span class="watch-dot down"></span><span class="hr-meta"><b>${esc(d.name)}</b><small>${esc(d.detail)}${d.since ? ` Since ${esc(when(d.since))}.` : ''}</small></span><button type="button" class="btn small" data-watch-ask="${esc(d.key)}">Have it looked at</button></div>`).join('')}<button type="button" class="link" data-watch-open>All services</button></section>` : '';
  const line = () => down().length ? `<b>${down().length === 1 ? esc(down()[0].name) + ' is down' : down().length + ' services are down'}</b>` : '';
  const request = key => { const d = down().find(x => x.key === key); return d ? `${sentence(d)}\nFind out why. Repair it if that is safe, otherwise tell me what I have to do.` : ''; };

  function open() {
    const el = c.modal(`<div class="modal-head"><h2>Watchdog</h2><button class="icon-btn" data-close aria-label="Close">${c.ICON.close}</button></div><p class="muted">Nimbus looks at these every few minutes and says so on Home and in the Orchestrator’s chat when one stops working. It uses no model.</p>
      <div class="watch-list" aria-live="polite"><p class="muted">Loading…</p></div><button type="button" class="btn" data-watch-now>Check now</button>
      <h3>Watch something of your own</h3><form class="watch-add"><label class="field">Name<input name="name" maxlength="60" placeholder="Plex" required></label><label class="field">Address<input name="target" maxlength="300" placeholder="my-server:32400" autocapitalize="off" autocorrect="off" spellcheck="false" required></label><button class="btn" type="submit">Add</button></form><p class="muted watch-hint">A web address, a computer with a port, or only the name of a computer.</p>
      <div class="watch-log"></div><div class="modal-foot"><button class="btn primary" data-close>Done</button></div>`);
    const list = el.querySelector('.watch-list'), log = el.querySelector('.watch-log'); let data = null;
    const text = k => k.state === 'waiting' ? 'Waits for ' + (k.key === 'models' || k.key === 'backup-disk' ? 'the server' : 'the internet') : [k.state === 'down' && k.since ? 'Down since ' + when(k.since) : LOOK[k.state], k.detail, k.own ? k.target : ''].filter(Boolean).join(' · ');
    function draw() {
      const at = document.activeElement?.dataset?.watchTurn;
      list.innerHTML = data.checks.map(k => `<div class="watch-row"><span class="watch-dot ${k.state}"></span><span class="hr-meta"><b>${esc(k.name)}</b><small>${esc(text(k))}</small></span>${k.own ? `<button type="button" class="icon-btn" data-watch-remove="${esc(k.key)}" title="Remove" aria-label="Remove ${esc(k.name)}">${c.ICON.close}</button>` : ''}<input type="checkbox" class="switch" role="switch" data-watch-turn="${esc(k.key)}" aria-label="Watch ${esc(k.name)}" ${k.on ? 'checked' : ''}></div>`).join('');
      if (at) list.querySelector(`[data-watch-turn="${CSS.escape(at)}"]`)?.focus();
      log.innerHTML = data.log.length ? `<details><summary>What happened (${data.log.length})</summary>${data.log.map(l => `<p class="watch-event"><span class="watch-dot ${esc(l.state)}"></span><span>${esc(l.name)} ${l.state === 'down' ? 'stopped working' : 'works again'}${l.state === 'down' && l.detail ? `: ${esc(l.detail)}` : ''}</span><small>${esc(when(l.at))}</small></p>`).join('')}</details>` : '';
    }
    const load = async (route = '/api/watch', options) => { const next = await c.api(route, options); if (!el.isConnected) return; data = next; draw(); };
    const say = error => { if (el.isConnected && !data) list.innerHTML = `<p class="muted">${esc(error.message)}</p>`; else c.toast(error.message); };
    load().catch(say); const clock = setInterval(() => { if (!el.isConnected) return clearInterval(clock); if (!document.hidden) load().catch(() => {}); }, 15000);
    el.addEventListener('click', async e => {
      const b = e.target.closest('button'); if (!b) return; if (b.hasAttribute('data-close')) return c.closeModal();
      try {
        if (b.hasAttribute('data-watch-now')) { b.disabled = true; b.textContent = 'Checking…'; try { await load('/api/watch/check', {method: 'POST', body: {}}); } finally { b.disabled = false; b.textContent = 'Check now'; } }
        else if (b.dataset.watchRemove) { const k = data.checks.find(x => x.key === b.dataset.watchRemove); if (confirm(`Stop watching ${k.name}?`)) await load('/api/watch/' + encodeURIComponent(k.key), {method: 'DELETE'}); }
      } catch (error) { say(error); }
    });
    el.addEventListener('change', async e => { const key = e.target.dataset.watchTurn; if (!key) return; try { await load('/api/watch/' + encodeURIComponent(key), {method: 'PATCH', body: {on: e.target.checked}}); } catch (error) { e.target.checked = !e.target.checked; say(error); } });
    el.querySelector('form').addEventListener('submit', async e => {
      e.preventDefault(); const f = e.target, b = f.querySelector('button'); b.disabled = true;
      try { const r = await c.api('/api/watch', {method: 'POST', body: {name: f.elements.name.value, target: f.elements.target.value}}); f.reset(); await load(); c.toast(r.works ? 'Added, it works' : 'Added, but it does not answer right now'); } catch (error) { say(error); } finally { b.disabled = false; }
    });
    return el;
  }
  return {card, line, request, open, state: () => down().length ? down().length + ' down' : ''};
}
