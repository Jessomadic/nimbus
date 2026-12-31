// Markdown in chat replies: paragraphs, headings, lists, tables, links and code blocks with colours.
// Adapted from Nimbus by Brandon-Rios (MIT, see vendor/nimbus-upstream-LICENSE.txt), version 2.11.1.
// Every text goes through esc before any markup is added; a reply can never add its own HTML.
import {esc, highlight, langOf, LANG_NAME} from './hl.js';

// Bare addresses become links, without the punctuation that ends the sentence.
export function linkify(html) {
  return html.split(/(<a\b[^>]*>[\s\S]*?<\/a>|<code\b[^>]*>[\s\S]*?<\/code>)/).map((part, i) => i % 2 ? part : part.replace(
    /(^|[\s(\[>*_]|&quot;|&#39;|&lt;)((?:https?:\/\/|www\.)[^\s<]+)/g, (all, before, url) => {
      let tail = '';
      for (;;) {
        const m = url.match(/(?:[.,;:!?*_\]]|&quot;|&#39;|&gt;|\)(?![^(]*\())$/);
        if (!m || (m[0] === ')' && (url.match(/\(/g) || []).length >= (url.match(/\)/g) || []).length)) break;
        tail = m[0] + tail; url = url.slice(0, -m[0].length);
      }
      if (!/[\w/)]/.test(url.slice(-1))) return all;
      return `${before}<a href="${url.startsWith('www.') ? 'https://' + url : url}" target="_blank" rel="noopener">${url}</a>${tail}`;
    })).join('');
}

const FILE = /^[~.\w-]*\/[\w./-]+$|^[A-Za-z]:\\[^\s<>|"]+$|^[\w-]+\.(?:js|mjs|ts|py|sh|json|md|css|html|ya?ml|conf|txt|sql|ps1|cs|java|go|rs)$/;
function inline(text) {
  // Code spans are set aside first, so nothing inside them is read as bold, a link or a name.
  const spans = [];
  const html = esc(text)
    .replace(/`([^`]+)`/g, (all, code) => { spans.push(`<code${FILE.test(code) ? ' class="path" data-copy-path title="Click to copy"' : ''}>${code}</code>`); return `\u0000${spans.length - 1}\u0000`; })
    .replace(/\[([^\]]+)\]\((\/api\/(?:bots\/\d+\/download|documents\/[a-f0-9-]+\/export)(?:\?[^\s"'<>)]*)?)\)/g, '<a href="$2" download>$1</a>')
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|\s)@([A-Z][\w]*(?: [A-Z][\w]*)?)/g, '$1<strong class="mention">@$2</strong>');
  return linkify(html).replace(/\u0000(\d+)\u0000/g, (all, n) => spans[n] ?? '');
}

// Tables: a header row, a divider (|---|:---:|), then rows. A table wider than the chat scrolls on its own.
const DIVIDER = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const cells = line => line.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map(c => c.trim().replace(/\\\|/g, '|'));
function table(head, divider, rows) {
  const align = cells(divider).map(c => /^:-+:$/.test(c) ? 'center' : /-+:$/.test(c) ? 'right' : ''), columns = cells(head).length;
  const cell = (tag, c, i) => `<${tag}${align[i] ? ` style="text-align:${align[i]}"` : ''}>${inline(c ?? '')}</${tag}>`;
  return `<div class="md-table"><table><thead><tr>${cells(head).map((c, i) => cell('th', c, i)).join('')}</tr></thead>`
    + `<tbody>${rows.map(r => { const own = cells(r); return `<tr>${Array.from({length: columns}, (_, i) => cell('td', own[i], i)).join('')}</tr>`; }).join('')}</tbody></table></div>`;
}

const BULLET = /^\s*[-*] /, NUMBER = /^\s*\d{1,3}[.)] /, HEADING = /^(#{1,6})\s+(.+?)\s*#*$/;
function block(para) {
  const lines = para.split('\n');
  const at = lines.findIndex((l, i) => l.includes('|') && DIVIDER.test(lines[i + 1] || '') && cells(l).length >= 2 && cells(lines[i + 1]).length === cells(l).length);
  if (at >= 0) {
    let end = at + 2;
    while (end < lines.length && lines[end].includes('|')) end++;
    const before = lines.slice(0, at).join('\n'), after = lines.slice(end).join('\n');
    return (before.trim() ? block(before) : '') + table(lines[at], lines[at + 1], lines.slice(at + 2, end)) + (after.trim() ? block(after) : '');
  }
  const heading = lines[0].match(HEADING);
  if (heading) {
    const rest = lines.slice(1).join('\n'), tag = heading[1].length > 2 ? 'h4' : 'h3';
    return `<${tag}>${inline(heading[2])}</${tag}>` + (rest.trim() ? block(rest) : '');
  }
  const filled = lines.filter(l => l.trim());
  if (filled.length && filled.every(l => BULLET.test(l))) return '<ul>' + filled.map(l => `<li>${inline(l.replace(BULLET, ''))}</li>`).join('') + '</ul>';
  if (filled.length && filled.every(l => NUMBER.test(l))) return `<ol start="${parseInt(filled[0], 10)}">` + filled.map(l => `<li>${inline(l.replace(NUMBER, ''))}</li>`).join('') + '</ol>';
  return `<p>${inline(para).replace(/\n/g, '<br>')}</p>`;
}

// The words of a text on one line, for previews in lists: without the signs that only mean formatting.
export const plain = text => String(text ?? '').replace(/```[\w+#.-]*|\*\*|`|^#{1,6}\s+/gm, '').replace(/\s*\|(?:\s*:?-{2,}:?\s*\|)*\s*/g, ' ').replace(/\[([^\]]+)\]\([^)\s]+\)/g, '$1').replace(/\s+/g, ' ').trim();

export function md(source) {
  return String(source ?? '').split(/```/).map((part, i) => {
    if (!(i % 2)) return part.trim() ? part.trim().split(/\n{2,}/).map(block).join('') : '';
    const tag = (part.match(/^([\w+#.-]*)\n/) || [, ''])[1] ?? '', code = part.slice(tag.length).replace(/^\n/, '').replace(/\n$/, ''), lang = langOf(tag, code);
    return `<div class="codeblk"><div class="cb-head"><span>${esc(LANG_NAME[lang] || tag || 'Code')}</span><button type="button" class="cb-copy" data-copy-code>Copy</button></div><pre><code class="hl">${highlight(code, lang)}</code></pre></div>`;
  }).join('');
}
