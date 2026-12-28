// The sky over the owner's place. The expected times come from the US Naval Observatory and the National Weather Service for a neutral city, Denver.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as sun from '../runtime/voice/sun.js';
import * as moon from '../runtime/voice/moon.js';
import {createSky, kindOf, momentOf, partsOf, sceneOf} from '../runtime/voice/sky.js';

const place = {latitude: 39.74, longitude: -104.99}, near = (a, b, m, what) => assert.ok(Math.abs(a - b) <= m * 60e3, `${what}: ${new Date(a).toISOString()}`);
const at = (h, m = 0, d = 28, mo = 11, y = 2026) => Date.UTC(y, mo, d, h + 7, m); // Mountain Standard Time

test('sunrise and sunset', () => {
  const d = sun.day(at(12), place); near(d.rise, at(7, 20), 2, 'sunrise'); near(d.set, at(16, 43), 2, 'sunset');
  const june = sun.day(Date.UTC(2026, 5, 21, 19), place); near(june.rise, Date.UTC(2026, 5, 21, 11, 32), 2, 'in June'); near(june.set, Date.UTC(2026, 5, 22, 2, 31), 2, 'in June');
  const pole = sun.day(Date.UTC(2026, 5, 21, 12), {latitude: 80, longitude: 0}); assert.equal(pole.rise, null);
});

test('the phases of the moon, at most 20 minutes off', () => {
  for (const [t, p] of [[Date.UTC(2026, 11, 9, 0, 52), 0], [Date.UTC(2026, 11, 17, 5, 42), 0.25], [Date.UTC(2026, 11, 24, 1, 28), 0.5], [Date.UTC(2026, 11, 30, 18, 59), 0.75]]) {
    let d = moon.phase(t) - p; if (d > 0.5) d--; assert.ok(Math.abs(d * 29.53 * 1440) < 20, new Date(t).toISOString());
  }
  assert.ok(Math.abs(moon.lit(at(12)) - 0.71) < 0.02);
  const h = t => moon.height(t, place); assert.ok(h(at(22, 30)) < 0 && h(at(22, 55)) > 0, 'moonrise at 22:35'); assert.ok(h(at(10, 25)) > 0 && h(at(10, 50)) < 0, 'moonset at 10:38');
});

test('the scene of a clear day, and at night the moon only when it is up', () => {
  const s = (h, m) => sceneOf(at(h, m), place, 'clear');
  assert.deepEqual([s(3), s(7), s(8), s(12), s(16, 30), s(17, 10), s(20), s(23, 30)], ['n5', 'du', 'sr', 'da', 'ss', 'du', 'n0', 'n6']);
});

test('with weather it counts more than the sun', () => {
  for (const [k, d, n] of [['cloudy', 'cd', 'cn'], ['rain', 'rd', 'rn'], ['snow', 'wd', 'wn'], ['storm', 'td', 'tn'], ['fog', 'fd', 'fn']]) { assert.equal(sceneOf(at(12), place, k), d); assert.equal(sceneOf(at(22), place, k), n); }
  assert.equal(sceneOf(at(12), place, null), 'da');
});

test('what a station says', () => {
  const o = (text, more = {}) => kindOf({textDescription: text, presentWeather: [], ...more});
  assert.deepEqual(['Cloudy', 'Overcast', 'Mostly Cloudy', 'Partly Cloudy', 'Clear', 'Fair', 'Light Snow', 'Light Rain and Fog/Mist', 'Thunderstorm in Vicinity', 'Heavy Thunderstorms and Rain', 'Fog', ''].map(t => o(t)),
    ['cloudy', 'cloudy', 'cloudy', 'clear', 'clear', 'clear', 'snow', 'rain', 'storm', 'storm', 'fog', null]);
  assert.equal(o('', {presentWeather: [{weather: 'snow', intensity: 'light'}]}), 'snow'); assert.equal(o('Clear', {presentWeather: [{weather: 'snow', inVicinity: true}]}), 'clear');
  assert.equal(o('Haze', {visibility: {value: 9000}}), 'clear'); assert.equal(o('', {cloudLayers: [{amount: 'OVC'}]}), 'cloudy'); for (const x of [null, 5, {}, {presentWeather: 'x', cloudLayers: 3}]) assert.equal(kindOf(x), null);
});

