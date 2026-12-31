// The strip along the bottom on a computer: how much of the plans is left, and when they start again.
// Adapted from Nimbus by Brandon-Rios (MIT, see vendor/nimbus-upstream-LICENSE.txt), version 2.11.1.
// It says only what Nimbus knows (runtime/planusage.js, runtime/claude-usage.js). Without any answer there is no strip,
// and it takes no room.
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
const SHORT = {'5-hour limit': '5-hour', 'Weekly limit': 'Weekly'};

export function resetsIn(iso, now = Date.now()) {
  const minutes = Math.max(0, Math.round((new Date(iso) - now) / 60000));
  if (minutes < 60) return `in ${minutes}m`;
  if (minutes < 48 * 60) return `in ${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  return new Date(iso).toLocaleDateString([], {weekday: 'short', hour: 'numeric', minute: '2-digit'});
}

// plan: GET /api/plan-usage, claude: GET /api/claude/status (either may be null), model: the first model of the open agent.
export function stripHtml({plan, claude, model = '', now = Date.now()}) {
  const parts = [], bar = (name, w) => {
    const used = Math.min(100, Math.max(0, Number(w.used) || 0)), left = 100 - Math.round(used), level = used >= 90 ? 'hot' : used >= 70 ? 'warm' : '', reset = w.resets ? resetsIn(w.resets, now) : '';
    parts.push(`<span class="ub-win ${level}" title="${esc(`${name}, ${w.label}: ${Math.round(used)}% used${reset ? ', starts again ' + reset : ''}`)}"><span class="ub-name">${name} ${esc(SHORT[w.label] || w.label)}</span><span class="ub-track" aria-hidden="true"><i style="width:${used}%"></i></span><b>${left}% left</b>${reset ? `<span class="ub-reset">resets ${esc(reset)}</span>` : ''}</span>`);
  }
  if (plan?.ok) for (const w of plan.windows || []) bar('ChatGPT', w);
  const numbers = claude?.enabled !== false && claude?.ok ? claude.usage?.windows || [] : [];
  if (claude?.enabled !== false && claude?.limited) {
    const until = Number(claude.limitedUntil) > now ? new Date(Number(claude.limitedUntil)).toLocaleTimeString([], {hour: 'numeric', minute: '2-digit'}) : '';
    parts.push(`<span class="ub-win hot" title="Claude answers again when the limit is over; until then agents use the next model in their order"><span class="ub-name">Claude</span><b>limit reached</b>${until ? `<span class="ub-reset">until ${esc(until)}</span>` : ''}</span>`);
  } else if (numbers.length) for (const w of numbers) bar('Claude', w);
  else if (claude?.enabled !== false && claude?.ok) parts.push('<span class="ub-win" title="Claude is connected; how much is used is not known yet"><span class="ub-name">Claude</span><b>available</b></span>');
  return parts.length ? `<span class="ub-model">${esc(model)}</span>${parts.join('')}` : '';
}

// draw() says true when the strip came or went, because the page then has less or more room.
export function createUsageStrip({state, open}) {
  let shown = '';
  return function draw() {
    const html = stripHtml(state());
    let bar = document.getElementById('usage-strip'); const changed = !!bar !== !!html;
    document.documentElement.classList.toggle('has-ub', !!html);
    if (!html) { bar?.remove(); shown = ''; return changed; }
    if (!bar) {
      bar = document.createElement('button'); bar.id = 'usage-strip'; bar.type = 'button'; bar.setAttribute('aria-label', 'Plan usage. Open activity');
      bar.addEventListener('click', event => { event.stopPropagation(); open(); });
      document.body.append(bar); shown = '';
    }
    if (html !== shown) { shown = html; bar.innerHTML = html; }
    return changed;
  };
}
