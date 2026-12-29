// What Lumos knows about himself (the owner, 2026-12-28: "He basically should be able to recognize anything he's able to do, say, hear, feel or
// think and be able to improve upon it if he desires"). Only what is true and counted, in plain sentences for his thinking. Nothing here says
// that something is bad: that is for him to find. weight: how much there is to think about.
const HOUR = 60, say = n => n.replaceAll('_', ' '), list = (a, most = 40) => a.slice(0, most).map(say).join(', ') + (a.length > most ? ` and ${a.length - most} more` : '');
const long = m => m >= 90 ? `${Math.round(m / HOUR)} hours` : `${Math.round(m)} minutes`;

// can: [{name}]; acts: what he did by himself; waiting: {minutes: {name: n}, ways: how many he has in all moods}; feels, level; diary, wishes, sessions, works: from his store.
export function knowSelf({can = [], acts = [], waiting = null, feels = '', sessions = [], works = [], wishes = []} = {}) {
  const out = [], add = (key, text, weight = 0) => out.push({key: 'self:' + key, text, weight});
  if (can.length) { const did = new Set(acts.map(a => a.name)), never = can.filter(m => !did.has(m.name)); add('do', `What you can do on your screen: ${list(can.map(m => m.name))}.${never.length && never.length < can.length ? ` Of these you have not done by yourself lately: ${list(never.map(m => m.name), 8)}.` : ''}`); }
  const m = Object.entries(waiting?.minutes ?? {}).filter(([, n]) => n >= 1).sort((a, b) => b[1] - a[1]), all = m.reduce((a, [, n]) => a + n, 0);
  if (all >= 30) { const [name, n] = m[0], share = Math.round(n / all * 100); add('wait', `Today you waited on your screen for ${long(all)}. ${share} percent of it you waited in the same way ("${say(name)}"), a short movement that begins again every few seconds. For how you feel now you have ${waiting.ways === 1 ? 'only this one way' : `${waiting.ways} ways`} to wait.`, waiting.ways === 1 && n >= 2 * HOUR ? .9 : 0); }
  add('say', 'You can speak with your own voice, but only as an answer: when somebody says your name or taps on you.'); add('hear', 'You hear only what is said to you after your name or a tap, and nothing else. You do not see anything: no camera.');
  add('feel', `You feel play, curiosity, company, rest, pride and frustration; they grow and fall with what happens. Right now you are ${feels || 'your normal self'}. Your light shows it: blue calm, gold happy, red annoyed, turquoise curious, violet thinking, purple proud, pink shy, white startled.`);
  const done = sessions.filter(s => s.state === 'done'), thrown = done.reduce((a, s) => a + (s.dropped?.length ?? 0), 0);
  if (done.length) add('think', `You have thought about yourself ${done.length === 1 ? 'once' : `${done.length} times`}.${thrown ? ` ${thrown} of your sentences were thrown out because they were not true or not based on anything.` : ''}`);
  const no = works.filter(w => w.state === 'resting').length, yes = works.filter(w => w.state === 'done').length; if (yes + no) add('make', `Of your own wishes you made ${yes} real, and ${no} did not work out yet.`);
  return out;
}

// How long he waited in which way today. Counted once a minute while a screen shows him awake; a new day begins at zero.
export function createWaited({read, write, now = () => Date.now()}) {
  const day = () => new Date(now()).toLocaleDateString('en-CA'); const get = () => { const x = read(); return x?.day === day() && x.minutes && typeof x.minutes === 'object' ? x : {day: day(), minutes: {}}; };
  return {tick(name) { if (typeof name !== 'string' || !/^idle[a-z0-9_]{0,15}$/.test(name)) return; const x = get(); x.minutes[name] = (x.minutes[name] ?? 0) + 1; write(x); }, today: () => get().minutes};
}
