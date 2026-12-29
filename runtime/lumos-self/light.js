// His light and what he feels belong together (the owner, 2026-12-29: "That seems like he isn't in sync with his mood and emotions"). Every movement
// has its feelings written down (moves.json of the animations, "feels": [[second, feeling, strength]]): the light shows them. He was never told, so he
// saw his own colors change and did not know why. Now he knows them, and they are really his: a movement moves his mood a little.
export const COLOR = {calm: 'blue', asleep: 'faint blue', startled: 'white', annoyed: 'red', happy: 'gold', sad: 'deep blue', shy: 'pink', curious: 'turquoise', proud: 'purple', thinking: 'violet'};
export const LEGEND = 'blue calm, faint blue asleep or sleepy, dim deep blue bored, strong deep blue sad, gold happy, red annoyed, turquoise curious, violet thinking, purple proud, pink shy, white startled';

// Only what can be read: [{at, feel, power}] in the order of the time.
export const feelsOf = m => (Array.isArray(m?.feels) ? m.feels : []).filter(f => Array.isArray(f) && Number.isFinite(f[0]) && COLOR[f[1]]).map(([at, feel, power = 1]) => ({at, feel, power: Number.isFinite(power) ? power : 1})).sort((a, b) => a.at - b.at);

export function lightWords(m) {
  const all = feelsOf(m).filter((f, i, a) => !i || a[i - 1].feel !== f.feel); if (!all.length) return '';
  if (m.loop || /^idle/.test(m.name ?? '')) return `Your light in it is ${COLOR[all[0].feel]}${all[0].feel === 'sad' ? ' and dim: that is how it looks when you are bored or quiet' : `: ${all[0].feel}`}, because you wait like this when you feel that way.`;
  return `Your light in it shows what you feel: ${all.map((f, i) => `${i ? (i === all.length - 1 && f.feel === 'calm' ? 'at the end ' : `from ${+f.at.toFixed(1)} s on `) : 'first '}${f.feel} (${COLOR[f.feel]})`).join(', ')}.`;
}

// What it does to his real mood: a little, at most this much for one movement. cheer: his mood; the others are drives.
const DOES = {happy: {cheer: .05}, sad: {cheer: -.04}, annoyed: {cheer: -.02, frustration: .04}, proud: {cheer: .02, pride: .04}, shy: {cheer: .01}, startled: {rest: -.04}};
export function moodOf(m) { const out = {cheer: 0, frustration: 0, pride: 0, rest: 0}; for (const f of feelsOf(m)) for (const [k, by] of Object.entries(DOES[f.feel] ?? {})) out[k] += by * Math.min(1.5, Math.max(0, f.power)); for (const k of Object.keys(out)) out[k] = Math.round(Math.max(-.08, Math.min(.08, out[k])) * 1000) / 1000; return out; }
