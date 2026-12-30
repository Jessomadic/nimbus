// The panel for Lumos's screens in the Nimbus settings window.
// createVoiceUI({api, esc, toast, every}) returns mount(element); mount draws the panel,
// loads GET /api/voice at once and then every `every` ms while the element is in the page,
// and redraws only when the state changed. It returns a function that ends it.
export function createVoiceUI({api, esc, toast, every = 3000} = {}) {
  return { mount(element) {
    let last = null;      // the state that was drawn last
    let timer = null, stopped = false, dragging = false;
    const key = s => JSON.stringify(s ?? null);
    // A text or number field that has the focus holds back the drawing; a slider only
    // while it is being dragged: from pointerdown on it until pointerup or pointercancel
    // anywhere on the page. A checkbox never holds back a drawing.
    const holds = () => {
      const a = document.activeElement;
      if (!a || !element.contains(a)) return false;
      if (a.tagName === 'TEXTAREA') return true;
      if (a.tagName !== 'INPUT') return false;
      const t = (a.getAttribute('type') || 'text').toLowerCase();
      if (t === 'range') return dragging;
      if (['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'color', 'hidden', 'image'].includes(t)) return false;
      return true; // text, number, search and the rest
    };
    const onDown = e => { if (e.target instanceof Element && e.target.closest('input[type="range"]')) dragging = true; };
    const onUp = () => { dragging = false; };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('pointerup', onUp, true);
    document.addEventListener('pointercancel', onUp, true);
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
      // Step 53: the memory card of a connected screen, one line before its actions.
      const sizeText = bytes => bytes >= 1e9
        ? (bytes / 1e9).toFixed(1) + ' GB'
        : Math.round(bytes / 1e6).toLocaleString('en-US') + ' MB';
      const cardText = (card, moves) => {
        if (card.state === 'none') return 'No memory card';
        if (card.state === 'unreadable') return 'The memory card cannot be read. It has to be formatted as exFAT or FAT32.';
        const n = card.moves || 0;
        const pending = (moves || []).length - (card.files ?? n); // only when the answer has more names
        let text = 'Memory card: ' + n + (n === 1 ? ' animation' : ' animations');
        if (pending > 0) text += ', ' + pending + (pending === 1 ? ' file' : ' files') + ' still to load';
        text += ', ' + sizeText(card.free) + ' of ' + sizeText(card.total) + ' free';
        if (card.state === 'full') text += '. It is full.';
        return text;
      };
      for (const sc of s.screens || []) {
        const id = esc(sc.id), st = sc.settings || {};
        const seen = (s.connected || []).includes(sc.id) ? 'Connected' + (s.mood ? '. Mood: ' + esc(s.mood) : '')
          : sc.lastSeen ? 'Last seen ' + esc(time(sc.lastSeen)) : 'Never connected';
        // An older Nimbus without cards and moves gives no line.
        const card = (s.cards || []).find(c => String(c.id) === String(sc.id));
        const cardLine = card && (s.connected || []).includes(sc.id)
          ? '<p class="voice-seen">' + esc(cardText(card, s.moves)) + '</p>' : '';
        parts.push('<div class="voice-screen" data-screen="' + id + '">' +
          '<div class="voice-screen-head"><label class="voice-field"><span>Name</span>' +
          '<input data-name value="' + esc(sc.name ?? '') + '"></label>' +
          '<span class="voice-seen">' + seen + '</span></div>' +
          '<label class="voice-field"><span>Volume</span><input type="range" data-volume min="0" max="100" value="' + Number(st.volume ?? 0) + '"><output data-volume-out>' + Number(st.volume ?? 0) + '</output></label>' +
          '<label class="voice-field"><span>Brightness</span><input type="range" data-brightness min="5" max="100" value="' + Number(st.brightness ?? 0) + '"><output data-brightness-out>' + Number(st.brightness ?? 0) + '</output></label>' +
          '<label class="voice-field"><span>Falls asleep after minutes</span><input type="number" data-dim min="1" max="240" value="' + Number(st.dimMinutes ?? 1) + '"></label>' +
          '<label class="voice-toggle"><span>Keep listening after an answer</span><input type="checkbox" data-follow' + (st.followUp ? ' checked' : '') + '></label>' +
          '<label class="voice-toggle"><span>Small things by himself, without sound</span><input type="checkbox" data-alone' + (st.alone !== false ? ' checked' : '') + '></label>' +
          cardLine +
          '<div class="voice-actions"><button class="btn small danger" data-remove>Remove</button></div></div>');
      }
      if (!(s.screens || []).length && !(s.waiting || []).length)
        parts.push('<p class="voice-empty">No screen yet. Switch the screen on; it then shows a code that you confirm here.</p>');
      return parts.join('');
    }
    // Where the focus was, so a drawing can give it back to the same field of the same screen.
    const FIELDS = ['data-name', 'data-volume', 'data-brightness', 'data-dim', 'data-follow', 'data-alone', 'data-new-name'];
    function anchor() {
      const a = document.activeElement;
      if (!a || a === document.body || !element.contains(a)) return null;
      const attr = FIELDS.find(f => a.matches('[' + f + ']'));
      if (!attr) return null;
      const box = a.closest('[data-screen]'), nw = a.closest('.voice-new');
      return {screen: box ? box.dataset.screen : null, code: nw ? nw.dataset.new : null, attr};
    }
    function restore(a0) {
      if (!a0) return;
      const sel = a0.code ? '.voice-new[data-new="' + CSS.escape(a0.code) + '"] [' + a0.attr + ']'
        : a0.screen ? '[data-screen="' + CSS.escape(a0.screen) + '"] [' + a0.attr + ']'
        : '[' + a0.attr + ']';
      const el = element.querySelector(sel);
      if (el) el.focus(); // only when the field still exists
    }
    function draw(s, force) {
      const k = key(s);
      if (!force) { if (k === key(last)) return; if (holds()) return; }
      last = s;
      const a0 = anchor();
      element.innerHTML = html(s);
      restore(a0);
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
      const box = e.target.closest('[data-screen]'); // the number belongs to its own screen
      if (!box) return;
      const sel = e.target.matches('[data-volume]') ? '[data-volume-out]'
        : e.target.matches('[data-brightness]') ? '[data-brightness-out]' : null;
      const out = sel && box.querySelector(sel);
      if (out) out.textContent = e.target.value;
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
      else if (t.matches('[data-alone]') && t.checked !== (st.alone !== false)) body = {settings: {alone: t.checked}};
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
    function stop() {
      stopped = true; if (timer) clearInterval(timer); timer = null;
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('pointerup', onUp, true);
      document.removeEventListener('pointercancel', onUp, true);
    }
    return stop;
  } };
}
