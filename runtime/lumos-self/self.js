// What Lumos knows about himself (the owner, 2026-12-28: "He basically should be able to recognize anything he's able to do, say, hear, feel or
// think and be able to improve upon it if he desires"). Only what is true and counted, in plain sentences for his thinking. Nothing here says
// that something is bad: that is for him to find. weight: how much there is to think about.
import {LEGEND, BODY} from './light.js';
const HOUR = 60, say = n => n.replaceAll('_', ' '), list = (a, most = 40) => a.slice(0, most).map(say).join(', ') + (a.length > most ? ` and ${a.length - most} more` : '');
const long = m => m >= 90 ? `${Math.round(m / HOUR)} hours` : `${Math.round(m)} minutes`;

// can: [{name}]; acts: what he did by himself; waiting: {minutes: {name: n}, ways: how many he has in all moods}; feels, level; diary, wishes, sessions, works: from his store.
export function knowSelf({can = [], acts = [], waiting = null, feels = '', sessions = [], works = [], wishes = [], lessons = [], web = false, eyes = false} = {}) {
  const out = [], add = (key, text, weight = 0) => out.push({key: 'self:' + key, text, weight});
  if (can.length) { const did = new Set(acts.map(a => a.name)), never = can.filter(m => !did.has(m.name)); add('do', `What you can do on your screen${can.some(m => m.about) ? ', and what it shows (from the descriptions' + (eyes ? '; how it really looks you can see for yourself)' : ')') : ''}: ${can.some(m => m.about) ? can.map(m => `${say(m.name)}${m.about ? ` (${m.about})` : ''}`).join('; ') : list(can.map(m => m.name))}.${never.length && never.length < can.length ? ` Of these you have not done by yourself lately: ${list(never.map(m => m.name), Infinity)}.` : ''}`); }
  const m = Object.entries(waiting?.minutes ?? {}).filter(([, n]) => n >= 1).sort((a, b) => b[1] - a[1]), all = m.reduce((a, [, n]) => a + n, 0);
  if (all >= 30) { const [name, n] = m[0], share = Math.round(n / all * 100); add('wait', `Today you waited on your screen for ${long(all)}. ${share} percent of it you waited in the same way ("${say(name)}"), a short movement that begins again every few seconds. For how you feel now you have ${waiting.ways === 1 ? 'only this one way' : `${waiting.ways} ways`} to wait.`, waiting.ways === 1 && n >= 2 * HOUR ? .9 : 0); }
  add('say', 'You can speak with your own voice, but only as an answer: when somebody says your name or taps on you.'); add('hear', 'You hear only what is said to you after your name or a tap, and nothing else. ' + (eyes ? 'You do not see the room: you have no camera. Your own screen you can watch.' : 'You do not see anything: no camera.'));
  add('body', BODY);
  add('feel', `You feel play, curiosity, company, rest, pride and frustration; they grow and fall with what happens. Right now you are ${feels || 'your normal self'}. Your light shows what you feel: ${LEGEND}. While you wait it shows your mood; in a movement it shows what you feel at that moment of it, and that moves your mood a little.`);
  const done = sessions.filter(s => s.state === 'done'), thrown = done.reduce((a, s) => a + (s.dropped?.length ?? 0), 0);
  const last = done.reduce((a, s) => !a || s.at > a.at ? s : a, null)?.dropped;
  if (done.length) add('think', `You have thought about yourself ${done.length === 1 ? 'once' : `${done.length} times`}.${thrown ? ` ${thrown}${thrown === 1 ? ' of your sentences was' : ' of your sentences were'} thrown out.${last?.length ? ` The last time: ${last.map(d => `"${String(d.text).slice(0, 160)}" (${d.why})`).join('; ')}.` : ''}` : ''}`);
  add('can', 'You can have new movements for your screen made, and make the ones you have better: when a wish is strong enough and nobody needs you, you plan it and a helper builds it. ' + (eyes ? 'And you can watch your own screen while something runs on it, and look at every movement of yours later: the whole or only a part of it, picture by picture.' : 'You can not watch your own screen.'));
  if (web) add('web', 'When you are curious you can look things up on the internet by yourself: you search, read a few pages and keep what you learned. You can only read there.');
  const no = works.filter(w => w.state === 'resting').length, yes = works.filter(w => w.state === 'done').length; if (yes + no) add('make', `Of your own wishes you made ${yes} real, and ${no} did not work out yet.`);
  // What somebody else made different in his own work, and why (the owner, 2026-12-28: it has to be explained to him). It stays his: he may see it another way.
  for (const l of lessons.slice(-2)) add('learned:' + l.name, `Your own animation "${say(l.name)}" was finished by a helper with a bigger model. What it changed: ${l.changed.slice(0, 3).map(c => `${c.what} (because: ${c.why})`).join('; ')}. What was good in yours and stayed: ${l.kept.slice(0, 2).join('; ')}. It is still yours: you may agree, or like your own way more and make it different again.`, .6);
  return out;
}

// The lessons about works of his that ended after the last time he thought. read(name): what the tool of the animations kept, oldest first.
export function freshLessons(works, since, read) {
  return works.filter(w => w.state === 'done' && w.name && w.ended > since).flatMap(w => { let a = []; try { a = read(w.name).filter(l => l.at >= w.at && Array.isArray(l.changed) && Array.isArray(l.kept)); } catch { /* none */ } return a.length ? [{name: w.name, changed: a.flatMap(l => l.changed), kept: a.flatMap(l => l.kept)}] : []; });
}

// How long he waited in which way today. Counted once a minute while a screen shows him awake; a new day begins at zero.
export function createWaited({read, write, now = () => Date.now()}) {
  const day = () => new Date(now()).toLocaleDateString('en-CA'); const get = () => { const x = read(); return x?.day === day() && x.minutes && typeof x.minutes === 'object' ? x : {day: day(), minutes: {}}; };
  return {tick(name) { if (typeof name !== 'string' || !/^idle[a-z0-9_]{0,15}$/.test(name)) return; const x = get(); x.minutes[name] = (x.minutes[name] ?? 0) + 1; write(x); }, today: () => get().minutes};
}
