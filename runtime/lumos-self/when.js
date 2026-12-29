// Time in words for him (the owner, 2026-12-29: "does he not have an understanding of what today is"). A memory of "Tue 10:25 AM" says nothing to
// somebody who is not told that it is Tuesday, so he always knows what moment it is, and near memories say today and yesterday.
const time = ms => new Date(ms).toLocaleTimeString('en-US', {hour: 'numeric', minute: '2-digit'}), midnight = ms => new Date(ms).setHours(0, 0, 0, 0);
export const when = (ms, now = Date.now()) => {
  const days = Math.round((midnight(now) - midnight(ms)) / 864e5), other = new Date(ms).getFullYear() === new Date(now).getFullYear() ? {} : {year: 'numeric'};
  return `${days === 0 ? 'today' : days === 1 ? 'yesterday' : new Date(ms).toLocaleDateString('en-US', {weekday: 'short', month: 'short', day: 'numeric', ...other})} ${time(ms)}`;
};
export const rightNow = (now = Date.now()) => `Right now it is ${new Date(now).toLocaleDateString('en-US', {weekday: 'long', month: 'long', day: 'numeric', year: 'numeric'})}, ${time(now)}.`;
// The same thoughts with the moment in front.
export const withNow = (messages, now) => { const [first, ...rest] = messages, said = rightNow(now); return first?.role === 'system' ? [{...first, content: `${said}\n${first.content}`}, ...rest] : [{role: 'system', content: said}, ...messages]; };
