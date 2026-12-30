// The moon as it is now, calculated here (the main terms of Meeus, Astronomical Algorithms): good to about half a degree.
const rad = d => d * Math.PI / 180, deg = r => r * 180 / Math.PI, turn = d => ((d % 360) + 360) % 360;

function places(ms) {
  const n = ms / 86400e3 + 2440587.5 - 2451545, t = n / 36525;
  const l = 218.3164477 + 481267.88123421 * t, d = rad(297.8501921 + 445267.1114034 * t), m = rad(357.5291092 + 35999.0502909 * t), a = rad(134.9633964 + 477198.8675055 * t), f = rad(93.2720950 + 483202.0175233 * t);
  const long = l + 6.288774 * Math.sin(a) + 1.274027 * Math.sin(2 * d - a) + 0.658314 * Math.sin(2 * d) + 0.213618 * Math.sin(2 * a) - 0.185116 * Math.sin(m) - 0.114332 * Math.sin(2 * f)
    + 0.058793 * Math.sin(2 * d - 2 * a) + 0.057066 * Math.sin(2 * d - m - a) + 0.053322 * Math.sin(2 * d + a) + 0.045758 * Math.sin(2 * d - m) - 0.040923 * Math.sin(m - a) - 0.034720 * Math.sin(d) - 0.030383 * Math.sin(m + a);
  const lat = 5.128122 * Math.sin(f) + 0.280602 * Math.sin(a + f) + 0.277693 * Math.sin(a - f) + 0.173237 * Math.sin(2 * d - f) + 0.055413 * Math.sin(2 * d - a + f) + 0.046271 * Math.sin(2 * d - a - f);
  const sun = 280.46646 + 36000.76983 * t + 1.914602 * Math.sin(m) + 0.019993 * Math.sin(2 * m);
  return {n, long, lat, sun};
}

// 0 new, 0.25 first quarter (grows, light from the right in the north), 0.5 full, 0.75 last quarter.
export function phase(ms) { const {long, sun} = places(ms); return turn(long - sun) / 360; }

// How much of the disc is lit, 0 to 1.
export function lit(ms) { const {long, lat, sun} = places(ms); return (1 - Math.cos(rad(lat)) * Math.cos(rad(long - sun))) / 2; }

// Its height over the horizon in degrees, seen from the surface of the earth.
export function height(ms, {latitude, longitude}) {
  const {n, long, lat} = places(ms), e = rad(23.4393 - 3.563e-7 * n), l = rad(long), b = rad(lat);
  const right = Math.atan2(Math.sin(l) * Math.cos(e) - Math.tan(b) * Math.sin(e), Math.cos(l)), decl = Math.asin(Math.sin(b) * Math.cos(e) + Math.cos(b) * Math.sin(e) * Math.sin(l));
  const angle = rad(280.46061837 + 360.98564736629 * n + longitude) - right;
  const h = Math.asin(Math.sin(rad(latitude)) * Math.sin(decl) + Math.cos(rad(latitude)) * Math.cos(decl) * Math.cos(angle));
  return deg(h) - 0.95 * Math.cos(h); // the moon is near: from the surface it stands a little lower
}
