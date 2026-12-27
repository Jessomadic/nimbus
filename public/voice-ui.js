// The panel for Lumos's screens in the Nimbus settings window.
// createVoiceUI({api, esc, toast, every}) returns mount(element); mount draws the panel,
// loads GET /api/voice at once and then every `every` ms while the element is in the page,
// and redraws only when the state changed. It returns a function that ends it.
export function createVoiceUI({api, esc, toast, every = 3000} = {}) {
  return { mount(element) {
    let last = null;      // the state that was drawn last
    let timer = null, stopped = false;
    const key = s => JSON.stringify(s ?? null);
    const typing = () => {
      const a = document.activeElement;
      return !!a && element.contains(a) && ['INPUT', 'TEXTAREA', 'SELECT'].includes(a.tagName);
    };
    const time = t => new Date(t * 1000).toLocaleString();
    function html(s) {
      const parts = [];
      let state;
      if (!s.enabled) state = 'Voice is off';
      else if (!s.listening) state = 'Voice could not start: ' + (s.lastError ?? '');
      else if (s.speech === false) state = 'The speech service does not answer';
      else state = 'Ready';
      parts.push('<p class="voice-state" role="status">' + esc(state) + '</p>');
      for (const w of s.waiting || []) {
        const code = esc(w.code);
        parts.push('<div class="voice-new" data-new="' + code + '">' +
          '<p>A new screen shows the code <b>' + code + '</b></p>' +
          '<label class="voice-field"><span>Name for the new screen</span><input data-new-name placeholder="Name, for example Desk"></label>' +
          '<div class="voice-actions"><button class="btn small primary" data-allow="' + code + '">Allow</button>' +
          '<button class="btn small" data-refuse="' + code + '">Refuse</button></div></div>');
      }
      for (const sc of s.screens || []) {
        const id = esc(sc.id), st = sc.settings || {};
        const seen = (s.connected || []).includes(sc.id) ? 'Connected'
          : sc.lastSeen ? 'Last seen ' + esc(time(sc.lastSeen)) : 'Never connected';
        parts.push('<div class="voice-screen" data-screen="' + id + '">' +
          '<div class="voice-screen-head"><label class="voice-field"><span>Name</span>' +
          '<input data-name value="' + esc(sc.name ?? '') + '"></label>' +
          '<span class="voice-seen">' + seen + '</span></div>' +
          '<label class="voice-field"><span>Volume</span><input type="range" data-volume min="0" max="100" value="' + Number(st.volume ?? 0) + '"><output data-volume-out>' + Number(st.volume ?? 0) + '</output></label>' +
          '<label class="voice-field"><span>Brightness</span><input type="range" data-brightness min="5" max="100" value="' + Number(st.brightness ?? 0) + '"><output data-brightness-out>' + Number(st.brightness ?? 0) + '</output></label>' +
          '<label class="voice-field"><span>Dim after minutes</span><input type="number" data-dim min="1" max="240" value="' + Number(st.dimMinutes ?? 1) + '"></label>' +
          '<label class="voice-toggle"><span>Keep listening after an answer</span><input type="checkbox" data-follow' + (st.followUp ? ' checked' : '') + '></label>' +
          '<div class="voice-actions"><button class="btn small danger" data-remove>Remove</button></div></div>');
      }
      if (!(s.screens || []).length && !(s.waiting || []).length)
        parts.push('<p class="voice-empty">No screen yet. Switch the screen on; it then shows a code that you confirm here.</p>');
      return parts.join('');
    }
    function draw(s, force) {
      const k = key(s);
      if (!force) { if (k === key(last)) return; if (typing()) return; }
      last = s; element.innerHTML = html(s);
    }
    async function load(force) {
      try { const s = await api('/api/voice'); if (!stopped) draw(s, force); }
      catch { /* a failed load keeps what is shown */ }
    }
    async function act(fn) {
      let ok = true;
      try { await fn(); }
      catch (e) { ok = false; toast(e.message); }
      await load(!ok);
    }
    element.addEventListener('input', e => {
      const out = element.querySelector('[data-volume-out]');
      if (e.target.matches('[data-volume]') && out) out.textContent = e.target.value;
      const bout = element.querySelector('[data-brightness-out]');
      if (e.target.matches('[data-brightness]') && bout) bout.textContent = e.target.value;
    });
    element.addEventListener('change', async e => {
      const t = e.target, box = t.closest('[data-screen]');
      if (!box) return;
      const id = box.dataset.screen, sc = (last?.screens || []).find(x => String(x.id) === String(id));
      if (!sc) return;
      const st = sc.settings || {};
      let body = null;
      if (t.matches('[data-name]') && t.value !== (sc.name ?? '')) body = {name: t.value};
      else if (t.matches('[data-volume]') && Number(t.value) !== Number(st.volume)) body = {settings: {volume: Number(t.value)}};
      else if (t.matches('[data-brightness]') && Number(t.value) !== Number(st.brightness)) body = {settings: {brightness: Number(t.value)}};
      else if (t.matches('[data-dim]') && Number(t.value) !== Number(st.dimMinutes)) body = {settings: {dimMinutes: Number(t.value)}};
      else if (t.matches('[data-follow]') && t.checked !== !!st.followUp) body = {settings: {followUp: t.checked}};
      if (!body) return;
      await act(() => api('/api/voice/screens/' + encodeURIComponent(id), {method: 'PATCH', body}));
    });
    element.addEventListener('click', async e => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.matches('[data-allow]')) {
        const code = b.dataset.allow;
        const name = element.querySelector('.voice-new[data-new="' + CSS.escape(code) + '"] [data-new-name]')?.value.trim() || '';
        await act(() => api('/api/voice/approve', {method: 'POST', body: name ? {code, name} : {code}}));
      } else if (b.matches('[data-refuse]')) {
        const code = b.dataset.refuse;
        await act(() => api('/api/voice/refuse', {method: 'POST', body: {code}}));
      } else if (b.matches('[data-remove]')) {
        const id = b.closest('[data-screen]').dataset.screen;
        if (!confirm('Remove this screen? It can then no longer talk to Lumos.')) return;
        await act(() => api('/api/voice/screens/' + encodeURIComponent(id), {method: 'DELETE'}));
      }
    });
    load(true);
    timer = setInterval(() => {
      if (stopped || !element.isConnected) { stop(); return; }
      load(false);
    }, every);
    function stop() { stopped = true; if (timer) clearInterval(timer); timer = null; }
    return stop;
  } };
}
