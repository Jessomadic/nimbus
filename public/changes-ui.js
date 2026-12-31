// "Files changed by this task": what a task and its helpers changed, line by line, with undo and redo for every file.
// c: {api, esc, ICON, modal, closeModal, toast, bot, stamp}
const KIND = {added: 'New', changed: 'Changed', deleted: 'Deleted'};
const STATE = {undone: 'Undone', 'undone-changed': 'Undone, changed again since', same: 'As before', 'changed-since': 'Changed again since', 'too-large': 'Too large to undo', gone: 'Not a plain file any more'};

export function createChangesUI(c) {
  const {esc, ICON} = c;
  async function open(runId) {
    let data; try { data = await c.api(`/api/runs/${runId}/changes`); } catch (error) { return c.toast(error.message); }
    const el = c.modal(`<div class="modal-head"><h2>Files changed by this task</h2><button class="icon-btn" data-close aria-label="Close">${ICON.close}</button></div><p class="muted" id="fc-note"></p><div id="fc-list" class="fc-list"></div><div class="modal-foot"><button type="button" class="btn" data-close>Close</button><button type="button" class="btn danger" data-fc-all hidden>Undo all</button></div>`, {wide: true});
    const shown = new Map(), folder = p => p.slice(0, Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/')));
    const row = (f, i) => { const undone = f.state.startsWith('undone'), can = !data.working && ['ready', 'changed-since'].includes(f.state), state = STATE[f.state];
      return `<div class="fc-file"><div class="fc-head"><button type="button" class="fc-name" data-fc-diff="${i}" aria-expanded="${shown.has(f.path)}">${ICON.chevron}<span><b>${esc(f.name)}</b><small>${esc(folder(f.path))}</small></span></button>
        <span class="fc-kind ${f.kind}">${KIND[f.kind]}</span>${state ? `<span class="fc-state">${state}</span>` : ''}${can ? `<button type="button" class="btn small" data-fc-undo="${i}">Undo</button>` : undone && !data.working ? `<button type="button" class="btn small" data-fc-redo="${i}">Redo</button>` : ''}</div>
        <div class="fc-by">${esc(f.by.map(id => c.bot(id)?.name || 'Deleted agent').join(', '))} · ${esc(c.stamp(f.at))}${f.edits > 1 ? ` · ${f.edits} edits` : ''}</div>${shown.has(f.path) ? diff(shown.get(f.path)) : ''}</div>`; };
    const diff = d => d === null ? '<p class="muted fc-wait">Reading…</p>' : d.note ? `<p class="muted fc-wait">${esc(d.note)}</p>` : !d.lines.length ? '<p class="muted fc-wait">The file is as it was before the task.</p>'
      : `<div class="fc-diff" role="table" aria-label="Changed lines">${d.lines.map(([sign, text, was, is]) => sign === '…' ? '<div class="fc-gap">⋯</div>' : `<div class="${sign === '+' ? 'add' : sign === '-' ? 'del' : ''}"><i>${was ?? ''}</i><i>${is ?? ''}</i><code>${sign === ' ' ? ' ' : sign}${esc(text)}</code></div>`).join('')}</div>`;
    const draw = () => {
      const ready = data.files.filter(f => f.state === 'ready').length;
      el.querySelector('#fc-note').textContent = data.working ? 'The task is still working. Undo is possible when it is done.' : data.files.length ? 'Undo puts a file back as it was before the task. Changes made with commands in a terminal are not listed here.' : 'This task changed no file with its editing tools. Changes made with commands in a terminal are not listed here.';
      el.querySelector('#fc-list').innerHTML = data.files.map(row).join(''); const all = el.querySelector('[data-fc-all]'); all.hidden = data.working || ready < 2; all.textContent = `Undo all ${ready}`;
    };
    const reload = async () => { data = await c.api(`/api/runs/${runId}/changes`); };
    async function change(files, redo) {
      const send = (paths, sure) => c.api(`/api/runs/${runId}/changes/${redo ? 'redo' : 'undo'}`, {method: 'POST', body: {paths, sure}});
      try {
        let result = await send(files.map(f => f.path), false); const again = result.files.filter(x => x.code === 'changed_since');
        if (again.length && confirm(`${again.map(x => x.name).join(', ')} ${again.length === 1 ? 'was' : 'were'} changed again since. ${redo ? 'Bring the change back' : 'Undo'} anyway? The later changes are lost, but you can take this step back too.`)) { const second = await send(again.map(x => x.path), true); result = {files: result.files.filter(x => x.code !== 'changed_since').concat(second.files)}; }
        const failed = result.files.filter(x => x.error && x.code !== 'changed_since'), done = result.files.filter(x => !x.error).length;
        if (failed.length) c.toast(failed.map(x => x.error).join(' · ')); else if (done) c.toast(redo ? 'The change is back' : done === 1 ? 'Change undone' : `${done} changes undone`);
      } catch (error) { c.toast(error.message); }
      await reload().catch(() => {}); for (const f of files) if (shown.has(f.path)) load(f); draw();
    }
    const load = async f => { shown.set(f.path, null); draw(); try { shown.set(f.path, await c.api(`/api/runs/${runId}/changes/diff?path=${encodeURIComponent(f.path)}`)); } catch (error) { shown.set(f.path, {note: error.message}); } draw(); };
    el.addEventListener('click', e => {
      const t = e.target.closest('button'); if (!t) return; if (t.hasAttribute('data-close')) return c.closeModal();
      if (t.dataset.fcDiff) { const f = data.files[t.dataset.fcDiff]; if (shown.has(f.path)) { shown.delete(f.path); draw(); } else load(f); return el.querySelector(`[data-fc-diff="${t.dataset.fcDiff}"]`)?.focus(); }
      if (t.dataset.fcUndo) return change([data.files[t.dataset.fcUndo]], false); if (t.dataset.fcRedo) return change([data.files[t.dataset.fcRedo]], true);
      if (t.hasAttribute('data-fc-all')) { const ready = data.files.filter(f => f.state === 'ready'); if (confirm(`Undo the changes to ${ready.length} files?`)) change(ready, false); }
    });
    draw();
  }
  return {open};
}