test('the service: the nearest station with news, a broken service does no harm, no place asks nobody', async () => {
  const asked = []; let t = at(12), text = 'Light Snow', broken = false;
  const get = async url => { asked.push(url); if (broken) throw new Error('down'); const body = /stations$/.test(url) ? {features: [{properties: {stationIdentifier: 'KAAA'}}, {properties: {stationIdentifier: '../x'}}, {properties: {stationIdentifier: 'KBBB'}}]} : {properties: {timestamp: new Date(t - (/KAAA/.test(url) ? 300 : 20) * 60e3).toISOString(), textDescription: text}}; return {ok: true, json: async () => body}; };
  const s = createSky({place: () => ({latitude: 39.743456, longitude: -104.9876}), get, now: () => t});
  assert.equal(s.kind(), null); assert.equal(s.scene(), 'da'); await s.look(); assert.equal(s.kind(), 'snow'); assert.equal(s.scene(), 'wd');
  assert.ok(asked.every(u => u.startsWith('https://api.weather.gov/')) && asked[0].includes('39.74,-104.99') && !asked.some(u => u.includes('..')), 'only rounded, only to this service');
  broken = true; t += 60 * 60e3; await s.look(); assert.equal(s.kind(), 'snow'); t += 150 * 60e3; assert.equal(s.kind(), null, 'too old');
  const none = createSky({place: () => null, get: async () => assert.fail('nobody is asked')}); await none.look(); assert.equal(none.scene(), null);
  const odd = createSky({place: () => { throw new Error('x'); }}); assert.equal(odd.scene(), null);
});

test('names of files with a scene, and the moment of a scene', () => {
  assert.deepEqual(partsOf('idle_sleepy_n5'), {base: 'idle_sleepy', scene: 'n5'}); assert.deepEqual(partsOf('ball_td'), {base: 'ball', scene: 'td'});
  for (const n of ['ball', 'good_night', 'see_sun', 'x_n8', 'x_zz', 'da']) assert.equal(partsOf(n).scene, null, n);
  assert.deepEqual(['da', 'ss', 'du', 'n4', 'cd', 'cn', 'rd', 'wn', 'td', 'fn', null].map(momentOf), ['sunny', 'sunny', null, null, 'cloudy', 'cloudy', 'rain', 'snow', 'storm', 'fog', null]);
});

test('asked again in time: a place that is set later, a service that was down, else every 15 minutes', async () => {
  let t = at(12), place = null, down = false, asked = 0;
  const get = async url => { if (/latest/.test(url)) asked++; if (down) { asked++; throw new Error('down'); } return {ok: true, json: async () => /stations$/.test(url) ? {features: [{properties: {stationIdentifier: 'KAAA'}}]} : {properties: {timestamp: new Date(t).toISOString(), textDescription: 'Cloudy'}}}; };
  const s = createSky({place: () => place, get, now: () => t}), minute = async n => { for (let i = 0; i < n; i++) { t += 60e3; await s.check(); } };
  await s.check(); await minute(5); assert.equal(asked, 0, 'no place, nobody is asked');
  place = {latitude: 39.74, longitude: -104.99}; await minute(1); assert.equal(s.kind(), 'cloudy', 'at once when the place is there'); assert.equal(asked, 1);
  await minute(14); assert.equal(asked, 1); await minute(1); assert.equal(asked, 2, 'after 15 minutes');
  place = {latitude: 40, longitude: -75}; down = true; await minute(1); assert.equal(s.kind(), null, 'the weather of the old place is forgotten');
  asked = 0; await minute(6); assert.equal(asked, 3, 'every two minutes while it is not known'); down = false; await minute(2); assert.equal(s.kind(), 'cloudy');
});
