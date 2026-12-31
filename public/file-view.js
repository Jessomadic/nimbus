// Shows one file: texts, pictures, films, sounds and PDFs in the page, everything else as a download. Used by the page of a
// project and by the Files page.
import {CHANGEABLE} from './picture-view.js';
// c: {api, esc, ICON, md, modal, closeModal, toast, bot, stamp, openThread, flash, change(picture), target(thread, botId)}
export const fileSize = n => n >= 1048576 ? (n / 1048576).toFixed(n >= 10485760 ? 0 : 1) + ' MB' : n >= 1024 ? Math.round(n / 1024) + ' KB' : n + ' B';
export const PICTURE = /\.(png|jpe?g|gif|webp|avif|bmp|svg)$/i;
const FILM = /\.(mp4|webm|mov|m4v)$/i, SOUND = /\.(mp3|wav|m4a|ogg|flac)$/i, WORDS = /\.(md|txt|log|json|jsonl|js|mjs|cjs|ts|tsx|jsx|css|html?|xml|ya?ml|toml|ini|cfg|csv|tsv|py|ps1|sh|bat|cmd|sql|c|cc|cpp|h|hpp|rs|go|java|kt|rb|php|lua|patch|diff|tap)$/i, MOST_WORDS = 400000;

export function createFileView(c) {
  const {esc, ICON} = c;
  const save = (url, name) => { const a = document.createElement('a'); a.href = url; a.download = name; document.body.append(a); a.click(); a.remove(); };
  // f: {name, path, size, url, botId?, info?, versions?: {list(), url(id), restore(id)}, chat?: {thread, message}, changed?()}
  async function open(f) {
    const view = f.url + (f.url.includes('?') ? '&' : '?') + 'view=1', pdf = /\.pdf$/i.test(f.name), words = WORDS.test(f.name) && f.size <= MOST_WORDS, seen = PICTURE.test(f.name) || FILM.test(f.name) || SOUND.test(f.name);
    if (!seen && !words && !pdf && !f.versions && !f.chat) return save(f.url, f.name);
    const read = async url => { const r = await fetch(url); if (!r.ok) throw new Error('This file is not there any more'); return r.text(); };
    const text = t => /\.md$/i.test(f.name) ? `<div class="md pp-text">${c.md(t)}</div>` : `<pre class="pp-text">${esc(t)}</pre>`;
    let body, versions = [], shown = null;
    try { body = PICTURE.test(f.name) ? `<img class="pp-picture" src="${esc(view)}" alt="${esc(f.name)}">` : FILM.test(f.name) ? `<video class="pp-picture" src="${esc(view)}" controls playsinline preload="metadata"></video>` : SOUND.test(f.name) ? `<audio class="fv-sound" src="${esc(view)}" controls preload="metadata"></audio>` : words ? text(await read(f.url)) : `<p class="muted fv-none">${pdf ? 'A PDF opens in a tab of its own.' : 'This kind of file cannot be shown here. Download it to open it.'}</p>`; }
    catch (error) { return c.toast(error.message); }
    if (f.versions) versions = await f.versions.list().catch(() => []);
    const agent = CHANGEABLE.test(f.name) ? c.target(f.chat?.thread, f.botId) : {};
    const el = c.modal(`<div class="modal-head"><h2>${esc(f.name)}</h2><button class="icon-btn" data-close aria-label="Close">${ICON.close}</button></div><p class="muted fv-info">${f.info ? f.info + ' · ' : ''}${fileSize(f.size)}<br><code data-copy-path title="Copy the path">${esc(f.path)}</code></p>
      ${versions.length ? `<label class="fv-versions">Version <select id="fv-version"><option value="">Now</option>${versions.map(v => `<option value="${v.id}">Until ${esc(c.stamp(v.at))}${v.bot_id ? `, before ${esc(c.bot(v.bot_id)?.name || 'an agent')} changed it` : ''}</option>`).join('')}</select><button type="button" class="btn small" id="fv-restore" hidden>Put this version back</button></label>` : ''}
      <div id="fv-body">${body}</div><div class="modal-foot">${agent.thread ? '<button type="button" class="btn" data-fv-change>Change it</button>' : ''}${f.chat ? '<button type="button" class="btn" data-fv-chat>Go to the chat</button>' : ''}${pdf ? `<a class="btn" href="${esc(view)}" target="_blank" rel="noopener">Open</a>` : ''}<button type="button" class="btn primary" data-fv-save>Download</button></div>`, {wide: true});
    const pick = el.querySelector('#fv-version'), back = el.querySelector('#fv-restore');
    pick?.addEventListener('change', async () => {
      shown = pick.value || null; back.hidden = !shown; const box = el.querySelector('#fv-body'); if (!shown) { box.innerHTML = body; return; }
      try { box.innerHTML = words ? text(await read(f.versions.url(shown))) : PICTURE.test(f.name) ? '<p class="muted fv-none">Download this version to see it.</p>' : '<p class="muted fv-none">This kind of file cannot be shown here. Download it to open it.</p>'; } catch (error) { c.toast(error.message); }
    });
    el.addEventListener('click', async e => {
      if (e.target.closest('[data-close]')) return c.closeModal(); if (e.target.closest('[data-fv-save]')) return save(shown ? f.versions.url(shown) : f.url, f.name);
      if (e.target.closest('[data-fv-change]')) { c.closeModal(); return c.change({name: f.name, url: view, ...agent}); }
      if (e.target.closest('[data-fv-chat]')) { c.closeModal(); await c.openThread(f.chat.thread); if (f.chat.message) c.flash(f.chat.message); return; }
      if (e.target.closest('#fv-restore')) { if (!confirm('Put this version back? What stands in the file now is kept as a version.')) return; try { await f.versions.restore(shown); c.closeModal(); c.toast('The earlier version is back'); f.changed?.(); } catch (error) { c.toast(error.message); } }
    });
  }
  return {open};
}
