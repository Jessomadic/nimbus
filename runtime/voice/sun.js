// Where the sun is, calculated here (the equations of the NOAA solar calculator), without asking anybody.
const rad = d => d * Math.PI / 180, deg = r => r * 180 / Math.PI;

function sun(ms) {
  const t = (ms / 86400e3 + 2440587.5 - 2451545) / 36525; // Julian centuries since 2000
  const l = (280.46646 + t * (36000.76983 + t * 0.0003032)) % 360, m = 357.52911 + t * (35999.05029 - 0.0001537 * t);
  const e = 0.016708634 - t * (0.000042037 + 0.0000001267 * t);
  const c = Math.sin(rad(m)) * (1.914602 - t * (0.004817 + 0.000014 * t)) + Math.sin(rad(2 * m)) * (0.019993 - 0.000101 * t) + Math.sin(rad(3 * m)) * 0.000289;
  const node = rad(125.04 - 1934.136 * t), long = l + c - 0.00569 - 0.00478 * Math.sin(node);
  const tilt = 23 + (26 + (21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60) / 60 + 0.00256 * Math.cos(node);
  const y = Math.tan(rad(tilt / 2)) ** 2;
  const equation = 4 * deg(y * Math.sin(2 * rad(l)) - 2 * e * Math.sin(rad(m)) + 4 * e * y * Math.sin(rad(m)) * Math.cos(2 * rad(l)) - 0.5 * y * y * Math.sin(4 * rad(l)) - 1.25 * e * e * Math.sin(2 * rad(m)));
  return {declination: Math.asin(Math.sin(rad(tilt)) * Math.sin(rad(long))), equation}; // radians, minutes
}

// The height of the middle of the sun over the horizon in degrees, without the bending of the light.
export function height(ms, {latitude, longitude}) {
  const {declination, equation} = sun(ms), minutes = (ms % 86400e3) / 60e3;
  const angle = rad((minutes + equation + 4 * longitude) / 4 - 180);
  return deg(Math.asin(Math.sin(rad(latitude)) * Math.sin(declination) + Math.cos(rad(latitude)) * Math.cos(declination) * Math.cos(angle)));
}

// Is it before noon there (the sun rises) or after?
export function rising(ms, place) { return height(ms + 60e3, place) > height(ms, place); }

// Sunrise and sunset of the day around this noon (ms of any time of the day), or null in polar day and night.
export function day(ms, place) {
  const noonOf = at => { const d = Math.floor((at + place.longitude * 240e3) / 86400e3) * 86400e3; let n = d + 43200e3 - place.longitude * 240e3; n -= sun(n).equation * 60e3; return n; };
  const noon = noonOf(ms), find = side => {
    let t = noon + side * 6 * 3600e3;
    for (let i = 0; i < 5; i++) {
      const {declination, equation} = sun(t), cos = (Math.sin(rad(-0.833)) - Math.sin(rad(place.latitude)) * Math.sin(declination)) / (Math.cos(rad(place.latitude)) * Math.cos(declination));
      if (Math.abs(cos) > 1) return null;
      t = Math.floor((noon + place.longitude * 240e3) / 86400e3) * 86400e3 + (720 - 4 * place.longitude - equation) * 60e3 + side * deg(Math.acos(cos)) * 4 * 60e3;
    }
    return t;
  };
  return {rise: find(-1), noon, set: find(1)};
}
