// Lumos on the monitor of this PC, as long as the real screen is not here (the owner, 2026-12-28), and beside it later.
//   node runtime/lumos-monitor/monitor.mjs        then open http://127.0.0.1:8799
// For Nimbus this is a screen like any other: it asks for a key at the door of the screens, the owner confirms its code once, and it speaks
// the same language over the same encrypted connection. So he looks, feels, talks and rings here exactly as he will on the real one.
// It is connected only while the window is open. Only this PC may open the page, and only the page itself may talk to it: whoever talks to
// Lumos here has the rights of the voice. Nothing that is said is written anywhere.
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {WebSocket, WebSocketServer} from 'ws';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const NAME = /^[a-z0-9_]{1,19}$/;
const PAGE = {'/': ['page.html', 'text/html; charset=utf-8'], '/screen.js': ['screen.js', 'text/javascript; charset=utf-8'], '/face.js': ['face.js', 'text/javascript; charset=utf-8'], '/mic.js': ['mic.js', 'text/javascript; charset=utf-8']};

// Only the page of this program on this PC: another website in the browser may neither read nor talk (also not under another name for 127.0.0.1).
export function allowed({host, origin, port, needOrigin = false}) {
  const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
  if (!hosts.includes(host)) return false;
  if (!origin) return !needOrigin;
  return hosts.some(h => origin === 'http://' + h);
}

// Who this screen is: a long random text only it knows, made once.
export function identity(file) {
  try { const x = JSON.parse(fs.readFileSync(file, 'utf8')); if (typeof x.clientId === 'string' && x.clientId.length >= 32) return x; } catch { /* the first time */ }
  const x = {deviceId: 'lumos-monitor', clientId: randomUUID() + randomUUID()};
  fs.mkdirSync(path.dirname(file), {recursive: true}); fs.writeFileSync(file, JSON.stringify(x), {mode: 0o600}); return x;
}

