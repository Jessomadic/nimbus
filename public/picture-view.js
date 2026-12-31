// One picture, large: look at it, mark on it what should change, and send that to the agent in its chat.
// The idea and the way the marks are drawn come from Nimbus by Brandon-Rios (MIT, see vendor/nimbus-upstream-LICENSE.txt).
// c: {api, esc, toast, sent(thread)}
export const CHANGEABLE = /\.(png|jpe?g|gif|webp)$/i; // what the picture tool can start from
const COLORS = [['#ff3b30', 'Red'], ['#ffcc00', 'Yellow'], ['#2f80ff', 'Blue'], ['#34c759', 'Green']];
const icon = d => `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const I = {box: icon('<rect x="4" y="6" width="16" height="12" rx="1.5"/>'), arrow: icon('<path d="M5 19 19 5M10 5h9v9"/>'), pen: icon('<path d="M4 20l4-1 11-11-3-3L5 16z"/><path d="m14 6 3 3"/>'), note: icon('<path d="M12 21s-6-5.3-6-10a6 6 0 1 1 12 0c0 4.7-6 10-6 10z"/><path d="M11 9h2v4"/>'),
  undo: icon('<path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>'), save: icon('<path d="M12 4v11m-5-5 5 5 5-5M5 20h14"/>'), close: icon('<path d="M6 6l12 12M18 6 6 18"/>')};
const TOOLS = [['box', 'Box'], ['arrow', 'Arrow'], ['pen', 'Draw'], ['note', 'Number']];

// Marks are kept in parts of the picture (0 to 1), so that they fit at every size and in the copy that is sent.
export function drawMarks(g, W, H, marks, scale) {
  g.lineCap = g.lineJoin = 'round'; let n = 0;
  for (const m of marks) {
    g.strokeStyle = g.fillStyle = m.color; g.lineWidth = Math.max(3, 4 * scale); g.beginPath();
    if (m.type === 'pen') { m.points.forEach(([x, y], i) => i ? g.lineTo(x * W, y * H) : g.moveTo(x * W, y * H)); g.stroke(); }
    else if (m.type === 'box') g.strokeRect(Math.min(m.x1, m.x2) * W, Math.min(m.y1, m.y2) * H, Math.abs(m.x2 - m.x1) * W, Math.abs(m.y2 - m.y1) * H);
    else if (m.type === 'arrow') {
      const ax = m.x1 * W, ay = m.y1 * H, bx = m.x2 * W, by = m.y2 * H, a = Math.atan2(by - ay, bx - ax), head = Math.max(14, 18 * scale);
      g.moveTo(ax, ay); g.lineTo(bx - head * .6 * Math.cos(a), by - head * .6 * Math.sin(a)); g.stroke();
      g.beginPath(); g.moveTo(bx, by); for (const turn of [-.45, .45]) g.lineTo(bx - head * Math.cos(a + turn), by - head * Math.sin(a + turn)); g.closePath(); g.fill();
    } else {
      const r = Math.max(13, 16 * scale); g.arc(m.x * W, m.y * H, r, 0, Math.PI * 2); g.fill(); g.lineWidth = Math.max(2, 2.5 * scale); g.strokeStyle = '#fff'; g.stroke();
      g.fillStyle = m.color === '#ffcc00' ? '#000' : '#fff'; g.font = `700 ${Math.round(r * 1.15)}px system-ui, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(String(++n), m.x * W, m.y * H + 1);
    }
  }
}
// What the agent is told. Everybody can read it in the chat, so it is a normal sentence.
export function changeRequest({name, ask, marks, prompt, again}) {
  const made = prompt ? `\n\nIt was made from this description: ${prompt}` : '';
  if (again) return `Make a new version of this picture (${name}): the same idea, painted afresh.${ask ? ' ' + ask : ''}${made}`;
  const notes = marks.filter(m => m.type === 'note'), other = marks.length - notes.length;
  return `Change this picture (${name})${ask ? ': ' + ask : '.'}`
    + (marks.length ? `\nThe second file is the same picture with my marks${other ? '; they show the places' : ''}.${notes.length ? '\n' + notes.map((m, i) => `${i + 1}. ${m.text?.trim() || 'the place with this number'}`).join('\n') : ''}` : '') + '\nKeep everything else as it is.' + made;
}
const base64 = blob => new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(String(r.result).split(',')[1] || ''); r.onerror = () => reject(new Error('The picture could not be read')); r.readAsDataURL(blob); });

