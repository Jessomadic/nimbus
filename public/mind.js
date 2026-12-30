// The map of his mind, seen from behind through his shell. What is a neuron and what a connection says runtime/lumos-self/mind.js: only what he used and
// named himself. Here it gets its place, its light and its time. A place never changes any more: new things grow beside the old ones.
export const LIGHT = {curious: [.18, .95, .8], bored: [.36, .46, .95], happy: [1, .72, .22], annoyed: [1, .36, .27], proud: [.75, .45, 1], shy: [1, .45, .62], thinking: [.62, .55, 1], calm: [.32, .68, 1], '': [.86, .82, .95]};
export const KINDS = {
  thought: {name: 'Thoughts', one: 'A thought', size: .026, room: .1}, wish: {name: 'Wishes', one: 'A wish', size: .058, room: .24, light: [.93, .84, 1]}, question: {name: 'Questions', one: 'A question to the internet', size: .046, room: .2, light: [.45, .86, 1]},
  fact: {name: 'What he learned', one: 'Something he learned', size: .0105, room: .045, light: [.6, .85, .95]}, sight: {name: 'Watching himself', one: 'He watched himself', size: .04, room: .15, light: [.7, 1, .88]}, hike: {name: 'Research hikes', one: 'A research hike', size: .07, room: .3, light: [1, .8, .36]}, insight: {name: 'What he understood', one: 'Something he understood', size: .036, room: .13, light: [1, .88, .6]}, movement: {name: 'Movements', one: 'A movement of his', size: .034, room: .15, light: [.95, .8, .92]}, self: {name: 'About himself', one: 'Something he knows about himself', size: .044, room: .2, light: [.8, .78, .95]},
};
const HOME = {thought: [.1, .2, .1], wish: [.05, .32, 0], question: [-.55, .05, 0], hike: [-.3, .42, .1], insight: [-.25, .35, .1], fact: [-.55, .05, 0], sight: [.58, -.1, .05], movement: [.3, -.5, .05], self: [-.02, -.2, -.05]};
// Always the same numbers for the same neuron.
export function dice(id) { let h = 2166136261; for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619); return () => { h = Math.imul(h ^ (h >>> 15), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909); return ((h ^= h >>> 16) >>> 0) / 4294967296; }; }

// In the order in which they came. Each one goes between those it is connected with and keeps a little distance.
export function place(nodes, links) {
  const near = nodes.map(() => []), at = [], cells = new Map(), CELL = .2, key = (x, y, z) => `${Math.floor(x / CELL)},${Math.floor(y / CELL)},${Math.floor(z / CELL)}`; for (const l of links) { near[l.to].push(l.from); near[l.from].push(l.to); }
  nodes.forEach((n, i) => {
    const r = dice(n.id), way = () => { const z = r() * 2 - 1, a = r() * Math.PI * 2, s = Math.sqrt(1 - z * z); return [s * Math.cos(a), z, s * Math.sin(a)]; }, old = near[i].filter(k => k < i), home = HOME[n.kind] ?? [0, 0, 0], room = (KINDS[n.kind]?.room ?? .08) * Math.min(1, Math.cbrt(500 / (i + 1))), w = way(); let p;
    if (n.kind === 'fact' && old.length) { const o = at[old[0]], k = near[old[0]].filter(q => q < i && nodes[q].kind === 'fact').length, d = .1 + .035 * Math.cbrt(k); p = o.map((v, q) => v + w[q] * d); }
    else if (old.length) { const m = [0, 1, 2].map(q => old.reduce((a, k) => a + at[k][q], 0) / old.length), pull = n.kind === 'thought' ? .1 : .6, out = n.kind === 'thought' ? .34 : .34; p = m.map((v, q) => v * (1 - pull) + home[q] * pull + w[q] * out); }
    else p = home.map((v, q) => v + w[q] * .36);
    for (let turn = 0; turn < 24; turn++) {
      const push = [0, 0, 0], [cx, cy, cz] = p.map(v => Math.floor(v / CELL)); let hit = 0;
      for (let x = cx - 1; x <= cx + 1; x++) for (let y = cy - 1; y <= cy + 1; y++) for (let z = cz - 1; z <= cz + 1; z++) for (const k of cells.get(`${x},${y},${z}`) ?? []) { const d = p.map((v, q) => v - at[k][q]), l = Math.hypot(...d) || 1e-4, need = (room + (KINDS[nodes[k].kind]?.room ?? .08) * .6) * .95; if (l < need) { hit++; for (let q = 0; q < 3; q++) push[q] += d[q] / l * (need - l) * .55; } }
      p = p.map((v, q) => v + push[q]); if (p[1] < -.6) p[1] = -.6; const l = Math.hypot(...p); if (l > .87) p = p.map(v => v * .87 / l); if (!hit) break;
    }
    at.push(p); const c = key(...p); if (!cells.has(c)) cells.set(c, []); cells.get(c).push(i);
  });
  return at;
}
// What led to it and what came out of it, over all his own connections up to this time.
export function pathOf(i, links, now = Infinity) {
  const run = (from, to) => { const seen = new Map([[i, 0]]), next = [i]; while (next.length) { const k = next.shift(); for (const l of links) if (l[from] === k && l.uses[0] <= now && !seen.has(l[to])) { seen.set(l[to], seen.get(k) + 1); next.push(l[to]); } } seen.delete(i); return seen; };
  return {before: run('to', 'from'), after: run('from', 'to')};
}
// How a wish stood at a time: its strength and what became of it.
export function wishAt(n, now) { let s = .4, state = 'alive'; for (const h of n.history ?? []) if (h.at <= now) { s = Math.max(0, Math.min(1, s + h.by)); state = h.state ?? state; } return {strength: s, state}; }
// How far away each one is from the chosen one, over his own connections: one click must not light up half of his mind.
export const steps = (path, i, chosen) => i === chosen ? 0 : Math.min(path.before.get(i) ?? Infinity, path.after.get(i) ?? Infinity);
// What stands in the list, the newest first. Single facts only when somebody searches; they stand with their question.
export const GROUPS = {new: ['New', null], hike: ['Hikes', ['hike', 'insight']], learned: ['Learned', ['question', 'insight']], thought: ['Thoughts', ['thought']], wish: ['Wishes', ['wish']], self: ['Himself', ['sight', 'movement', 'self']]};
export function listed(nodes, {group = 'new', find = '', isNew = () => false, until = nodes.length} = {}) {
  const w = find.toLowerCase().split(/\s+/).filter(Boolean), kinds = GROUPS[group]?.[1], out = [];
  for (let i = Math.min(until, nodes.length) - 1; i >= 0; i--) { const n = nodes[i]; if (w.length) { const t = `${n.label} ${n.text ?? ''} ${n.because ?? ''}`.toLowerCase(); if (w.every(x => t.includes(x))) out.push(i); } else if (n.kind !== 'fact' && (group === 'new' ? isNew(n) : kinds?.includes(n.kind))) out.push(i); }
  return out;
}
export const upTo = (list, t) => { let a = 0, b = list.length; while (a < b) { const m = a + b >> 1; if (list[m] <= t) a = m + 1; else b = m; } return a; };

