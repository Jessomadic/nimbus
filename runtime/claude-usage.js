// How much of the Claude plan is used. Claude Code answers "/usage" by itself, without a model and without cost, and it sends
// the same numbers along with every answer. Nimbus only starts the claude program for that and never touches the login:
// other programs may not take it over (https://code.claude.com/docs/en/legal-and-compliance).
import {launch} from './process.js';
import {config} from './config.js';
import {getSetting, setSetting} from '../db.js';

const FRESH = 5 * 60000, LABEL = {five_hour: '5-hour limit', seven_day: 'Weekly limit', seven_day_opus: 'Weekly Opus', seven_day_sonnet: 'Weekly Sonnet'};
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
// "Dec 31, 6:20pm (America/New_York)", "Jan 4, 2027, 3pm (…)" or "6:20pm (…)" as a time, or null.
export function resetTime(text, now = Date.now()) {
  const m = /(?:([A-Z][a-z]{2})[a-z]* (\d{1,2})(?:, (\d{4}))?(?:,| at) )?(\d{1,2})(?::(\d{2}))?\s?([ap]m)(?: \(([\w/+-]+)\))?/i.exec(text); if (!m) return null;
  const zone = m[7] || undefined, parts = at => { try { return Object.fromEntries(new Intl.DateTimeFormat('en-US', {timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric'}).formatToParts(at).map(p => [p.type, Number(p.value)])); } catch { return null; } };
  const here = parts(now); if (!here) return null; const month = m[1] ? MONTHS.indexOf(m[1].toLowerCase()) + 1 : here.month; if (!month) return null;
  const wall = year => Date.UTC(year, month - 1, m[2] ? Number(m[2]) : here.day, Number(m[4]) % 12 + (m[6].toLowerCase() === 'pm' ? 12 : 0), Number(m[5] || 0));
  const real = at => { const p = parts(at); return at - (Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - at); }; let at = real(wall(m[3] ? Number(m[3]) : here.year));
  if (!m[1] && at < now) at += 86400000; else if (!m[3] && at < now - 86400000 * 30) at = real(wall(here.year + 1)); return at;
}
export function readUsage(text, now = Date.now()) {
  const windows = []; for (const line of String(text).split('\n')) {
    const m = /^\s*Current (session|week)(?: \(([^)]+)\))?:?\s+(\d+(?:\.\d+)?)% used(.*)$/i.exec(line); if (!m) continue;
    const name = m[2] && !/all models/i.test(m[2]) ? 'Weekly ' + m[2].replace(/ only$/i, '') : '', at = resetTime(/resets (.+)$/i.exec(m[4])?.[1] || '', now);
    windows.push({label: m[1].toLowerCase() === 'session' ? LABEL.five_hour : name || LABEL.seven_day, used: Number(m[3]), resets: at ? new Date(at).toISOString() : null}); }
  return windows;
}

let last = null, asking = null, askedAt = 0, silent = '';
const known = () => { if (last) return last; try { last = JSON.parse(getSetting('claude_usage') || 'null'); } catch {} return last; };
function keep(windows, at = Date.now()) { last = {at, windows}; setSetting('claude_usage', JSON.stringify(last)); }
// From a rate_limit_event of a running answer (runtime/claude.js).
export function noteUsage(info) {
  const seen = Object.entries(info?.unifiedWindows || {}).filter(([k, w]) => LABEL[k] && Number.isFinite(w?.utilization)).map(([k, w]) => ({label: LABEL[k], used: Math.round(w.utilization * 1000) / 10, resets: Number.isFinite(w.resetsAt) ? new Date(w.resetsAt * 1000).toISOString() : null})); if (!seen.length) return;
  keep([...seen, ...(known()?.windows || []).filter(w => !seen.some(s => s.label === w.label))]);
}
async function ask({c = config(), spawnProcess = launch, bin, env}) {
  const args = ['-p', '/usage', '--output-format', 'json', '--max-turns', '1', '--model', 'haiku', '--tools', '', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--no-session-persistence', '--setting-sources', ''];
  const child = spawnProcess(bin, args, {env, stdio: ['ignore', 'pipe', 'pipe']}); let out = ''; child.stdout.on('data', d => { out = (out + d).slice(-200000); }); child.stderr?.resume?.(); const timer = setTimeout(() => { try { child.kill(); } catch {} }, 25000);
  const code = await new Promise(r => { child.on('error', () => r(-1)); child.on('close', r); }); clearTimeout(timer); let answer; try { answer = JSON.parse(out); } catch { throw new Error(`no answer (${code})`); }
  // An older Claude Code would take "/usage" for a question to the model. Then it is never asked again.
  if (answer.num_turns > 0 || answer.duration_api_ms > 0) { silent = 'This Claude Code cannot say how much is used'; throw new Error(silent); }
  const windows = readUsage(answer.result); if (!windows.length) throw new Error('the answer names no limits'); keep(windows);
}
// What is known at once; when that is older than five minutes, a new look begins behind it. Only pages that are open call this.
export function claudeUsage(options, now = Date.now()) {
  const have = known(); if (!asking && !silent && options?.bin && now - Math.max(have?.at || 0, askedAt) > FRESH) { askedAt = now; asking = ask(options).catch(error => console.error('Claude usage:', error.message)).finally(() => { asking = null; }); }
  // A window that has started again since is empty.
  return {at: have?.at || null, windows: (have?.windows || []).map(w => w.resets && Date.parse(w.resets) <= now ? {...w, used: 0, resets: null} : w), asking: !!asking};
}
export const usageSettled = () => asking || Promise.resolve();
export function forgetUsage() { last = null; askedAt = 0; silent = ''; setSetting('claude_usage', ''); }
