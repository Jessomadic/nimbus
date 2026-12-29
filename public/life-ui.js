// "Lumos's life" in the settings window: how he feels and why, his diary, his wishes, what he did by himself. Everything he wrote goes through esc.
export function createLifeUI({api, esc, toast, every = 15000} = {}) {
  const DRIVES = {play: 'Play', curiosity: 'Curiosity', company: 'Company', rest: 'Tired', pride: 'Pride', frustration: 'Frustration'};
  const STATES = {alive: 'He wants it', doing: 'He is working on it', resting: 'Resting for now', fulfilled: 'Fulfilled', let_go: 'Let go'};
  const day = ms => new Date(ms).toLocaleDateString([], {weekday: 'long', month: 'long', day: 'numeric'}), time = ms => new Date(ms).toLocaleTimeString([], {hour: 'numeric', minute: '2-digit'});
  const his = why => String(why ?? '').replace(/^you were/, 'he was').replace(/^you /, 'he ').replace(/ you$/, ' him');
  const html = s => {
    const out = [`<label class="life-switch"><span>Time to himself<small class="muted">When he is alone he thinks about his day, on your own computers. Off: he takes a break.</small></span><input type="checkbox" data-life-on ${s.enabled ? 'checked' : ''}></label>`,
      `<p class="life-now" role="status">${s.thinking ? 'He is thinking right now.' : `He feels <b>${esc(s.feels || 'normal')}</b>.`}</p>`,
      `<div class="life-drives">${Object.entries(DRIVES).map(([k, name]) => { const v = Math.round((s.level?.[k] ?? 0) * 100); return `<div><span>${name}</span><span class="life-bar" role="img" aria-label="${name} ${v} percent"><i style="width:${v}%"></i></span></div>`; }).join('')}</div>`];
    out.push('<h4>His diary</h4>'); let last = '';
    if (!s.diary?.length) out.push('<p class="muted">Nothing yet. He writes when he has been alone for a while and something has happened.</p>');
    for (const e of s.diary || []) { const d = day(e.at); if (d !== last) { out.push(`<p class="life-day">${esc(d)}</p>`); last = d; } out.push(`<p class="life-entry">${esc(e.text)}<small class="muted">${esc(time(e.at))}${e.feeling ? ', ' + esc(e.feeling) : ''}</small></p>`); }
    const wishes = s.wishes || [], open = wishes.filter(w => !['fulfilled', 'let_go'].includes(w.state)), over = wishes.filter(w => ['fulfilled', 'let_go'].includes(w.state)), wish = w => `<p class="life-entry"><b>${esc(w.title)}</b><br>${esc(w.why)}<small class="muted">${esc(STATES[w.state] || w.state)}${w.state === 'alive' ? `, ${Math.round(w.strength * 100)} percent` : ''}, since ${esc(day(w.born))}</small></p>`;
    out.push('<h4>What he wants</h4>', open.length ? open.map(wish).join('') : '<p class="muted">No wish yet.</p>'); if (over.length) out.push(`<details><summary>Earlier wishes (${over.length})</summary>${over.map(wish).join('')}</details>`);
    const WORK = {doing: 'He is working on it', paused: 'Waits, you come first', done: 'Done', over: 'Nothing came of it', resting: 'Did not work out yet', undone: 'You took it away again', asked: 'He asks you', yes: 'You said yes', no: 'You said no'};
    if (s.planning) out.push('<p class="life-now">He is choosing one of his wishes right now.</p>');
    if (s.works?.length) out.push('<h4>What he made of his wishes</h4>', s.works.map(w => `<p class="life-entry"><b>${esc(w.way === 'propose' ? 'A question to you' : String(w.name).replaceAll('_', ' '))}</b><br>${esc(w.idea || w.because)}<small class="muted">${esc(WORK[w.state] || w.state)}, ${esc(day(w.at))}${w.note ? ': ' + esc(w.note) : ''}</small>${w.state === 'asked' ? `<button type="button" data-work="${Number(w.id)}" data-answer="yes">Yes</button> <button type="button" data-work="${Number(w.id)}" data-answer="no">Not now</button>` : ['make', 'wait', 'improve'].includes(w.way) && w.state === 'done' ? `<button type="button" data-work="${Number(w.id)}" data-answer="undo">${w.way === 'improve' ? 'Bring the old one back' : 'Take it away again'}</button>` : ''}</p>`).join(''));
    if (s.looking) out.push('<p class="life-now">He is looking something up on the internet right now.</p>');
    if (s.lookups?.length) out.push(`<details open><summary>What he looked up (${s.lookups.length})</summary>${s.lookups.map(l => `<p class="life-entry"><b>${esc(l.question)}</b>${l.because ? `<br>${esc(l.because)}` : ''}${(l.found || []).map(f => `<br>${esc(f.text)}${/^https:\/\/[^\s"'<>]+$/.test(f.url) ? ` <a href="${esc(f.url)}" target="_blank" rel="noopener noreferrer">${esc(f.host)}</a>` : ''}`).join('')}<small class="muted">${l.state === 'done' ? '' : 'No answer found, '}${esc(day(l.at))}, ${esc(time(l.at))}</small></p>`).join('')}</details>`);
    if (s.acts?.length) out.push(`<details><summary>What he did by himself (${s.acts.length})</summary>${s.acts.map(a => `<p class="life-entry">${esc(a.name.replaceAll('_', ' '))}${a.times > 1 ? ` ${a.times} times` : ''}, because ${esc(his(a.why))}<small class="muted">${esc(day(a.at))}, ${esc(time(a.at))}</small></p>`).join('')}</details>`);
    const thought = (s.sessions || []).filter(x => x.guide?.questions?.length); if (thought.length) out.push(`<details><summary>What his friend asked him</summary>${thought.map(x => `<p class="life-entry">${x.guide.questions.map(esc).join('<br>')}<small class="muted">${esc(day(x.at))}, ${esc(time(x.at))}</small></p>`).join('')}</details>`);
    return out.join('');
  };
  return {mount(element) {
    let last = '', timer = null, stopped = false;
    const load = async force => { if (!stopped && last && !element.isConnected) { stop(); return; } try { const s = await api('/api/lumos/life'), k = JSON.stringify(s); if (stopped || (!force && k === last)) return; const open = [...element.querySelectorAll('details[open] > summary')].map(x => x.textContent.split(' (')[0]); last = k; element.innerHTML = html(s); for (const d of element.querySelectorAll('details')) if (open.includes(d.querySelector('summary').textContent.split(' (')[0])) d.open = true; } catch { if (!last) element.innerHTML = '<p class="muted">Could not be loaded.</p>'; } };
    const stop = () => { stopped = true; clearInterval(timer); };
    element.addEventListener('change', async e => { if (!e.target.matches('[data-life-on]')) return; try { await api('/api/lumos/life', {method: 'POST', body: {enabled: e.target.checked}}); } catch (error) { toast(error.message); } load(true); });
    element.addEventListener('click', async e => { const b = e.target.closest?.('[data-work]'); if (!b) return; b.disabled = true; try { await api('/api/lumos/life', {method: 'POST', body: {work: Number(b.dataset.work), answer: b.dataset.answer}}); } catch (error) { toast(error.message); } load(true); });
    load(true); timer = setInterval(load, every); return stop;
  }};
}
