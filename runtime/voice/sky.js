// What the sky over the owner's place looks like now: the sun and the moon are calculated here, only the weather is
// asked for, from the US National Weather Service. The place goes nowhere else and is written to no log.
import * as sun from './sun.js';
import * as moon from './moon.js';

const API = 'https://api.weather.gov', HEADERS = {Accept: 'application/geo+json', 'User-Agent': 'LumosWeather/0.1 (self-hosted personal weather assistant)'};
const MIN = 60e3;

// 'storm', 'snow', 'rain', 'fog', 'cloudy' or 'clear' out of an observation of a weather station; null when it says nothing.
export function kindOf(o) {
  if (!o || typeof o !== 'object') return null;
  const now = (Array.isArray(o.presentWeather) ? o.presentWeather : []).filter(w => w && w.inVicinity !== true).map(w => String(w.weather ?? w.rawString ?? '')).join(' ');
  const text = (now + ' ' + String(o.textDescription ?? '')).toLowerCase().replace(/[^a-z]+/g, ' ');
  if (/thunder|lightning/.test(text)) return 'storm';
  if (/snow|sleet|ice pellets|ice crystals|flurr|blizzard|wintry/.test(text)) return 'snow';
  if (/rain|drizzle|shower|hail|spray/.test(text)) return 'rain';
  if (/fog|mist|haze|smoke/.test(text)) { const far = o.visibility?.value; if (typeof far !== 'number' || far < 3000) return 'fog'; }
  const layers = (Array.isArray(o.cloudLayers) ? o.cloudLayers : []).map(l => l?.amount);
  if (/overcast|mostly cloudy/.test(text) || /\bcloudy\b/.test(text.replace(/partly cloudy/g, '')) || layers.some(l => l === 'OVC' || l === 'BKN' || l === 'VV')) return 'cloudy';
  if (text.trim() || layers.length) return 'clear';
  return null;
}

// The scene for the screen, two letters: da day, sr sunrise, ss sunset, du dusk and dawn, n0 night without a moon,
// n1 to n7 night with the moon of this phase (n4 full); with d by day and n at night: c. clouds, r. rain, w. snow, t. thunderstorm, f. fog.
export function sceneOf(ms, place, kind) {
  const h = sun.height(ms, place), letter = {cloudy: 'c', rain: 'r', snow: 'w', storm: 't', fog: 'f'}[kind];
  if (letter) return letter + (h > -4 ? 'd' : 'n');
  if (h > 7) return 'da';
  if (h > -2.5) return sun.rising(ms, place) ? 'sr' : 'ss';
  if (h > -9) return 'du';
  return moon.height(ms, place) > 0 ? 'n' + Math.round(moon.phase(ms) * 8) % 8 : 'n0';
}

// The files of a movement in the light of a scene are named <movement>_<scene>.
export const SCENE = /^(da|sr|ss|du|n[0-7]|[crwtf][dn])$/;
export function partsOf(name) { const m = /^(.+)_([a-z0-9]{2})$/.exec(name); return m && SCENE.test(m[2]) ? {base: m[1], scene: m[2]} : {base: name, scene: null}; }

// The moment for what he does by himself (character.js), out of a scene.
export function momentOf(scene) {
  if (!scene) return null;
  return {c: 'cloudy', r: 'rain', w: 'snow', t: 'storm', f: 'fog'}[scene.length === 2 && /^[crwtf][dn]$/.test(scene) ? scene[0] : ''] || (['da', 'sr', 'ss'].includes(scene) ? 'sunny' : null);
}

// place: () => {latitude, longitude} or null. Nothing here ever throws or waits: now() answers from memory.
export function createSky({place, get = (url, o) => fetch(url, o), now = () => Date.now(), everyMs = 15 * MIN} = {}) {
  let station = null, stationFor = '', kind = null, seen = 0, timer = null, busy = false, asked = -Infinity, askedFor = '';
  const where = () => { try { const p = place(); return p && Number.isFinite(p.latitude) && Number.isFinite(p.longitude) && Math.abs(p.latitude) <= 90 && Math.abs(p.longitude) <= 180 ? {latitude: +p.latitude.toFixed(2), longitude: +p.longitude.toFixed(2)} : null; } catch { return null; } };
  const json = async path => { const r = await get(API + path, {headers: HEADERS, signal: AbortSignal.timeout(20000), redirect: 'follow'}); if (!r.ok) throw new Error('weather ' + r.status); return r.json(); };
  async function look() {
    const p = where();
    if (!p || busy) return;
    busy = true;
    const key = p.latitude + ',' + p.longitude;
    if (askedFor && askedFor !== key) kind = null; // another place: its weather is not known yet
    asked = now(); askedFor = key;
    try {
      if (stationFor !== key || !station) { const list = await json(`/points/${key}/stations`); station = (list.features || []).map(f => f?.properties?.stationIdentifier).filter(s => /^[A-Z0-9]{3,8}$/.test(s)).slice(0, 3); stationFor = key; }
      for (const s of station) {                      // the nearest one that has something new to say
        const o = (await json(`/stations/${s}/observations/latest`)).properties, at = Date.parse(o?.timestamp), k = kindOf(o);
        if (k && now() - at < 150 * MIN) { kind = k; seen = now(); break; }
      }
    } catch { /* without the weather service the sky is clear after a while */ } finally { busy = false; }
  }
  // Once a minute: is it time to ask again? Every 15 minutes; at once for another place; every two minutes while nobody knows the weather.
  async function check() {
    const p = where();
    if (!p) return;
    if (askedFor !== p.latitude + ',' + p.longitude || now() - asked >= (kind && now() - seen < 2 * everyMs ? everyMs : 2 * MIN)) await look();
  }
  return {
    look, check,
    start() { if (timer) return; check(); timer = setInterval(check, MIN); timer.unref?.(); },
    stop() { clearInterval(timer); timer = null; },
    // The weather, or null when nobody knows it (no place, or nothing new for three hours).
    kind: () => kind && now() - seen < 180 * MIN ? kind : null,
    // The scene, or null without a place: then the screen stays as it is.
    scene() { const p = where(); return p ? sceneOf(now(), p, this.kind()) : null; },
  };
}