export function createPictureView(c) {
  const {esc} = c;
  const upload = async (name, blob) => (await c.api('/api/uploads', {method: 'POST', body: {name, type: blob.type, data: await base64(blob)}})).id;
  // f: {name, url, id?, prompt?, thread?, who?}. Without a thread it only shows the picture.
  function open(f) {
    document.querySelector('.pv')?.remove(); const before = document.activeElement, marks = [], can = !!f.thread && CHANGEABLE.test(f.name); let tool = null, color = COLORS[0][0], draft = null, busy = false;
    const el = document.createElement('div'); el.className = 'pv'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', 'Picture ' + f.name);
    el.innerHTML = `<div class="pv-top"><b class="pv-name">${esc(f.name)}</b><a class="icon-btn" href="${esc(f.url)}" download="${esc(f.name)}" title="Download" aria-label="Download">${I.save}</a><button type="button" class="icon-btn" data-pv-close title="Close" aria-label="Close">${I.close}</button></div>
      <div class="pv-stage"><div class="pv-frame"><img src="${esc(f.url)}" alt="${esc(f.prompt || f.name)}" draggable="false"><canvas hidden></canvas></div></div>
      ${can ? `<div class="pv-foot"><div class="pv-tools" role="toolbar" aria-label="Mark on the picture"><span class="pv-label">Mark</span>${TOOLS.map(([k, n]) => `<button type="button" class="pv-tool" data-pv-tool="${k}" aria-pressed="false">${I[k]}<span>${n}</span></button>`).join('')}
        <span class="pv-colors">${COLORS.map(([v, n], i) => `<button type="button" class="pv-color" data-pv-color="${v}" style="--c:${v}" aria-label="${n}" title="${n}" aria-pressed="${!i}"></button>`).join('')}</span><button type="button" class="pv-tool" data-pv-undo disabled>${I.undo}<span>Undo</span></button></div>
      <div class="pv-notes"></div>
      <form class="pv-ask"><label for="pv-text" class="sr">What should change?</label><textarea id="pv-text" rows="1" maxlength="3000" placeholder="What should ${esc(f.who || 'the agent')} change?"></textarea><button type="button" class="btn" data-pv-again>New version</button><button type="submit" class="btn primary">Send</button></form></div>` : ''}`;
    document.body.append(el);
    const img = el.querySelector('img'), cv = el.querySelector('canvas'), notes = el.querySelector('.pv-notes'), text = el.querySelector('textarea');
    function draw() {
      const r = img.getBoundingClientRect(); if (!r.width) return; const W = Math.round(r.width * devicePixelRatio), H = Math.round(r.height * devicePixelRatio);
      if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; } const g = cv.getContext('2d'); g.clearRect(0, 0, W, H); drawMarks(g, W, H, draft ? [...marks, draft] : marks, devicePixelRatio);
      if (!can) return; const numbers = marks.filter(m => m.type === 'note'); el.querySelector('[data-pv-undo]').disabled = !marks.length;
      if (notes.children.length !== numbers.length) notes.innerHTML = numbers.map((m, i) => `<label style="--c:${m.color}"><b>${i + 1}</b><input maxlength="300" data-pv-note="${i}" placeholder="What should change here?" value="${esc(m.text || '')}"></label>`).join('');
    }
    const at = e => { const r = cv.getBoundingClientRect(), in01 = v => Math.min(1, Math.max(0, v)); return [in01((e.clientX - r.left) / r.width), in01((e.clientY - r.top) / r.height)]; };
    const choose = t => { tool = tool === t ? null : t; cv.hidden = !tool && !marks.length; cv.classList.toggle('drawing', !!tool); el.querySelectorAll('[data-pv-tool]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.pvTool === tool))); draw(); };
    cv.addEventListener('pointerdown', e => {
      if (busy || !tool || e.button) return; e.preventDefault(); cv.setPointerCapture(e.pointerId); const [x, y] = at(e);
      if (tool === 'note') { marks.push({type: 'note', x, y, color, text: ''}); draw(); setTimeout(() => notes.lastElementChild?.querySelector('input').focus(), 0); return; }
      draft = tool === 'pen' ? {type: 'pen', points: [[x, y]], color} : {type: tool, x1: x, y1: y, x2: x, y2: y, color};
    });
    cv.addEventListener('pointermove', e => { if (!draft) return; const [x, y] = at(e); draft.type === 'pen' ? draft.points.push([x, y]) : Object.assign(draft, {x2: x, y2: y}); draw(); });
    const lift = () => { if (!draft) return; const d = draft; draft = null; if (d.type === 'pen' ? d.points.length > 2 : Math.hypot(d.x2 - d.x1, d.y2 - d.y1) > .01) marks.push(d); draw(); };
    cv.addEventListener('pointerup', lift); cv.addEventListener('pointercancel', lift);
    const undo = () => { marks.pop(); if (notes) notes.innerHTML = ''; draw(); };
    const unsent = () => can && (marks.length || text.value.trim());
    function close() { el.remove(); removeEventListener('keydown', keys, true); removeEventListener('resize', draw); before?.focus?.({preventScroll: true}); }
    const leave = () => { if (!busy && (!unsent() || confirm('Close without sending your changes?'))) close(); };
    function keys(e) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (draft) { draft = null; draw(); } else leave(); }
      else if ((e.ctrlKey || e.metaKey) && e.key === 'z' && marks.length && !document.activeElement?.matches('input, textarea')) { e.preventDefault(); undo(); }
      else if (e.key === 'Enter' && !e.shiftKey && document.activeElement === text) { e.preventDefault(); send(false); }
      else if (e.key === 'Tab') { const list = [...el.querySelectorAll('a, button:not(:disabled), textarea, input')], first = list[0], last = list.at(-1); if (!el.contains(document.activeElement) || document.activeElement === (e.shiftKey ? first : last)) { e.preventDefault(); (e.shiftKey ? last : first).focus(); } }
    }
    async function marked() { // at most 2048 points wide or high: the marks only show places
      const k = Math.min(1, 2048 / Math.max(img.naturalWidth, img.naturalHeight)), W = Math.round(img.naturalWidth * k), H = Math.round(img.naturalHeight * k), copy = document.createElement('canvas'); copy.width = W; copy.height = H;
      const g = copy.getContext('2d'); g.drawImage(img, 0, 0, W, H); drawMarks(g, W, H, marks, Math.max(W, H) / 700); return upload(f.name.replace(/\.[^.]+$/, '') + '-marked.jpg', await new Promise(ok => copy.toBlob(ok, 'image/jpeg', .92)));
    }
    let key = null, given = null; // a second try sends the same message, not another one
    async function send(again) {
      if (busy) return; const ask = text.value.trim(); if (!again && !ask && !marks.length) { text.focus(); return c.toast('Say what should change, or mark it on the picture'); }
      busy = true; el.classList.add('busy'); el.querySelectorAll('.pv-ask button').forEach(b => { b.disabled = true; });
      try {
        f.id ||= await upload(f.name, await fetch(f.url).then(r => { if (!r.ok) throw new Error('This picture is not there any more'); return r.blob(); }));
        const files = [f.id], what = JSON.stringify([again, ask, marks]); if (!again && marks.length) files.push(given?.what === what ? given.id : (given = {what, id: await marked()}).id);
        if (key?.what !== what) key = {what, id: crypto.randomUUID()};
        await c.api(`/api/threads/${encodeURIComponent(f.thread)}/messages`, {method: 'POST', body: {text: changeRequest({name: f.name, ask, marks, prompt: f.prompt, again}), files, requestId: key.id}});
        close(); c.sent(f.thread);
      } catch (error) { c.toast(error.message); busy = false; el.classList.remove('busy'); el.querySelectorAll('.pv-ask button').forEach(b => { b.disabled = false; }); }
    }
    el.addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) { if (e.target.classList.contains('pv-stage')) leave(); return; }
      if (b.dataset.pvTool) choose(b.dataset.pvTool); else if (b.dataset.pvColor) { color = b.dataset.pvColor; el.querySelectorAll('[data-pv-color]').forEach(x => x.setAttribute('aria-pressed', String(x === b))); }
      else if ('pvUndo' in b.dataset) undo(); else if ('pvClose' in b.dataset) leave(); else if ('pvAgain' in b.dataset) send(true);
    });
    el.addEventListener('input', e => { const i = e.target.dataset.pvNote; if (i != null) marks.filter(m => m.type === 'note')[i].text = e.target.value; else if (e.target === text) { text.style.height = 'auto'; text.style.height = Math.min(140, text.scrollHeight) + 'px'; } });
    el.querySelector('form')?.addEventListener('submit', e => { e.preventDefault(); send(false); });
    addEventListener('keydown', keys, true); addEventListener('resize', draw); img.addEventListener('load', draw); draw(); el.querySelector('[data-pv-close]').focus({preventScroll: true});
  }
  return {open};
}
