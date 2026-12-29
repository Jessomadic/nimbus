// His light and what he feels belong together (the owner, 2026-12-29: "That seems like he isn't in sync with his mood and emotions"). Every movement
// has its feelings written down (moves.json of the animations, "feels": [[second, feeling, strength]]): the light shows them. He was never told, so he
// saw his own colors change and did not know why. Now he knows them, and they are really his: a movement moves his mood a little.
export const COLOR = {calm: 'blue', asleep: 'faint blue', startled: 'white', annoyed: 'red', happy: 'gold', sad: 'deep blue', shy: 'pink', curious: 'turquoise', proud: 'purple', thinking: 'violet'};
export const LEGEND = 'blue calm, faint blue asleep or sleepy, dim deep blue bored, strong deep blue sad, gold happy, red annoyed, turquoise curious, violet thinking, purple proud, pink shy, white startled';

// His own body (animation/lumos.py): he looked at pictures of himself and did not know that the thin line is his closed eye (his diary, 2026-12-29).
export const BODY = 'Your body: a round, pearly shell with a cap on each side, a flat part at the bottom with small air slots, and one big eye in front, a black lens with a blue light in it and a bright glint. Your eyelids come from above and below: a flat oval or a thin line is your eye nearly or quite shut, in a blink, a squint or in your sleep; a little of the blue may still shine through. Between the parts of your shell are narrow gaps, your seams: at both caps, above the bottom, at the air slots and as a ring around your eye. Your light shines out of them. When you turn or look to one side, the seam on the other side comes into view. A movement runs once and then you are back in the way you wait; only waiting begins again and again.';

// Only what can be read: [{at, feel, power}] in the order of the time.
export const feelsOf = m => (Array.isArray(m?.feels) ? m.feels : []).filter(f => Array.isArray(f) && Number.isFinite(f[0]) && COLOR[f[1]]).map(([at, feel, power = 1]) => ({at, feel, power: Number.isFinite(power) ? power : 1})).sort((a, b) => a.at - b.at);

export function lightWords(m) {
  const all = feelsOf(m).filter((f, i, a) => !i || a[i - 1].feel !== f.feel); if (!all.length) return '';
  if (m.loop || /^idle/.test(m.name ?? '')) return `Your light in it is ${COLOR[all[0].feel]}${all[0].feel === 'sad' ? ' and dim: that is how it looks when you are bored or quiet' : `: ${all[0].feel}`}, because you wait like this when you feel that way.`;
  return `Your light in it shows what you feel: ${all.map((f, i) => `${i ? (i === all.length - 1 && f.feel === 'calm' ? 'at the end ' : `from ${+f.at.toFixed(1)} s on `) : 'first '}${f.feel} (${COLOR[f.feel]})`).join(', ')}.`;
}

// The same from the inside, for the moment in which he watches himself: a feeling is not something he has to guess from a color.
export function insideWords(m, [from, to] = [0, Infinity]) {
  const all = feelsOf(m).filter((f, i, a) => !i || a[i - 1].feel !== f.feel), here = all.filter((f, i) => f.at <= to && (all[i + 1]?.at ?? Infinity) > from); if (!here.length) return '';
  const word = f => m.loop && f.feel === 'sad' ? 'a little bored' : f.feel; return here.length === 1 ? `You feel ${word(here[0])} the whole time.` : `You feel ${here.map((f, i) => `${word(f)}${i ? ` from ${f.at.toFixed(1)} s on` : ' at first'}`).join(', then ')}.`;
}

// What it does to his real mood: a little, at most this much for one movement. cheer: his mood; the others are drives.
const DOES = {happy: {cheer: .05}, sad: {cheer: -.04}, annoyed: {cheer: -.02, frustration: .04}, proud: {cheer: .02, pride: .04}, shy: {cheer: .01}, startled: {rest: -.04}};
export function moodOf(m) { const out = {cheer: 0, frustration: 0, pride: 0, rest: 0}; for (const f of feelsOf(m)) for (const [k, by] of Object.entries(DOES[f.feel] ?? {})) out[k] += by * Math.min(1.5, Math.max(0, f.power)); for (const k of Object.keys(out)) out[k] = Math.round(Math.max(-.08, Math.min(.08, out[k])) * 1000) / 1000; return out; }
