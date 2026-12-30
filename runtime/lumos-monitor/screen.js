// The window: draws him, plays his voice, and listens only while he shows that he listens.
import {after, readPack, createView, createFace, createLoud, eyeLight, fileFor} from '/face.js';

const $ = id => document.getElementById(id), button = $('lumos'), canvas = $('picture'), draw = canvas.getContext('2d', {willReadFrequently: true}), word = $('word'), topButton = $('top'), now = () => performance.now();
const view = createView(now()), face = createFace(), loud = createLoud(); let own = {}, cards = new Set(), link = null, wish = null;

// ---- the animations: read when they are needed; a few pictures ahead are unpacked, old ones are let go
const clips = new Map();
function clipOf(id, base) {
  if (!id) return null; const known = clips.get(id); if (known) { known.used = now(); return known.clip; }
  const e = {clip: null, used: now()}; clips.set(id, e);
  (async () => { try { const [kind, name] = id.split(':'), m = kind === 'own' ? own[name] : readPack(await (await fetch(`/move/${name}.pack`)).arrayBuffer())[name]; e.clip = {id, base, fps: m.fps, loop: m.loop, pictures: m.pictures, all: m.all, ways: m.ways, buffer: m.buffer, ready: new Map()}; } catch { clips.delete(id); } })();
  return null;
}
function picture(clip, i) {
  const near = [i]; for (let k = 0; k < 4; k++) near.push(after(clip, near.at(-1))); if (!clip.loop || !clip.ways?.out || i >= clip.pictures.length) { /* only the next ones */ } else near.push(clip.pictures.length + clip.ways.in + Math.ceil(i / clip.ways.every) % Math.ceil(clip.pictures.length / clip.ways.every) * clip.ways.out);
  for (const j of near) { if (!clip.ready.has(j)) { const p = clip.all[j], e = {bitmap: null}; clip.ready.set(j, e); createImageBitmap(new Blob([new Uint8Array(clip.buffer, p.at, p.size)], {type: 'image/jpeg'})).then(b => { if (clip.ready.get(j) === e) e.bitmap = b; else b.close(); }, () => clip.ready.delete(j)); } }
  if (clip.ready.size > 24) for (const [j, e] of clip.ready) if (!near.includes(j) && clip.ready.size > 12) { e.bitmap?.close(); clip.ready.delete(j); }
  return clip.ready.get(i)?.bitmap ?? null;
}
setInterval(() => { for (const [id, e] of clips) if (e.clip && now() - e.used > 60000) { for (const p of e.clip.ready.values()) p.bitmap?.close(); clips.delete(id); } }, 20000);

// ---- his voice
let audio = null, gain = null, ear = null, next = 0, sources = new Set(); const wave = new Float32Array(1024);
function sound() { if (!audio) { audio = new AudioContext({sampleRate: 24000}); gain = audio.createGain(); ear = audio.createAnalyser(); ear.fftSize = 1024; ear.connect(gain); gain.connect(audio.destination); } if (audio.state === 'suspended') audio.resume().catch(() => {}); return audio; }
function speak(buffer) {
  const a = sound(), x = new Int16Array(buffer), b = a.createBuffer(1, x.length, 24000), c = b.getChannelData(0); for (let i = 0; i < x.length; i++) c[i] = x[i] / 32768;
  const s = a.createBufferSource(); s.buffer = b; s.connect(ear); if (next < a.currentTime + .02) next = a.currentTime + .12; s.start(next); next += b.duration; sources.add(s); s.onended = () => sources.delete(s);
}
function silence() { for (const s of sources) { try { s.stop(); } catch { /* already over */ } } sources.clear(); next = 0; }
const speaking = () => !!audio && next > audio.currentTime;

// ---- the microphone: open only between "he listens" and "he does not listen any more", and only after the first click
let mic = null, opening = null, may = false;
async function openMic() {
  if (mic || opening || !may) return; opening = (async () => {
    const stream = await navigator.mediaDevices.getUserMedia({audio: {channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true}}), a = new AudioContext({sampleRate: 16000}); await a.audioWorklet.addModule('/mic.js');
    const from = a.createMediaStreamSource(stream), n = new AudioWorkletNode(a, 'pieces', {numberOfOutputs: 0}); n.port.onmessage = e => { if (link?.readyState === 1 && mic) link.send(e.data); }; from.connect(n); mic = {close() { n.port.onmessage = null; stream.getTracks().forEach(t => t.stop()); a.close(); }};
  })();
  try { await opening; } catch (e) { say(e.name === 'NotAllowedError' ? 'I may not use the microphone. You can allow it in the address bar.' : 'I do not find a microphone.'); send({type: 'abort'}); } finally { opening = null; }
  if (view.see(now()).mood !== 'listening') closeMic();
}
function closeMic() { mic?.close(); mic = null; }

