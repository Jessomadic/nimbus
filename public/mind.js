// The map of his mind, seen from behind through his shell. What is a neuron and what a connection says runtime/lumos-self/mind.js: only what he used and
// named himself. Here it gets its place, its light and its time. A place never changes any more: new things grow beside the old ones.
export const LIGHT = {curious: [.18, .95, .8], bored: [.36, .46, .95], happy: [1, .72, .22], annoyed: [1, .36, .27], proud: [.75, .45, 1], shy: [1, .45, .62], thinking: [.62, .55, 1], calm: [.32, .68, 1], '': [.86, .82, .95]};
export const KINDS = {
  thought: {name: 'Thoughts', one: 'A thought', size: .026, room: .1}, wish: {name: 'Wishes', one: 'A wish', size: .058, room: .24, light: [.93, .84, 1]}, question: {name: 'Questions', one: 'A question to the internet', size: .046, room: .2, light: [.45, .86, 1]},
  fact: {name: 'What he learned', one: 'Something he learned', size: .0105, room: .045, light: [.6, .85, .95]}, sight: {name: 'Watching himself', one: 'He watched himself', size: .04, room: .15, light: [.7, 1, .88]}, movement: {name: 'Movements', one: 'A movement of his', size: .034, room: .15, light: [.95, .8, .92]}, self: {name: 'About himself', one: 'Something he knows about himself', size: .044, room: .2, light: [.8, .78, .95]},
};
const HOME = {thought: [.1, .2, .1], wish: [.05, .32, 0], question: [-.55, .05, 0], fact: [-.55, .05, 0], sight: [.58, -.1, .05], movement: [.3, -.5, .05], self: [-.02, -.2, -.05]};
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
  const simple = (b, n) => { const v = gl.createVertexArray(); gl.bindVertexArray(v); bind(b, [[0, n]], 0); return v; }, ballV = simple(ball.b, 3), quadV = simple(quad, 2), NUM = {thought: 0, wish: 1, question: 2, fact: 3, sight: 4, movement: 5, self: 6};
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
  function refresh() {
    const now = moment(), on = i => !path || i === chosen || path.before.has(i) || path.after.has(i);
    nodes.forEach((n, i) => { const g = hidden.has(n.kind) ? 0 : ease((T - i) / GROW + .2), k = KINDS[n.kind]; let s = k.size, l = 1; if (n.kind === 'wish') { const w = wishAt(n, now); s *= .55 + .6 * w.strength; l = w.state === 'let_go' ? .35 : w.state === 'fulfilled' ? 1.25 : .95; } if (n.kind === 'question' && n.answered === false) l = .5; if (path) l *= i === chosen ? 1.5 : on(i) ? 1.15 : .13; cellF.set([g, i === chosen ? s * 1.35 : s, l], i * 3); });
    links.forEach((l, k) => { const g = hidden.has(nodes[l.from].kind) || hidden.has(nodes[l.to].kind) ? 0 : ease((T - l.i[0]) / GROW + .1), uses = l.i.filter(u => u <= T).length, way = path && (path.before.has(l.from) || l.from === chosen || path.after.has(l.from)) && (path.after.has(l.to) || l.to === chosen || path.before.has(l.to)) && !(path.before.has(l.from) && path.after.has(l.to)); wayF.set([g, uses, path ? way ? 1.5 : .05 : .72], k * 3); });
    gl.bindBuffer(gl.ARRAY_BUFFER, cellsD); gl.bufferSubData(gl.ARRAY_BUFFER, 0, cellF); gl.bindBuffer(gl.ARRAY_BUFFER, waysD); gl.bufferSubData(gl.ARRAY_BUFFER, 0, wayF); dirty = false; words();
  }

  // ---- the look from behind, turned with the mouse or a finger
  let yaw = .42, pitch = .14, far = 2.75, W = 1, H = 1, M = new Float32Array(16), eye = [0, 0, 1], touched = 0; const down = new Map(); let spread = 0, moved = 0;
  const lens = () => 1 / Math.tan(.5) * (W < H ? W / H * (innerWidth <= 760 && !$('card').hidden ? .84 : 1.12) : 1);
  function look(s) {
    const a = yaw + (calm || touched ? 0 : Math.sin(s * .13) * .16), c = Math.cos(a), n = Math.sin(a), cp = Math.cos(pitch), sp = Math.sin(pitch), wide = innerWidth > 760, open = !$('card').hidden, f = lens(), d = far, dx = wide && open ? -.24 : 0, dy = wide || !open ? .2 : .47;
    const R = [[c, 0, -n], [-n * sp, cp, -c * sp], [n * cp, sp, c * cp]]; eye = [0, 1, 2].map(k => R[2][k] * d); const X = R[0].map(v => v * f * H / W), Y = R[1].map(v => v * f), Z = R[2];
    for (let k = 0; k < 3; k++) { M[k * 4] = X[k] + dx * -Z[k]; M[k * 4 + 1] = Y[k] + dy * -Z[k]; M[k * 4 + 2] = -Z[k] * .1; M[k * 4 + 3] = -Z[k]; } M[12] = dx * d; M[13] = dy * d; M[14] = 0; M[15] = d;
  }
  const spot = p => { const w = M[3] * p[0] + M[7] * p[1] + M[11] * p[2] + M[15]; return [((M[0] * p[0] + M[4] * p[1] + M[8] * p[2] + M[12]) / w + 1) / 2 * innerWidth, (1 - (M[1] * p[0] + M[5] * p[1] + M[9] * p[2] + M[13]) / w) / 2 * innerHeight, w]; };
  function under(x, y) { let best = -1, near = innerWidth > 760 ? 20 : 30; nodes.forEach((n, i) => { if (cellF[i * 3] < .3) return; const [a, b, w] = spot(at[i]), d = Math.hypot(a - x, b - y) + (w - far) * 5 - KINDS[n.kind].size * 60; if (d < near) { near = d; best = i; } }); return best; }
  canvas.addEventListener('pointerdown', e => { canvas.setPointerCapture(e.pointerId); down.set(e.pointerId, [e.clientX, e.clientY]); moved = 0; spread = 0; touched = 1; });
  canvas.addEventListener('pointermove', e => { const p = down.get(e.pointerId); if (!p) { if (e.pointerType === 'mouse') canvas.classList.toggle('over', under(e.clientX, e.clientY) >= 0); return; } const dx = e.clientX - p[0], dy = e.clientY - p[1]; down.set(e.pointerId, [e.clientX, e.clientY]); moved += Math.abs(dx) + Math.abs(dy); if (down.size === 1) { yaw += dx * .0065; pitch = Math.max(-1.35, Math.min(1.35, pitch + dy * .0065)); } else { const [a, b] = [...down.values()], s = Math.hypot(a[0] - b[0], a[1] - b[1]); if (spread) zoom(spread / s); spread = s; } });
  const zoom = by => { far = Math.max(1.35, Math.min(6, far * by)); }, up = e => { if (down.delete(e.pointerId) && e.type === 'pointerup' && moved < 8 && !down.size) choose(under(e.clientX, e.clientY)); spread = 0; }; canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up); canvas.addEventListener('wheel', e => { e.preventDefault(); zoom(Math.exp(e.deltaY * .0012)); touched = 1; }, {passive: false});

  // ---- words: only the wishes by name, and what belongs to the chosen one
  const tags = new Map(); function names() {
    const small = innerWidth <= 760, show = !nodes.length ? [] : chosen >= 0 ? [] : nodes.map((n, i) => [n, i]).filter(([n, i]) => n.kind === 'wish' && cellF[i * 3] > .6 && cellF[i * 3 + 2] > .5).map(([n, i]) => [i, spot(at[i])]).filter(([, p]) => p[2] < far).sort((a, b) => cellF[b[0] * 3 + 1] - cellF[a[0] * 3 + 1]);
    const free = []; for (const [i, p] of show) { if (free.length >= (small ? 2 : 4)) break; if (p[0] < 110 || p[0] > innerWidth - 110 || p[1] < 110 || p[1] > innerHeight - 235) continue; if (free.every(([, q]) => Math.abs(q[0] - p[0]) > 260 || Math.abs(q[1] - p[1]) > 120)) free.push([i, p]); }
    for (const [i, t] of tags) if (!free.some(([k]) => k === i)) { t.remove(); tags.delete(i); }
    for (const [i, p] of free) { let t = tags.get(i); if (!t) { t = el('span', nodes[i].label.length > 58 ? nodes[i].label.slice(0, 56).trimEnd() + '…' : nodes[i].label); tags.set(i, t); $('names').append(t); } t.style.transform = `translate(${p[0].toFixed(1)}px, ${(p[1] + cellF[i * 3 + 1] * 300 / p[2] + 8).toFixed(1)}px) translateX(-50%)`; }
  }
  const many = (n, one, more) => `${n.toLocaleString()} ${n === 1 ? one : more}`;
  function words() {
    const now = moment(), n = Math.min(nodes.length, Math.ceil(T)), seen = nodes.slice(0, n), thoughts = seen.filter(x => x.kind === 'thought'), ways = links.filter(l => l.i[0] <= T).length, came = seen.filter(x => x.kind === 'wish' && wishAt(x, now).state === 'fulfilled').length;
    const last = sessions.filter(s => s.ended <= now).slice(-6), lost = last.reduce((a, s) => a + s.dropped, 0), kept = last.length ? thoughts.filter(t => t.at >= last[0].at).length : 0;
    $('count').textContent = `${many(thoughts.length, 'thought', 'thoughts')} and ${many(ways, 'connection', 'connections')} he made himself. ${came ? `${many(came, 'wish has', 'wishes have')} come true. ` : ''}${kept + lost ? `Lately ${Math.round(100 * kept / (kept + lost))} of 100 sentences held up when they were checked.` : ''}`;
    const here = seen.at(-1), newest = thoughts.at(-1); $('when').textContent = here ? `${day(here.at)}, ${clock(here.at)}` : ''; $('line').textContent = chosen >= 0 || !newest ? '' : newest.text.length > 210 ? newest.text.slice(0, 208).trimEnd() + '…' : newest.text; $('time').value = nodes.length ? T / nodes.length : 1; $('time').setAttribute('aria-valuetext', $('when').textContent); $('now').disabled = T >= nodes.length; strip();
  }
  function strip() {
    const c = $('moods'), d = Math.min(2, devicePixelRatio || 1), w = c.clientWidth, h = c.clientHeight, x = c.getContext('2d'); if (c.width !== Math.round(w * d) || c.height !== Math.round(h * d)) { c.width = Math.round(w * d); c.height = Math.round(h * d); } x.setTransform(d, 0, 0, d, 0, 0); x.clearRect(0, 0, w, h); const one = w / Math.max(1, nodes.length); let before = '';
    nodes.forEach((n, i) => { const big = n.kind === 'thought'; x.globalAlpha = i < T ? big ? .95 : .4 : .16; x.fillStyle = css(colors[i]); const t = big ? 15 : n.kind === 'wish' ? 11 : 5; x.fillRect(i * one, h - t, Math.max(1, one - (one > 3 ? 1 : 0)), t); });
    x.font = '12px ui-rounded, "Segoe UI", system-ui, sans-serif'; let end = -1; nodes.forEach((n, i) => { const k = new Date(n.at).toDateString(); if (k === before) return; before = k; const label = new Date(n.at).toLocaleDateString([], {month: 'short', day: 'numeric'}); if (i * one < end) return; x.globalAlpha = .75; x.fillStyle = '#a9a8cf'; x.fillText(label, Math.min(i * one, w - 40), 11); end = i * one + x.measureText(label).width + 14; });
    x.globalAlpha = 1; x.fillStyle = '#e9e2f7'; x.beginPath(); x.roundRect(Math.max(0, Math.min(w - 3, T * one - 1.5)), h - 20, 3, 20, 1.5); x.fill();
  }
  function choose(i) { chosen = i; path = i >= 0 ? pathOf(i, links, moment()) : null; const c = $('card'); c.hidden = i < 0; c.replaceChildren(); dirty = true; if (i < 0) return;
    const n = nodes[i], dot = k => { const b = el('i'); b.style.background = css(colors[k]); return b; }, top = el('p', undefined, {className: 'kind'}), what = el('span'), close = el('button', 'Close', {type: 'button', onclick: () => choose(-1)}); what.append(dot(i), KINDS[n.kind].one); top.append(what, close); c.append(top, el('p', n.text && n.kind !== 'wish' ? n.text : n.label, {className: 'words'}));
    if (n.kind === 'wish') { const w = wishAt(n, moment()); c.append(el('p', n.text), el('p', `${STATES[w.state]}${w.state === 'alive' ? `, ${Math.round(w.strength * 100)} percent` : ''}`, {className: 'quiet'})); } if (n.because) c.append(el('p', n.because, {className: 'quiet'})); if (n.answered === false) c.append(el('p', 'He found no answer.', {className: 'quiet'}));
    c.append(el('p', `${n.feeling ? `Feeling: ${n.feeling}. ` : ''}${n.live ? 'While it was running, ' : ''}${day(n.at)}, ${clock(n.at)}`, {className: 'quiet'})); if (n.sources?.length) { const p = el('p', 'He read it on '); n.sources.forEach((s, k) => p.append(k ? ', ' : '', el('a', s.host, {href: s.url, target: '_blank', rel: 'noopener noreferrer'}))); c.append(p); }
    const rows = (title, from, to) => { const l = links.filter(l => l[to] === i && l.uses[0] <= moment()); if (!l.length) return; const u = el('ul'); for (const x of l.slice(0, 60)) { const li = el('li'), b = el('button', undefined, {type: 'button', onclick: () => choose(x[from])}); b.append(dot(x[from]), nodes[x[from]].label + (x.uses.length > 1 ? ` (${x.uses.length} times)` : '')); li.append(b); for (const y of (x.whys ?? []).filter(y => y.at <= moment())) li.append(el('p', `He saw later that they belong together: ${y.text}`, {className: 'quiet'})); u.append(li); } c.append(el('h2', title), u); };
    rows('What led him here', 'from', 'to'); rows('What came out of it', 'to', 'from'); const far_ = path.before.size + path.after.size; if (far_) c.append(el('p', `His whole path through this one goes over ${many(far_, 'other neuron', 'other neurons')}.`, {className: 'quiet'})); c.scrollTop = 0;
  }

  // ---- time
  const set = t => { T = Math.max(0, Math.min(nodes.length, t)); if (chosen >= 0) { if (chosen >= T) choose(-1); else path = pathOf(chosen, links, moment()); } dirty = true; }, stop = () => { playing = 0; $('play').textContent = 'Play'; };
  $('play').onclick = () => { if (playing) return stop(); if (T >= nodes.length) set(0); choose(-1); playing = nodes.length / Math.max(14, Math.min(80, nodes.length / 11)); $('play').textContent = 'Pause'; };
  $('time').oninput = e => { stop(); set(Number(e.target.value) * nodes.length); }; $('now').onclick = () => { stop(); goal = null; set(nodes.length); };
  const step = by => { stop(); let i = chosen >= 0 ? chosen : by > 0 ? Math.ceil(T) - 1 : Math.ceil(T); do i += by; while (nodes[i] && nodes[i].kind !== 'thought'); if (nodes[i]) { set(i + GROW); choose(i); } }; $('before').onclick = () => step(-1); $('after').onclick = () => step(1);
  addEventListener('keydown', e => { if (e.key === 'Escape') choose(-1); else if (e.key === ' ' && e.target === canvas) { e.preventDefault(); $('play').click(); } else if (e.target === canvas && /^Arrow(Left|Right)$/.test(e.key)) step(e.key === 'ArrowLeft' ? -1 : 1); });
  function kinds() { $('kinds').replaceChildren(...Object.entries(KINDS).map(([k, x]) => { const l = el('label'), b = el('input', undefined, {type: 'checkbox', checked: !hidden.has(k), onchange: e => { if (e.target.checked) hidden.delete(k); else hidden.add(k); dirty = true; }}); l.append(b, el('span', x.name), el('small', nodes.filter(n => n.kind === k).length)); return l; })); }

  async function load() {
    try {
      const r = await fetch('/api/lumos/mind?mark=' + encodeURIComponent(mark)); if (r.status === 401) { location.href = '/login'; return; } if (r.status === 403) return tell('Only the owner may look into his mind.'); if (!r.ok) throw new Error(); const m = await r.json(); if (!nodes.length) tell(''); if (!m.nodes || m.mark === mark) return;
      const first = !nodes.length, end = T >= nodes.length, was = nodes.length, keep = nodes[chosen]?.id; mark = m.mark; ({nodes, links, sessions} = m); if (!nodes.length) return tell('Nothing yet. He thinks when he has been alone for a while.'); build(); kinds(); chosen = keep ? nodes.findIndex(n => n.id === keep) : -1; if (chosen >= 0) choose(chosen); if (first) { T = calm ? nodes.length : Math.max(0, nodes.length - 90); goal = nodes.length; } else if (end) { T = Math.min(was, nodes.length); goal = nodes.length; } dirty = true;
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
  requestAnimationFrame(draw); load(); setInterval(() => { if (!document.hidden) load(); }, 5000); addEventListener('resize', () => { dirty = true; });
}