export async function createMonitor({dataDir, port = 8799, door = 8798, log = console, opus = () => import('libopus-wasm'), retryMs = 5000}) {
  const movesDir = path.join(dataDir, 'voice', 'moves'), me = identity(path.join(dataDir, 'voice', 'monitor.json'));
  const pages = new Set(); let up = null, opening = false, timer = null, codecs = null, state = {state: 'off'}, stopped = false;
  const tell = m => { const t = JSON.stringify(m); for (const p of pages) if (p.readyState === p.OPEN) p.send(t); };
  const show = s => { if (JSON.stringify(s) !== JSON.stringify(state)) { state = s; tell({type: 'monitor', ...s}); } };
  const tls = () => ({host: '127.0.0.1', port: door, ca: fs.readFileSync(path.join(dataDir, 'voice', 'tls', 'cert.pem')), allowPartialTrustChain: true, checkServerIdentity: () => undefined});   // exactly this certificate and no other, whatever name is in it
  const cards = () => { try { return fs.readdirSync(movesDir).filter(f => f.endsWith('.pack')).map(f => f.slice(0, -5)).filter(n => NAME.test(n)).sort(); } catch { return []; } };

  // Asks at the door: a code to confirm, or the key for the connection.
  const ask = () => new Promise((ok, no) => {
    const body = JSON.stringify({application: {version: 'monitor'}}), r = https.request({...tls(), method: 'POST', path: '/xiaozhi/ota/', headers: {'device-id': me.deviceId, 'client-id': me.clientId, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body)}}, res => {
      let t = ''; res.setEncoding('utf8'); res.on('data', d => { t += d; }); res.on('end', () => { try { ok(JSON.parse(t)); } catch (e) { no(e); } });
    });
    r.setTimeout(8000, () => r.destroy(new Error('no answer'))); r.on('error', no); r.end(body);
  });

  const later = ms => { clearTimeout(timer); if (!stopped && pages.size) { timer = setTimeout(connect, ms); timer.unref?.(); } };
  async function connect() {
    if (opening || up || stopped || !pages.size) return; opening = true;
    try {
      const a = await ask();
      if (a.activation?.code) { show({state: 'code', code: String(a.activation.code)}); return later(3000); }
      if (!a.websocket?.token) throw new Error(a.error || 'no key');
      const m = await opus();
      codecs ??= {decoder: await m.createDecoder({sampleRate: 24000, channels: 1}), encoder: await m.createEncoder({sampleRate: 16000, channels: 1, frameSize: 960, application: m.Application.Voip, bitrate: 32000})};
      if (!pages.size || stopped) return;
      const ws = new WebSocket(`wss://127.0.0.1:${door}/voice`, {...tls(), headers: {authorization: 'Bearer ' + a.websocket.token}}); up = ws;
      const say = x => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(x)); }, card = () => { const moves = cards(); say({type: 'lumos', card: {state: 'ok', total: 32e9, free: 31e9, moves, from: 0, more: false}}); tell({type: 'monitor', state: 'on', cards: moves}); };
      ws.say = say;
      ws.on('open', () => say({type: 'hello', version: 1, transport: 'websocket', audio_params: {format: 'opus', sample_rate: 16000, channels: 1, frame_duration: 60}}));
      ws.on('message', (data, binary) => {
        if (ws !== up) return;
        if (binary) { let pcm; try { pcm = codecs.decoder.decode(new Uint8Array(data)); } catch { return; } const b = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength); for (const p of pages) if (p.readyState === p.OPEN) p.send(b); return; }
        let x; try { x = JSON.parse(data.toString()); } catch { return; }
        if (x.type === 'hello') { state = {state: 'on'}; card(); return; }
        if (x.type === 'lumos' && x.moves === 'changed') { card(); return; }
        delete x.session_id; tell(x);
      });
      ws.on('error', e => log.error?.('monitor:', e.message));
      ws.on('close', () => { if (up === ws) { up = null; show({state: 'away'}); later(retryMs); } });
    } catch (e) { log.error?.('monitor:', e.message); show({state: 'away'}); later(retryMs); }
    finally { opening = false; }
  }

  const server = http.createServer((req, res) => {
    const no = (s, t) => { res.writeHead(s, {'content-type': 'text/plain'}); res.end(t); }, url = (req.url || '/').split('?')[0];
    if (!allowed({host: req.headers.host, origin: req.headers.origin, port: server.address().port})) return no(403, 'only this PC');
    if (req.method !== 'GET') return no(405, 'GET only');
    const head = {'cache-control': 'no-cache', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self' ws://127.0.0.1:* ws://localhost:*; img-src 'self' blob:; frame-ancestors 'none'"};
    if (PAGE[url]) { res.writeHead(200, {...head, 'content-type': PAGE[url][1]}); return res.end(fs.readFileSync(path.join(HERE, PAGE[url][0]))); }
    const name = /^\/move\/([a-z0-9_]{1,19})\.pack$/.exec(url)?.[1], file = url === '/lumos.pack' ? path.join(dataDir, 'voice', 'lumos.pack') : name ? path.join(movesDir, name + '.pack') : null;
    if (!file) return no(404, 'not found');
    fs.stat(file, (e, st) => {
      if (e || !st.isFile()) return no(404, 'not found'); const tag = `"${st.size}-${Math.round(st.mtimeMs)}"`;
      if (req.headers['if-none-match'] === tag) { res.writeHead(304, head); return res.end(); }
      res.writeHead(200, {...head, 'content-type': 'application/octet-stream', 'content-length': st.size, etag: tag}); fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
    });
  });
  const wss = new WebSocketServer({noServer: true, maxPayload: 64 * 1024});
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {});
    if (req.url !== '/live' || !allowed({host: req.headers.host, origin: req.headers.origin, port: server.address().port, needOrigin: true})) return socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    wss.handleUpgrade(req, socket, head, page => {
      for (const p of pages) p.close(4000, 'opened somewhere else');   // one window at a time, or he would hear and speak twice
      pages.add(page); page.on('error', () => {});
      page.send(JSON.stringify({type: 'monitor', ...state}));
      page.on('message', (data, binary) => {
        if (up?.readyState !== WebSocket.OPEN || !pages.has(page)) return;
        if (binary) { if (data.length !== 1920) return; try { up.send(codecs.encoder.encode(new Int16Array(data.buffer.slice(data.byteOffset, data.byteOffset + 1920)))); } catch { /* one packet less */ } return; }
        let x; try { x = JSON.parse(data.toString()); } catch { return; }
        if (x?.type === 'listen' && ['start', 'stop'].includes(x.state)) up.say({type: 'listen', state: x.state, ...(x.state === 'start' ? {mode: 'auto'} : {})});
        else if (x?.type === 'abort') up.say({type: 'abort'});
      });
      page.on('close', () => { pages.delete(page); if (!pages.size) { clearTimeout(timer); const w = up; up = null; w?.close(); state = {state: 'off'}; } });
      if (up?.readyState === WebSocket.OPEN) { const w = up; up = null; w.close(); }   // a new window begins with a fresh connection: sky, mood and hello
      connect();
    });
  });
  await new Promise((ok, no) => { server.once('error', no); server.listen(port, '127.0.0.1', ok); });
  return {port: () => server.address().port, status: () => ({...state, pages: pages.size}), async stop() { stopped = true; clearTimeout(timer); for (const p of pages) p.terminate(); up?.terminate(); await new Promise(ok => { server.close(ok); server.closeAllConnections?.(); }); }};
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dataDir = process.env.NIMBUS_DATA || path.join(path.dirname(path.dirname(HERE)), 'data');
  createMonitor({dataDir, port: Number(process.env.LUMOS_MONITOR_PORT || 8799)}).then(m => console.log(`Lumos on the monitor: http://127.0.0.1:${m.port()}`), e => { console.error(e.code === 'EADDRINUSE' ? 'It is already running.' : e.message); process.exit(e.code === 'EADDRINUSE' ? 0 : 1); });
}