// ---- Nimbus
const send = m => { if (link?.readyState === 1) link.send(JSON.stringify(m)); };
let told = '', note = 0; const say = (t, ms = 8000) => { word.textContent = told = t; note = now() + ms; };
function live() {
  link = new WebSocket(`ws://${location.host}/live`); link.binaryType = 'arraybuffer'; let gone = false;
  link.onmessage = e => {
    if (typeof e.data !== 'string') return speak(e.data); const m = JSON.parse(e.data), t = now();
    if (m.type === 'monitor') { if (m.cards) { cards = new Set(m.cards); for (const [id, x] of clips) if (id.startsWith('card:') && !cards.has(id.slice(5))) clips.delete(id); if (state !== 'on') wish = 'hello'; } state = m.state; code = m.code ?? ''; return; }
    if (m.type === 'tts' && m.state === 'start') { sound(); face.calm(t); }
    if (m.type === 'tts' && m.state === 'stop') { ends = m; return; }   // his mouth is quiet when the sound has been played, not when it has come
    if (m.type === 'llm' && ends && m.emotion !== 'idle') { view.message(ends, t); ends = null; }
    const play = view.message(m, t); if (play) wish = play;
  };
  link.onclose = e => { closeMic(); silence(); state = e.code === 4000 ? 'elsewhere' : 'gone'; gone = true; if (e.code !== 4000) setTimeout(live, 3000); };
  link.onerror = () => { if (!gone) link.close(); };
}
let state = 'off', code = '', ends = null;

function tap() {
  may = true; sound(); const t = now(), mood = view.see(t).mood; view.touch(t); if (state === 'elsewhere') return location.reload(); if (state !== 'on') return;
  if (mood === 'listening') send({type: 'listen', state: 'stop'}); else if (mood === 'talking' || mood === 'thinking') { silence(); send({type: 'abort'}); } else send({type: 'listen', state: 'start'});
}
button.onclick = tap;

// ---- every picture
let last = null, turn = 0; const run = w => { const mine = ++turn, step = () => { if (mine !== turn) return; w.requestAnimationFrame(step); paint(); }; w.requestAnimationFrame(step); };   // one window draws, never two
const work = new OffscreenCanvas(466, 466).getContext('2d');
function words(mood) {
  if (state === 'code') { const b = document.createElement('b'); b.textContent = code; word.replaceChildren('Confirm this code in the settings of Nimbus: ', b); told = ''; return; }
  const w = now() < note ? told : state === 'on' ? {listening: 'I am listening. Click when you are done.', thinking: 'I am thinking …', talking: 'Click to interrupt me.', asleep: 'Asleep. Click to talk to me.'}[mood] ?? 'Click me to talk.' : state === 'elsewhere' ? 'I am in another window. Click to get me back.' : 'I can not reach Nimbus. I keep trying.';
  if (w !== word.textContent) word.textContent = w; told = w;
}
function paint() {
  const t = now(); if (ends && !speaking()) { view.message(ends, t); ends = null; }
  const s = view.see(t); if (gain) gain.gain.value = s.volume / 100; if (s.mood === 'listening') { wish = null; face.calm(t); openMic(); } else if (mic) closeMic();
  face.loop(clipOf(fileFor(s.base, s.scene, cards, own) ?? fileFor(s.mood, s.scene, cards, own), s.base), t);
  if (wish) { const id = fileFor(wish, s.scene, cards, own), c = clipOf(id, wish); if (!id) wish = null; else if (c && picture(c, 0)) { face.play(c, t); wish = null; } }
  button.classList.toggle('on', s.mood === 'listening'); canvas.style.filter = s.light < 1 ? `brightness(${s.light})` : ''; words(s.mood);
  const f = face.next(t); if (!f) return; const e = clips.get(f.clip.id); if (e) e.used = t; const b = picture(f.clip, f.i); if (!b) return;   // a late one: the one before stays a moment longer
  const old = f.from && picture(f.from.clip, f.from.i); let level = 0; if (ear && speaking()) { ear.getFloatTimeDomainData(wave); level = loud(wave.subarray(0, 480)); }
  const same = f.clip.id + f.i + f.part + (level * 50 | 0); if (same === last) return; last = same;
  work.globalAlpha = 1; if (old && f.part < 1) { work.drawImage(old, old.width === 480 ? -6 : 0, 0); work.globalAlpha = f.part; } work.drawImage(b, b.width === 480 ? -6 : 0, 0);
  if (level > .01 && s.mood === 'talking') { const d = work.getImageData(0, 0, 466, 466), p = f.clip.all[f.i]; eyeLight(d.data, 466, 466, p.x, p.y, p.open, level); draw.putImageData(d, 0, 0); } else draw.drawImage(work.canvas, 0, 0);
}

// ---- a small window that stays above all others
if ('documentPictureInPicture' in window) {
  topButton.hidden = false; topButton.onclick = async () => {
    const w = await documentPictureInPicture.requestWindow({width: 320, height: 340}); for (const s of document.querySelectorAll('style')) w.document.head.append(s.cloneNode(true)); w.document.title = 'Lumos'; const home = $('stage'); w.document.body.append(home); topButton.hidden = true; run(w);
    w.addEventListener('pagehide', () => { document.body.prepend(home); topButton.hidden = false; run(window); });
  };
}
own = readPack(await (await fetch('/lumos.pack')).arrayBuffer()); live(); run(window);
window.lumos = {see: () => ({...view.see(now()), playing: face.playing(), state, cards: cards.size, clips: [...clips.keys()], mic: !!mic})};   // for looking at it from outside