if (typeof document !== 'undefined' && document.getElementById('mind')) start();
function start() {
  const $ = id => document.getElementById(id), canvas = $('mind'), gl = canvas.getContext('webgl2', {alpha: true, antialias: true, premultipliedAlpha: true}), calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const tell = t => { $('nothing').textContent = t; $('nothing').hidden = !t; }; if (!gl) return tell('This browser can not draw it, because WebGL 2 is switched off here. Try Chrome, Edge or Safari.');
  const el = (tag, text, more = {}) => Object.assign(document.createElement(tag), text === undefined ? {} : {textContent: text}, more), css = c => `rgb(${c.map(v => Math.round(v * 255)).join()})`, STATES = {alive: 'He wants it', doing: 'He is working on it', resting: 'Resting for now', fulfilled: 'It came true', let_go: 'He let it go'};
  const clock = at => new Date(at).toLocaleTimeString([], {hour: 'numeric', minute: '2-digit'}), day = at => new Date(at).toLocaleDateString([], {weekday: 'long', month: 'long', day: 'numeric'});
  let nodes = [], links = [], sessions = [], at = [], times = [], mark = '', T = 0, goal = null, playing = 0, chosen = -1, path = null, hidden = new Set(), dirty = true, colors = [];

  // ---- drawing
  const shader = (v, f) => { const p = gl.createProgram(); for (const [t, s] of [[gl.VERTEX_SHADER, v], [gl.FRAGMENT_SHADER, f]]) { const x = gl.createShader(t); gl.shaderSource(x, '#version 300 es\nprecision highp float;\n' + s); gl.compileShader(x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(x)); gl.attachShader(p, x); } gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p)); const u = {}; for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i++) { const n = gl.getActiveUniform(p, i).name; u[n] = gl.getUniformLocation(p, n); } return {p, u}; };
  const FAR = 'float far(vec4 c){return clamp(1.45-(c.w-uNear)*.62,.28,1.);}';
  const cellS = shader(`uniform mat4 uM;uniform vec2 uPx;uniform float uNear;layout(location=0)in vec2 q;layout(location=1)in vec3 p;layout(location=2)in vec3 c;layout(location=3)in vec2 k;layout(location=4)in vec3 d;out vec2 v;out vec3 col;flat out vec2 kind;out vec2 lit;${FAR}
    void main(){vec4 o=uM*vec4(p,1.);v=q*2.6;col=c;kind=k;lit=vec2(d.z*far(o),d.x);float s=d.y*2.6*(.35+.65*d.x);o.xy+=q*s*uPx;gl_Position=d.x>.001?o:vec4(2.);}`,
    `uniform float uS;in vec2 v;in vec3 col;flat in vec2 kind;in vec2 lit;out vec4 o;
    void main(){float r=length(v),a=atan(v.y,v.x),k=kind.x,s=kind.y*6.283;float arms=k==0.?5.:k==1.?7.:k==4.?4.:6.;
      float bend=a+sin(r*2.2+s)*.35;float ray=pow(abs(cos(bend*arms*.5+s)),14.)*(.75+.25*sin(a*3.+s*2.));float body=smoothstep(1.,.62,r-ray*.16*(k==3.?0.:1.));
      float reach=k==3.?0.:ray*smoothstep(2.35,.7,r)*.55;float glow=exp(-r*r*1.1)*.2;float core=smoothstep(.5,.12,r);
      vec3 c=col;float al=body*.9+reach*.8+glow;c=mix(c,vec3(1.),core*(k==1.?.8:.35));
      if(k==2.){float ring=smoothstep(.2,.02,abs(r-.72));al=ring*.95+reach+glow*.8+core*.7;}
      if(k==4.){float lens=smoothstep(.62,.5,r);c=mix(c,vec3(.03,.04,.12),lens*.85);c=mix(c,vec3(.25,.75,1.),smoothstep(.3,.1,r));}
      al=clamp(al,0.,1.)*lit.x*min(1.,lit.y*1.6);al*=smoothstep(2.6,2.1,r);o=vec4(c*al,al*.95);}`);
  const wayS = shader(`uniform mat4 uM;uniform vec2 uPx;uniform float uNear;uniform float uW;layout(location=0)in vec2 q;layout(location=1)in vec3 a;layout(location=2)in vec3 b;layout(location=3)in vec3 m;layout(location=4)in vec3 ca;layout(location=5)in vec3 cb;layout(location=6)in float s;layout(location=7)in vec3 d;out vec2 v;out vec3 col;flat out vec2 z;out float lit;${FAR}
    vec3 at(float t){return mix(mix(a,m,t),mix(m,b,t),t);}void main(){float t=q.x*d.x;vec4 o=uM*vec4(at(t),1.),n=uM*vec4(at(t+.02),1.);vec2 w=(n.xy/n.w-o.xy/o.w)/uPx;w=length(w)>1e-6?normalize(w):vec2(1.,0.);
      float th=uW*(.8+.75*d.y)*(1.5-t*.7);o.xy+=vec2(-w.y,w.x)*q.y*th*uPx*o.w/uNear*far(o);v=vec2(t,q.y);col=mix(ca,cb,smoothstep(.15,.9,t));z=vec2(s,d.y);lit=d.z*far(o);gl_Position=d.x>.001?o:vec4(2.);}`,
    `uniform float uS;uniform float uPulse;in vec2 v;in vec3 col;flat in vec2 z;in float lit;out vec4 o;void main(){float e=1.-v.y*v.y;float al=e*lit*(.42+.16*min(z.y,4.));float w=fract(uS*(.07+.05*z.x)+z.x*7.);float pulse=exp(-pow((v.x-w*1.5)*24.,2.))*uPulse*step(.5,lit);vec3 c=mix(col,vec3(1.),pulse*.7);al=clamp(al+pulse*.75*e,0.,1.);o=vec4(c*al,al*.7);}`);
  // His own shell: pearl at the edge, and his seams.
  const shellS = shader(`uniform mat4 uM;uniform vec3 uEye;layout(location=0)in vec3 p;out vec3 n;out vec3 e;void main(){n=p;e=normalize(uEye-p);gl_Position=uM*vec4(p,1.);}`,
    `in vec3 n;in vec3 e;out vec4 o;float seam(float d,float w){return exp(-d*d/(w*w));}void main(){vec3 N=normalize(n);float f=1.-abs(dot(N,normalize(e)));vec3 c=mix(vec3(.62,.5,.98),vec3(.42,.8,.95),smoothstep(-.7,.7,N.x+N.y*.4));c=mix(c,vec3(.98,.72,.88),smoothstep(.1,.95,N.y));
      float rim=pow(f,3.2)*.62+.022;float line=seam(abs(N.x)-.822,.006)*step(-.685,N.y)+seam(N.y+.685,.006);float ring=seam(length(N.xy-vec2(0.,.024))-.41,.007)*step(N.z,0.);float al=rim+(line+ring)*.26;o=vec4(c*al,al*.5);}`);
  const eyeS = shader(`uniform mat4 uM;uniform vec2 uPx;layout(location=0)in vec2 q;out vec2 v;void main(){v=q;gl_Position=uM*vec4(q*.62+vec2(0.,.024),-.93,1.);}`, `uniform float uSide;in vec2 v;out vec4 o;void main(){float r=length(v);float lens=smoothstep(.66,.62,r);float iris=smoothstep(.34,.2,length(v+vec2(0.,.03)));vec3 b=mix(vec3(.05,.3,1.),vec3(.3,.9,1.),smoothstep(.25,-.3,v.y));float glow=exp(-r*r*5.)*.32;float al=max(glow,iris*mix(.34,.95,uSide));vec3 c=b*al;o=vec4(c,mix(al*.4,max(al,lens*.9),uSide));}`);

  const buffer = (data, use = gl.STATIC_DRAW) => { const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, data, use); return b; }, quad = buffer(new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1])), SEG = 18, band = buffer(new Float32Array(Array.from({length: SEG + 1}, (_, i) => [i / SEG, -1, i / SEG, 1]).flat()));
  const ball = (() => { const v = [], A = 40, B = 72, p = (i, k) => { const t = i / A * Math.PI, f = k / B * Math.PI * 2; return [Math.sin(t) * Math.cos(f), Math.cos(t), Math.sin(t) * Math.sin(f)]; }; for (let i = 0; i < A; i++) for (let k = 0; k < B; k++) v.push(...p(i, k), ...p(i + 1, k), ...p(i, k + 1), ...p(i, k + 1), ...p(i + 1, k), ...p(i + 1, k + 1)); return {b: buffer(new Float32Array(v)), n: v.length / 3}; })();
  let cellsV, waysV, cellsD, waysD, cellF, wayF; const bind = (b, list, per) => { gl.bindBuffer(gl.ARRAY_BUFFER, b); const all = list.reduce((a, [, n]) => a + n, 0) * 4; let o = 0; for (const [i, n] of list) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, n, gl.FLOAT, false, all, o); gl.vertexAttribDivisor(i, per); o += n * 4; } };
  const simple = (b, n) => { const v = gl.createVertexArray(); gl.bindVertexArray(v); bind(b, [[0, n]], 0); return v; }, ballV = simple(ball.b, 3), quadV = simple(quad, 2), NUM = {thought: 0, wish: 1, question: 2, fact: 3, sight: 4, movement: 5, self: 6, hike: 1, insight: 0};
  function build() {
    at = place(nodes, links); times = nodes.map(n => n.at); colors = nodes.map(n => n.kind === 'thought' ? LIGHT[n.feel] ?? LIGHT[''] : KINDS[n.kind].light);
    cellsV = gl.createVertexArray(); gl.bindVertexArray(cellsV); bind(quad, [[0, 2]], 0); bind(buffer(new Float32Array(nodes.flatMap((n, i) => [...at[i], ...colors[i], NUM[n.kind], dice(n.id)()]))), [[1, 3], [2, 3], [3, 2]], 1); cellF = new Float32Array(nodes.length * 3); cellsD = buffer(cellF, gl.DYNAMIC_DRAW); bind(cellsD, [[4, 3]], 1);
    waysV = gl.createVertexArray(); gl.bindVertexArray(waysV); bind(band, [[0, 2]], 0);
    bindWays(); dirty = true;
  }
  function bindWays() {
    bind(buffer(new Float32Array(links.flatMap(l => { const a = at[l.from], b = at[l.to], r = dice(nodes[l.from].id + nodes[l.to].id), d = Math.hypot(...a.map((v, i) => v - b[i])), m = a.map((v, i) => (v + b[i]) / 2 * 1.06 + (r() - .5) * d * .55); return [...a, ...b, ...m, ...colors[l.from], ...colors[l.to], r()]; }))), [[1, 3], [2, 3], [3, 3], [4, 3], [5, 3], [6, 1]], 1); wayF = new Float32Array(links.length * 3); waysD = buffer(wayF, gl.DYNAMIC_DRAW); bind(waysD, [[7, 3]], 1);
    for (const l of links) l.i = l.uses.map(u => upTo(times, u));   // when, counted in neurons
  }
  const moment = () => !nodes.length ? 0 : T >= nodes.length ? Infinity : times[Math.max(0, Math.min(nodes.length - 1, Math.ceil(T) - 1))], GROW = 5, ease = x => x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x);
  // More than a thousand small facts covered everything else. They step back into dust and shine again when one comes closer or chooses their question.
  const SHINE = [1.5, 1.2, .42], close = () => Math.max(0, Math.min(1, (2.3 - far) / .7));
  function refresh() {
    const now = moment(), dust = nodes.length > 500 ? .24 + .76 * close() : 1;
    const few = nodes.filter(fresh).length <= 40, deep = path ? nodes.map((_, i) => steps(path, i, chosen)) : null;
    nodes.forEach((n, i) => { const g = hidden.has(n.kind) ? 0 : ease((T - i) / GROW + .2), k = KINDS[n.kind]; let s = k.size, l = 1; if (n.kind === 'wish') { const w = wishAt(n, now); s *= .55 + .6 * w.strength; l = w.state === 'let_go' ? .35 : w.state === 'fulfilled' ? 1.25 : .95; } if (n.kind === 'question' && n.answered === false) l = .5; if (few && fresh(n)) { s *= 1.25; l *= 1.3; } if (path) l *= deep[i] === Infinity ? .07 : SHINE[deep[i]] ?? .14; else if (n.kind === 'fact') l *= dust; cellF.set([g, i === chosen ? s * 1.35 : s, l], i * 3); });
    links.forEach((l, k) => { const g = hidden.has(nodes[l.from].kind) || hidden.has(nodes[l.to].kind) ? 0 : ease((T - l.i[0]) / GROW + .1), uses = l.i.filter(u => u <= T).length, way = path && (path.before.has(l.from) || l.from === chosen || path.after.has(l.from)) && (path.after.has(l.to) || l.to === chosen || path.before.has(l.to)) && !(path.before.has(l.from) && path.after.has(l.to)); wayF.set([g, uses, path ? way ? [1.5, 1.5, .4][Math.max(deep[l.from], deep[l.to])] ?? .1 : .03 : nodes[l.to].kind === 'fact' ? .72 * dust * dust : .72], k * 3); });
    gl.bindBuffer(gl.ARRAY_BUFFER, cellsD); gl.bufferSubData(gl.ARRAY_BUFFER, 0, cellF); gl.bindBuffer(gl.ARRAY_BUFFER, waysD); gl.bufferSubData(gl.ARRAY_BUFFER, 0, wayF); dirty = false; words();
  }

  // ---- the look from behind, turned with the mouse or a finger
  let aim = null, mid = [0, 0, 0], goMid = [0, 0, 0], goFar = null, sway = 1, listing = false;   // where the look is flying to
  let yaw = .42, pitch = .14, far = 2.75, W = 1, H = 1, M = new Float32Array(16), eye = [0, 0, 1], touched = 0; const down = new Map(); let spread = 0, moved = 0;
  const lens = () => 1 / Math.tan(.5) * (W < H ? W / H * (innerWidth <= 760 && !$('card').hidden ? .84 : 1.12) : 1);
  function look(s) {
    const step = calm ? 1 : .085; if (aim) { const turn = Math.atan2(Math.sin(aim[0] - yaw), Math.cos(aim[0] - yaw)); yaw += turn * step; pitch += (aim[1] - pitch) * step; if (Math.abs(turn) + Math.abs(aim[1] - pitch) < .004) aim = null; }
    if (goFar !== null) { far += (goFar - far) * step; dirty = true; if (Math.abs(goFar - far) < .004) { far = goFar; goFar = null; } } mid = mid.map((v, k) => v + (goMid[k] - v) * step); sway += ((calm || touched || chosen >= 0 ? 0 : 1) - sway) * .04;
    const a = yaw + Math.sin(s * .13) * .16 * sway, c = Math.cos(a), n = Math.sin(a), cp = Math.cos(pitch), sp = Math.sin(pitch), wide = innerWidth > 760, open = !$('card').hidden, f = lens(), d = far, dx = wide && open ? innerWidth >= 1250 && listing ? 0 : -.24 : 0, dy = wide || !open ? .2 : .47;
    const R = [[c, 0, -n], [-n * sp, cp, -c * sp], [n * cp, sp, c * cp]]; eye = [0, 1, 2].map(k => R[2][k] * d + mid[k]); const X = R[0].map(v => v * f * H / W), Y = R[1].map(v => v * f), Z = R[2];
    for (let k = 0; k < 3; k++) { M[k * 4] = X[k] + dx * -Z[k]; M[k * 4 + 1] = Y[k] + dy * -Z[k]; M[k * 4 + 2] = -Z[k] * .1; M[k * 4 + 3] = -Z[k]; } for (let k = 0; k < 4; k++) M[12 + k] = [dx * d, dy * d, 0, d][k] - M[k] * mid[0] - M[4 + k] * mid[1] - M[8 + k] * mid[2];
  }
  const spot = p => { const w = M[3] * p[0] + M[7] * p[1] + M[11] * p[2] + M[15]; return [((M[0] * p[0] + M[4] * p[1] + M[8] * p[2] + M[12]) / w + 1) / 2 * innerWidth, (1 - (M[1] * p[0] + M[5] * p[1] + M[9] * p[2] + M[13]) / w) / 2 * innerHeight, w]; };
  // What shines is easy to hit; what stepped back is not in the way.
  function under(x, y) { let best = -1, near = innerWidth > 760 ? 22 : 36; nodes.forEach((n, i) => { if (cellF[i * 3] < .3 || cellF[i * 3 + 2] < .3) return; const [a, b, w] = spot(at[i]); if (w < .15) return; const size = cellF[i * 3 + 1] * lens() * innerHeight / 2 / w, d = Math.max(0, Math.hypot(a - x, b - y) - size * .8) + (w - far) * 6 - (cellF[i * 3 + 2] > 1.1 ? 6 : 0) + (n.kind === 'fact' ? 5 : 0); if (d < near) { near = d; best = i; } }); return best; }
  canvas.addEventListener('pointerdown', e => { canvas.setPointerCapture(e.pointerId); down.set(e.pointerId, [e.clientX, e.clientY]); moved = 0; spread = 0; touched = 1; });
  canvas.addEventListener('pointermove', e => { const p = down.get(e.pointerId); if (!p) { if (e.pointerType === 'mouse') hover(under(e.clientX, e.clientY)); return; } hover(-1); aim = null; const dx = e.clientX - p[0], dy = e.clientY - p[1]; down.set(e.pointerId, [e.clientX, e.clientY]); moved += Math.abs(dx) + Math.abs(dy); if (down.size === 1) { yaw += dx * .0065; pitch = Math.max(-1.35, Math.min(1.35, pitch + dy * .0065)); } else { const [a, b] = [...down.values()], s = Math.hypot(a[0] - b[0], a[1] - b[1]); if (spread) zoom(spread / s); spread = s; } });
  const zoom = by => { goFar = null; far = Math.max(.7, Math.min(6, far * by)); dirty = true; }, up = e => { if (down.delete(e.pointerId) && e.type === 'pointerup' && moved < 8 && !down.size) { const i = under(e.clientX, e.clientY); if (listing && !wideEnough()) showList(false); if (i < 0) fromList = false; choose(i); } spread = 0; }; canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up); canvas.addEventListener('wheel', e => { e.preventDefault(); zoom(Math.exp(e.deltaY * .0012)); touched = 1; }, {passive: false});

  // ---- new since the last visit. A short look does not count as one; what was opened is no longer new.
  const store = {get: k => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private window */ } }}, opened = new Set(), arrived = Date.now();
  let since = Number(store.get('lumos-mind-seen')) || 0; const fresh = n => n.kind !== 'fact' && n.at > since && !opened.has(n.id), left = () => { if (nodes.length && Date.now() - arrived > 20e3) store.set('lumos-mind-seen', String(nodes.at(-1).at)); }; addEventListener('pagehide', left); document.addEventListener('visibilitychange', () => { if (document.hidden) left(); });

  // ---- names: what is new and the wishes; around a chosen one everything it is connected with; under the mouse always
  const tags = new Map(), short = (t, n) => t.length > n ? t.slice(0, n - 2).trimEnd() + '…' : t, full = n => n.text && ['thought', 'question', 'fact', 'insight'].includes(n.kind) ? n.text : n.label; let over = -1;
  function hover(i) { if (i === over) return; over = i; canvas.classList.toggle('over', i >= 0); $('tip').hidden = i < 0 || i === chosen; if (i >= 0) $('tip').replaceChildren(el('small', KINDS[nodes[i].kind].one), short(full(nodes[i]), 150)); }
  canvas.addEventListener('pointerleave', () => hover(-1));
  function names() {
    if (over >= 0 && at[over]) { const p = spot(at[over]), t = $('tip'), w = t.offsetWidth; t.style.transform = `translate(${Math.max(8, Math.min(innerWidth - w - 8, p[0] - w / 2)).toFixed(1)}px, ${(p[1] > innerHeight * .55 ? p[1] - t.offsetHeight - 18 : p[1] + 20).toFixed(1)}px)`; }
    if (chosen >= 0) return around();
    const small = innerWidth <= 760, news = new Set(nodes.map((n, i) => i).filter(i => fresh(nodes[i]) && i < T).slice(-12)), show = nodes.map((n, i) => [n, i]).filter(([n, i]) => (news.has(i) || n.kind === 'wish' || n.kind === 'hike') && cellF[i * 3] > .6 && cellF[i * 3 + 2] > .5).map(([, i]) => [i, spot(at[i])]).filter(([i, p]) => p[2] < far + (news.has(i) ? .5 : 0)).sort((a, b) => news.has(b[0]) - news.has(a[0]) || (nodes[b[0]].kind === 'hike') - (nodes[a[0]].kind === 'hike') || cellF[b[0] * 3 + 1] - cellF[a[0] * 3 + 1]);
    const free = []; for (const [i, p] of show) { if (free.length >= (small ? 3 : 6)) break; if (p[0] < (listing && !small ? 440 : 110) || p[0] > innerWidth - 110 || p[1] < 110 || p[1] > innerHeight - 235) continue; if (free.every(([, q]) => Math.abs(q[0] - p[0]) > 220 || Math.abs(q[1] - p[1]) > 76)) free.push([i, p]); }
    write(free, i => news.has(i));
  }
  function write(free, isNew) {
    for (const [i, t] of tags) if (!free.some(([k]) => k === i)) { t.remove(); tags.delete(i); }
    for (const [i, p] of free) { let t = tags.get(i); if (!t) { t = el('span', short(nodes[i].label, 52), {onclick: () => choose(i)}); tags.set(i, t); $('names').append(t); } t.classList.toggle('new', isNew(i)); t.style.transform = `translate(${p[0].toFixed(1)}px, ${(p[1] + cellF[i * 3 + 1] * lens() * innerHeight / 2 / p[2] + 6).toFixed(1)}px) translateX(-50%)`; }
  }
  // The names of what he connected with the chosen one himself; a click on a name goes there. Facts stand in the card.
  function around() {
    const small = innerWidth <= 760, card = $('card').getBoundingClientRect(), now = moment(), uses = new Map(); for (const l of links) if (l.uses[0] <= now && (l.from === chosen || l.to === chosen)) { const k = l.from === chosen ? l.to : l.from; uses.set(k, l.uses.length); }
    const free = []; for (const [i] of [...uses].filter(([i]) => nodes[i].kind !== 'fact' && !hidden.has(nodes[i].kind)).sort((a, b) => b[1] - a[1] || b[0] - a[0])) { if (free.length >= (small ? 5 : 12)) break; const p = spot(at[i]); if (p[2] < .2 || p[0] < (listing && !small ? 430 : 90) || p[0] > innerWidth - 90 || p[1] < 70 || p[1] > innerHeight - 190 || p[0] > card.left - 90 && p[1] > card.top - 40 && p[1] < card.bottom + 10) continue; if (free.every(([, q]) => Math.abs(q[0] - p[0]) > 176 || Math.abs(q[1] - p[1]) > 46)) free.push([i, p]); }
    write(free, () => false);
  }

  // ---- the list
  let group = '', found = '', most = 60; const wideEnough = () => innerWidth >= 1100;
  function showList(on) { listing = on; $('list').hidden = !on; $('open').setAttribute('aria-expanded', on); $('open').classList.toggle('on', on); if (on) list(); if (on && !wideEnough() && chosen >= 0) { fromList = false; choose(-1); } }
  $('shut').onclick = () => showList(false); let fromList = false;   // on the phone the list makes room for what was chosen and comes back after it
  $('open').onclick = () => { showList(!listing); store.set('lumos-mind-list', listing ? 'open' : 'closed'); }; $('find').oninput = e => { found = e.target.value; most = 60; list(); };
  function list() {
    if (!listing || !nodes.length) return; const until = Math.ceil(T), n = Object.fromEntries(Object.keys(GROUPS).map(g => [g, listed(nodes, {group: g, isNew: fresh, until}).length])); if (!group) group = n.new ? 'new' : n.hike ? 'hike' : 'thought';
    $('chips').replaceChildren(...Object.entries(GROUPS).filter(([g]) => n[g] || g === group).map(([g, [name]]) => el('button', `${name} ${n[g].toLocaleString()}`, {type: 'button', className: g === group && !found ? 'on' : '', onclick: () => { group = g; found = $('find').value = ''; most = 60; list(); $('rows').scrollTop = 0; }}))); for (const b of $('chips').children) b.setAttribute('aria-pressed', b.className === 'on');
    const all = listed(nodes, {group, find: found, isNew: fresh, until}); let before = ''; const out = [];
    for (const i of all.slice(0, most)) { const x = nodes[i], d = day(x.at); if (d !== before) { before = d; out.push(el('li', d === day(Date.now()) ? 'Today' : d, {className: 'day'})); }
      const li = el('li'), b = el('button', undefined, {type: 'button', onclick: () => choose(i)}), dot = el('i'), t = el('span', full(x)); dot.style.background = css(colors[i]); b.append(dot, t, el('small', `${KINDS[x.kind].one}, ${clock(x.at)}`)); b.classList.toggle('new', fresh(x)); if (i === chosen) b.setAttribute('aria-current', 'true'); li.append(b); out.push(li); }
    if (all.length > most) out.push(Object.assign(el('li'), {className: 'more'})), out.at(-1).append(el('button', `Show more (${(all.length - most).toLocaleString()})`, {type: 'button', onclick: () => { most += 120; list(); }}));
    if (!all.length) out.push(el('li', found ? `Nothing with "${found}".` : 'Nothing new since you were here.', {className: 'day'})); const top = $('rows').scrollTop; $('rows').replaceChildren(...out); $('rows').scrollTop = top;
  }
  const many = (n, one, more) => `${n.toLocaleString()} ${n === 1 ? one : more}`;
  function words() {
    const now = moment(), n = Math.min(nodes.length, Math.ceil(T)), seen = nodes.slice(0, n), thoughts = seen.filter(x => x.kind === 'thought'), ways = links.filter(l => l.i[0] <= T).length, came = seen.filter(x => x.kind === 'wish' && wishAt(x, now).state === 'fulfilled').length;
    const last = sessions.filter(s => s.ended <= now).slice(-6), lost = last.reduce((a, s) => a + s.dropped, 0), kept = last.length ? thoughts.filter(t => t.at >= last[0].at).length : 0;
    $('count').textContent = `${many(thoughts.length, 'thought', 'thoughts')} and ${many(ways, 'connection', 'connections')} he made himself. ${came ? `${many(came, 'wish has', 'wishes have')} come true. ` : ''}${kept + lost ? `Lately ${Math.round(100 * kept / (kept + lost))} of 100 sentences held up when they were checked.` : ''}`;
    const here = seen.at(-1), newest = thoughts.at(-1); $('when').textContent = here ? `${day(here.at)}, ${clock(here.at)}` : ''; $('line').textContent = chosen >= 0 || !newest ? '' : newest.text.length > 210 ? newest.text.slice(0, 208).trimEnd() + '…' : newest.text; $('time').value = nodes.length ? T / nodes.length : 1; $('time').setAttribute('aria-valuetext', $('when').textContent); $('now').disabled = T >= nodes.length; strip(); if (listing && !playing && goal === null) list();
  }
  function strip() {
    const c = $('moods'), d = Math.min(2, devicePixelRatio || 1), w = c.clientWidth, h = c.clientHeight, x = c.getContext('2d'); if (c.width !== Math.round(w * d) || c.height !== Math.round(h * d)) { c.width = Math.round(w * d); c.height = Math.round(h * d); } x.setTransform(d, 0, 0, d, 0, 0); x.clearRect(0, 0, w, h); const one = w / Math.max(1, nodes.length); let before = '';
    nodes.forEach((n, i) => { const big = n.kind === 'thought'; x.globalAlpha = i < T ? big ? .95 : .4 : .16; x.fillStyle = css(colors[i]); const t = big ? 15 : n.kind === 'wish' ? 11 : 5; x.fillRect(i * one, h - t, Math.max(1, one - (one > 3 ? 1 : 0)), t); });
    x.font = '12px ui-rounded, "Segoe UI", system-ui, sans-serif'; let end = -1; nodes.forEach((n, i) => { const k = new Date(n.at).toDateString(); if (k === before) return; before = k; const label = new Date(n.at).toLocaleDateString([], {month: 'short', day: 'numeric'}); if (i * one < end) return; x.globalAlpha = .75; x.fillStyle = '#a9a8cf'; x.fillText(label, Math.min(i * one, w - 40), 11); end = i * one + x.measureText(label).width + 14; });
    x.globalAlpha = 1; x.fillStyle = '#e9e2f7'; x.beginPath(); x.roundRect(Math.max(0, Math.min(w - 3, T * one - 1.5)), h - 20, 3, 20, 1.5); x.fill();
  }
  // The look flies to the chosen one, so that it stands in front with room around it.
  function fly(i) { if (i < 0) { goMid = [0, 0, 0]; goFar = 2.75; aim = null; return; } const p = at[i], l = Math.hypot(...p) || 1; aim = [Math.atan2(p[0], p[2]), Math.max(-1.1, Math.min(1.1, Math.asin(p[1] / l) * .8))]; goMid = p.map(v => v * .8); goFar = innerWidth > 760 ? 1.35 : 1.5; }
  function choose(i, go = true) { const same = i === chosen; if (go && !same) fly(i); chosen = i; path = i >= 0 ? pathOf(i, links, moment()) : null; const c = $('card'); c.hidden = i < 0; c.replaceChildren(); dirty = true; document.body.classList.toggle('reading', i >= 0); if (i >= 0) { opened.add(nodes[i].id); if (listing && !wideEnough()) { showList(false); fromList = true; } } else if (fromList) { fromList = false; if (!wideEnough()) showList(true); } hover(-1); if (i < 0) return;
    const n = nodes[i], dot = k => { const b = el('i'); b.style.background = css(colors[k]); return b; }, top = el('p', undefined, {className: 'kind'}), what = el('span'), close = el('button', 'Close', {type: 'button', onclick: () => choose(-1)}); what.append(dot(i), KINDS[n.kind].one); top.append(what, close); c.append(top, el('p', full(n), {className: 'words'})); if (n.kind === 'sight' && n.text) c.append(el('p', n.text)); if (n.kind === 'hike') { if (n.text) c.append(el('p', n.text)); if (n.under_way) c.append(el('p', 'He is still on his way.', {className: 'quiet'})); if (n.open) c.append(el('p', `Still open for him: ${n.open}`)); }
    if (n.kind === 'wish') { const w = wishAt(n, moment()); c.append(el('p', n.text), el('p', `${STATES[w.state]}${w.state === 'alive' ? `, ${Math.round(w.strength * 100)} percent` : ''}`, {className: 'quiet'})); } if (n.because && n.kind !== 'hike') c.append(el('p', `Why: ${n.because}`, {className: 'quiet'}));
    // The answers to a question stand here as sentences, each with its page.
    if (n.kind === 'question') { const facts = links.filter(l => l.from === i && nodes[l.to].kind === 'fact' && l.uses[0] <= moment()).map(l => nodes[l.to]); if (facts.length) { const u = el('ul', undefined, {className: 'facts'}); for (const f of facts) { const s = n.sources?.find(s => s.host === f.host), li = el('li', f.text + ' '); li.append(s ? el('a', f.host, {href: s.url, target: '_blank', rel: 'noopener noreferrer'}) : el('small', f.host ?? '')); u.append(li); } c.append(el('h2', 'What he learned'), u); } } if (n.answered === false) c.append(el('p', 'He found no answer.', {className: 'quiet'}));
    c.append(el('p', `${n.feeling ? `Feeling: ${n.feeling}. ` : ''}${n.live ? 'While it was running, ' : ''}${day(n.at)}, ${clock(n.at)}`, {className: 'quiet'})); if (n.sources?.length && n.kind !== 'question') { const p = el('p', 'He read it on '); n.sources.forEach((s, k) => p.append(k ? ', ' : '', el('a', s.host, {href: s.url, target: '_blank', rel: 'noopener noreferrer'}))); c.append(p); }
    const rows = (title, from, to) => { const l = links.filter(l => l[to] === i && l.uses[0] <= moment() && !(n.kind === 'question' && nodes[l[from]].kind === 'fact')).sort((a, b) => b.uses.length - a.uses.length || b.uses[0] - a.uses[0]); if (!l.length) return; const u = el('ul'); for (const x of l.slice(0, 60)) { const li = el('li'), b = el('button', undefined, {type: 'button', onclick: () => choose(x[from])}); b.append(dot(x[from]), short(full(nodes[x[from]]), 170) + (x.uses.length > 1 ? ` (${x.uses.length} times)` : '')); b.onpointerenter = () => { if (at[x[from]]) hover(x[from]); }; b.onpointerleave = () => hover(-1); li.append(b); for (const y of (x.whys ?? []).filter(y => y.at <= moment())) li.append(el('p', `He saw later that they belong together: ${y.text}`, {className: 'quiet'})); u.append(li); } c.append(el('h2', title), u); };
    rows('What led him here', 'from', 'to'); rows('What came out of it', 'to', 'from'); const far_ = path.before.size + path.after.size; if (far_) c.append(el('p', `His whole path through this one goes over ${many(far_, 'other neuron', 'other neurons')}.`, {className: 'quiet'})); c.scrollTop = 0;
  }

  // ---- time
  const set = t => { T = Math.max(0, Math.min(nodes.length, t)); if (chosen >= 0) { if (chosen >= T) choose(-1); else path = pathOf(chosen, links, moment()); } dirty = true; }, stop = () => { playing = 0; $('play').textContent = 'Play'; };
  $('play').onclick = () => { if (playing) return stop(); if (T >= nodes.length) set(0); choose(-1); playing = nodes.length / Math.max(14, Math.min(80, nodes.length / 11)); $('play').textContent = 'Pause'; };
  $('time').oninput = e => { stop(); set(Number(e.target.value) * nodes.length); }; $('now').onclick = () => { stop(); goal = null; set(nodes.length); };
  const step = by => { stop(); let i = chosen >= 0 ? chosen : by > 0 ? Math.ceil(T) - 1 : Math.ceil(T); do i += by; while (nodes[i] && nodes[i].kind !== 'thought'); if (nodes[i]) { set(Math.max(i + GROW, by > 0 ? T : 0)); choose(i); } }; $('before').onclick = () => step(-1); $('after').onclick = () => step(1);
  addEventListener('keydown', e => { if (e.key === 'Escape') choose(-1); else if (e.key === ' ' && e.target === canvas) { e.preventDefault(); $('play').click(); } else if (e.target === canvas && /^Arrow(Left|Right)$/.test(e.key)) step(e.key === 'ArrowLeft' ? -1 : 1); });
  function kinds() { $('kinds').replaceChildren(...Object.entries(KINDS).map(([k, x]) => { const l = el('label'), b = el('input', undefined, {type: 'checkbox', checked: !hidden.has(k), onchange: e => { if (e.target.checked) hidden.delete(k); else hidden.add(k); dirty = true; }}); l.append(b, el('span', x.name), el('small', nodes.filter(n => n.kind === k).length)); return l; })); }

  async function load() {
    try {
      const r = await fetch('/api/lumos/mind?mark=' + encodeURIComponent(mark)); if (r.status === 401) { location.href = '/login'; return; } if (r.status === 403) return tell('Only the owner may look into his mind.'); if (!r.ok) throw new Error(); const m = await r.json(); if (!nodes.length) tell(''); if (!m.nodes || m.mark === mark) return;
      const first = !nodes.length, end = T >= nodes.length, was = nodes.length, keep = nodes[chosen]?.id; mark = m.mark; ({nodes, links, sessions} = m); if (!nodes.length) return tell('Nothing yet. He thinks when he has been alone for a while.'); build(); kinds(); chosen = keep ? nodes.findIndex(n => n.id === keep) : -1; if (chosen >= 0) choose(chosen, false); if (first) { if (!since) since = Math.max(0, nodes.at(-1).at - 3 * 3600e3); T = calm ? nodes.length : Math.max(0, nodes.length - 90); goal = nodes.length; } else if (end) { T = Math.min(was, nodes.length); goal = nodes.length; } dirty = true;
    } catch { if (!nodes.length) tell('Nimbus does not answer. This page tries again by itself.'); }
  }
  let before = 0; function draw(ms) {
    requestAnimationFrame(draw); const s = ms / 1000, dt = Math.min(.1, s - before); before = s; const d = Math.min(2, devicePixelRatio || 1), w = Math.round(innerWidth * d), h = Math.round(innerHeight * d); if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; dirty = true; } W = w; H = h; look(s);
    if (playing) { set(T + playing * dt); if (T >= nodes.length) stop(); } else if (goal !== null) { set(T + Math.max(4, (goal - T) * .9) * dt); if (T >= goal) goal = null; }
    gl.viewport(0, 0, w, h); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); const f = lens(), px = [f * H / W, f], front = eye[2] < 0;
    const eyeNow = () => { gl.useProgram(eyeS.p); gl.uniformMatrix4fv(eyeS.u.uM, false, M); gl.uniform1f(eyeS.u.uSide, front ? 1 : 0); gl.bindVertexArray(quadV); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); }; if (!front) eyeNow();
    if (nodes.length) {
      if (dirty) refresh(); gl.useProgram(wayS.p); gl.uniformMatrix4fv(wayS.u.uM, false, M); gl.uniform2f(wayS.u.uPx, ...px); gl.uniform1f(wayS.u.uNear, far); gl.uniform1f(wayS.u.uW, .0042 * (W < H ? 1.5 : 1)); gl.uniform1f(wayS.u.uS, s); gl.uniform1f(wayS.u.uPulse, calm ? 0 : path ? 1 : .55); gl.bindVertexArray(waysV); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, (SEG + 1) * 2, links.length);
      gl.useProgram(cellS.p); gl.uniformMatrix4fv(cellS.u.uM, false, M); gl.uniform2f(cellS.u.uPx, ...px); gl.uniform1f(cellS.u.uNear, far); gl.bindVertexArray(cellsV); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, nodes.length); names();
    }
    gl.useProgram(shellS.p); gl.uniformMatrix4fv(shellS.u.uM, false, M); gl.uniform3f(shellS.u.uEye, ...eye); gl.bindVertexArray(ballV); gl.drawArrays(gl.TRIANGLES, 0, ball.n); if (front) eyeNow();
  }
  { const k = store.get('lumos-mind-list'); if (k ? k === 'open' && wideEnough() : wideEnough()) showList(true); }
  requestAnimationFrame(draw); load(); setInterval(() => { if (!document.hidden) load(); }, 5000); addEventListener('resize', () => { dirty = true; });
}
