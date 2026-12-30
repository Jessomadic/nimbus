// Lumos Display, step 10: the door for the screens. TLS + WebSocket gateway.
// Only the home network may talk to it; screens arrive over /xiaozhi/ota/
// and connect with a WebSocket on /voice using a key from runtime/voice/screens.js.
import https from 'node:https';
import fs from 'node:fs';
import {randomBytes} from 'node:crypto';
import {EventEmitter} from 'node:events';
import {pipeline} from 'node:stream/promises';
import {WebSocketServer} from 'ws';
import {inOrder} from './moves.js';

const MAX_BODY = 16 * 1024; // the OTA report is at most 16 KB
const MAX_FILES = 4; // at most this many files are sent at the same time (step 33)
const MAX_PER_ADDR = 16; // at most this many open connections of one address (step 37)
const MAX_MESSAGE = 64 * 1024; // a WebSocket message is at most 64 KB
const HELLO_AUDIO = {format: 'opus', sample_rate: 24000, channels: 1, frame_duration: 60};

// The address without a ::ffff: prefix in front.
const bare = address => (typeof address === 'string' && address.startsWith('::ffff:') ? address.slice(7) : address);

// Only the home network: 127/8, 10/8, 172.16/12, 192.168/16, ::1, fe80:, fc.., fd..
export function isHome(address) {
  const a = bare(address);
  if (typeof a !== 'string' || a === '') return false;
  if (a === '::1') return true;
  const v4 = a.split('.');
  if (v4.length === 4 && v4.every(p => /^\d{1,3}$/.test(p))) {
    const [x, y] = v4.map(Number);
    if (v4.some(p => Number(p) > 255)) return false;
    if (x === 127 || x === 10) return true;
    if (x === 172 && y >= 16 && y <= 31) return true;
    if (x === 192 && y === 168) return true;
    return false;
  }
  const low = a.toLowerCase();
  return low.startsWith('fe80:') || low.startsWith('fc') || low.startsWith('fd');
}

export function createGateway({screens, guard, tls, host = '0.0.0.0', port, onConnect, firmware = () => null, helloMs = 10000, pingMs = 20000, files = null, moves = null, scene = () => null, urgent = () => null, broken = () => null, dropped = () => {}, sendMs = 30000} = {}) {
  const clients = new Map(); // ws -> {conn, screen, alive, helloTimer}
  const active = new Map(); // screen id -> {ws, conn} (one connection per screen)
  const sockets = new Set();
  const perAddr = new Map(); // address -> open connections (step 37)
  // Step 37: the two kinds of downloads are counted separately, so a stranger
  // holding /lumos.bin cannot keep a screen from its animations.
  // A conversation goes first. A download that is only broken off by the screen leaves so much on the way that nothing else gets through for two
  // to three seconds, and his voice stops (measured on the real screen, 2026-12-29). So it is ended here, before the first sound, and at once:
  // a reset also throws away what this PC has not sent yet. The screen loads the movement again later.
  const loading = new Map();   // screen -> what is being sent to it
  const talked = new Map();    // screen -> when something was last said or heard; until three seconds after that no download begins either
  const quiet = id => { talked.set(id, performance.now()); for (const res of loading.get(id) ?? []) { const s = res.socket; try { if (s?._parent?.resetAndDestroy) s._parent.resetAndDestroy(); } catch { /* then without a reset */ } res.destroy(); } };
  let sendingPack = 0, sendingProgram = 0, sendingMoves = 0; // step 51: the movements have their own counter
  let server = null, wss = null, pingTimer = null, stopping = false;

  const json = (res, status, value) => {
    const body = JSON.stringify(value);
    res.writeHead(status, {'content-type': 'application/json', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(body)});
    res.end(body);
  };

  const serverTime = () => ({timestamp: Date.now(), timezone_offset: -new Date().getTimezoneOffset()});

  // An answer may still go out: nothing sent yet and the connection is there.
  const alive = res => !res.headersSent && !res.writableEnded && !res.destroyed;

  const firmwareOf = (screen, version) => firmware(screen) || {version: screen?.firmware ?? (version || null), url: ''};

  // B. A screen reports on GET or POST /xiaozhi/ota/ (with or without the last /).
  async function ota(req, res) {
    const chunks = [];
    let size = 0, tooBig = false;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY) { tooBig = true; break; }
      chunks.push(chunk);
    }
    if (tooBig) return json(res, 413, {error: 'body too large'});
    let version = '';
    try {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      if (body && typeof body === 'object') version = body.application?.version ?? '';
    } catch { /* a broken body simply has no version */ }
    const address = bare(req.socket.remoteAddress);
    let result;
    // Step 37: the address goes along, so screens can hold at most two codes of one address.
    try { result = screens.contact({deviceId: req.headers['device-id'], clientId: req.headers['client-id'], firmware: version || '', address}); }
    catch { if (alive(res)) json(res, 500, {error: 'server error'}); return; } // an error of the database must not end Nimbus
    if (result.state === 'refused') {
      guard.failed(address);
      return json(res, 400, {error: 'refused'});
    }
    if (result.state === 'full') return json(res, 503, {error: 'the screens are full'});
    // Step 33: the software of the screen comes from the files when firmware()
    // gives nothing; a known screen also hears of the animations.
    let firmwareValue = firmwareOf(result.screen, version);
    let lumos;
    if (files) {
      const program = await files.program().catch(() => null);
      if (program && !firmware(result.screen)) firmwareValue = {version: program.version, url: 'https://' + req.headers.host + '/lumos.bin'};
      if (result.state === 'known') {
        const pack = await files.pack().catch(() => null);
        if (pack) lumos = {url: 'https://' + req.headers.host + '/lumos.pack', size: pack.size, sha256: pack.sha256};
      }
    }
    const base = {server_time: serverTime(), firmware: firmwareValue, ...(lumos ? {lumos} : {})};
    if (result.state === 'waiting') {
      return json(res, 200, {...base, activation: {code: result.code, message: 'Confirm in Nimbus: ' + result.code, timeout_ms: 30000}});
    }
    return json(res, 200, {...base, websocket: {url: 'wss://' + req.headers.host + '/voice', token: result.key, version: 1}});
  }

  // Step 33: GET /lumos.pack (a key of a screen) and GET /lumos.bin (no key).
  // The path is matched as it comes, without the trailing slash being cut off.
  async function sendFile(req, res, name) {
    const address = bare(req.socket.remoteAddress);
    if (name === 'pack') {
      const header = req.headers.authorization || '';
      const key = header.startsWith('Bearer ') ? header.slice(7) : '';
      const screen = key ? screens.open(key) : null;
      if (!screen) {
        guard.failed(address);
        return json(res, 401, {error: 'unauthorized'});
      }
      guard.passed(address);
    }
    if (!files) return json(res, 404, {error: 'not found'});
    const info = await (name === 'pack' ? files.pack() : files.program()).catch(() => null);
    if (!info) return json(res, 404, {error: 'not found'});
    if (name === 'pack' ? sendingPack >= MAX_FILES : sendingProgram >= MAX_FILES) return json(res, 503, {error: 'busy'});
    if (name === 'pack') sendingPack++; else sendingProgram++;
    try {
      res.writeHead(200, {'content-type': 'application/octet-stream', 'content-length': info.size});
      // Step 26b: a screen that stops reading keeps a place for ever; when
      // nothing could be sent for sendMs the connection ends and the place is
      // free again. A slow download that keeps moving is never cut.
      res.setTimeout(sendMs, () => res.destroy());
      // A screen that goes away or a file that cannot be read ends only this
      // connection; the stream closes the file itself.
      await pipeline(fs.createReadStream(info.file), res);
    } catch { /* only this connection ends */ }
    finally { if (name === 'pack') sendingPack--; else sendingProgram--; }
  }

  // Step 51: GET /moves.json and GET /moves/<name>.pack, both with the key of
  // a screen like /lumos.pack. The path is taken as it comes: nothing is
  // decoded, no slash is cut off.
  async function movesRoute(req, res, raw) {
    const address = bare(req.socket.remoteAddress);
    const header = req.headers.authorization || '';
    const key = header.startsWith('Bearer ') ? header.slice(7) : '';
    const screen = key ? screens.open(key) : null;
    if (!screen) {
      guard.failed(address);
      return json(res, 401, {error: 'unauthorized'});
    }
    guard.passed(address);
    if (!moves) return json(res, 404, {error: 'not found'});
    if (raw === '/moves.json') {
      const list = await moves.list().catch(() => null);
      if (!list) return json(res, 404, {error: 'not found'});
      // Only the three fields of step 51, never the path of this PC.
      // A file that is broken on the card is left out once: the screen throws it away, and with the next list it loads it again.
      const bad = broken(), left = bad?.size ? list.filter(m => bad.has(m.name)).map(m => m.name) : []; if (left.length) { for (const n of left) list.splice(list.findIndex(m => m.name === n), 1); dropped(left); }
      return json(res, 200, {moves: inOrder(list, scene(), urgent()).map(({name, size, sha256}) => ({name, size, sha256}))});
    }
    const name = raw.slice('/moves/'.length, -'.pack'.length);
    const info = await moves.one(name).catch(() => null);
    if (!info) return json(res, 404, {error: 'not found'});
    if (sendingMoves >= MAX_FILES || performance.now() - (talked.get(screen.id) ?? -Infinity) < 3000) return json(res, 503, {error: 'busy'});
    sendingMoves++;
    const mine = loading.get(screen.id) ?? new Set(); loading.set(screen.id, mine.add(res));
    try {
      // A screen that was interrupted asks only for the rest; its hash at the end shows whether it is still the same file.
      const part = /^bytes=(\d{1,12})-$/.exec(String(req.headers.range ?? '')), start = part && +part[1] < info.size ? +part[1] : 0;
      res.writeHead(start ? 206 : 200, {'content-type': 'application/octet-stream', 'content-length': info.size - start, ...(start ? {'content-range': `bytes ${start}-${info.size - 1}/${info.size}`} : {})});
      // Step 26b as for /lumos.pack: a stalled download ends and frees its place.
      res.setTimeout(sendMs, () => res.destroy());
      await pipeline(fs.createReadStream(info.file, {highWaterMark: 4096, start}), res);   // small pieces: the screen never waits long for the rest of one
    } catch { /* only this connection ends */ }
    finally { sendingMoves--; mine.delete(res); if (!mine.size) loading.delete(screen.id); }
  }

  function httpHandler(req, res) {
    if (!isHome(bare(req.socket.remoteAddress))) return json(res, 403, {error: 'forbidden'});
    if (!guard.allowed(bare(req.socket.remoteAddress))) return json(res, 429, {error: 'too many attempts'});
    const raw = (req.url || '/').split('?')[0];
    const path = raw.replace(/\/+$/, '') || '/';
    if (req.method === 'GET' && (raw === '/lumos.pack' || raw === '/lumos.bin')) {
      // An error of the file route must not end Nimbus either.
      return sendFile(req, res, raw === '/lumos.pack' ? 'pack' : 'program')
        .catch(() => { if (alive(res)) json(res, 500, {error: 'server error'}); });
    }
    if (req.method === 'GET' && (raw === '/moves.json' || (raw.startsWith('/moves/') && raw.endsWith('.pack')))) {
      // An error of the movement route must not end Nimbus either.
      return movesRoute(req, res, raw).catch(() => { if (alive(res)) json(res, 500, {error: 'server error'}); });
    }
    if ((req.method === 'GET' || req.method === 'POST') && path === '/xiaozhi/ota') {
      // A report that breaks off or any other error of ota must not end Nimbus.
      return ota(req, res).catch(() => { if (alive(res)) json(res, 400, {error: 'bad request'}); });
    }
    json(res, 404, {error: 'not found'});
  }

  // A listener that throws must not end Nimbus.
  const emit = (conn, event, arg) => { try { conn.emit(event, arg); } catch { /* a broken listener is ignored */ } };

  // C. The WebSocket on /voice.
  function attach(ws, screen, key, address) {
    ws.on('error', () => {}); // a message above 64 KB or a broken frame closes only this connection
    guard.passed(address);
    const conn = new EventEmitter();
    conn.screen = screen;
    let sessionId = null, ended = false, greeted = false;
    conn.send = object => { if (object?.type === 'tts' && object.state === 'start') quiet(screen.id); if (!ended && ws.readyState === ws.OPEN) ws.send(JSON.stringify({...object, session_id: sessionId})); };
    conn.sound = packet => { talked.set(screen.id, performance.now()); if (!ended && ws.readyState === ws.OPEN) ws.send(packet); };
    let killTimer = null;
    // Step 18c: a manipulated device ignores the goodbye; when the connection is
    // still there after 1 s it is cut by force. The timer is cancelled when the
    // connection closes by itself.
    const bye = code => {
      if (ws.readyState !== ws.OPEN) return;
      ws.close(code);
      killTimer = setTimeout(() => {
        killTimer = null;
        if (!ended) { try { ws.terminate(); } catch { /* already gone */ } }
      }, 1000);
      killTimer.unref?.();
    };
    conn.close = () => bye();
    const entry = {conn, screen, alive: true, helloTimer: null, bye, greeted: false};
    clients.set(ws, entry);
    entry.helloTimer = setTimeout(() => bye(4002), helloMs); // no hello in time

    ws.on('pong', () => { entry.alive = true; });
    ws.on('message', (data, isBinary) => {
      if (!greeted) {
        // Only a proper hello may start; anything else closes with 4001.
        if (isBinary) return bye(4001);
        let msg;
        try { msg = JSON.parse(data.toString()); } catch { return bye(4001); }
        if (!msg || typeof msg !== 'object' || msg.type !== 'hello' || msg.transport !== 'websocket' ||
            !msg.audio_params || msg.audio_params.format !== 'opus' ||
            msg.audio_params.sample_rate !== 16000 || msg.audio_params.channels !== 1) return bye(4001);
        // Step 37: the key is looked at again with the hello; a screen removed
        // or paired anew in between gets no answer and is ended with 4003.
        let fresh;
        try { fresh = screens.open(key); } catch { return bye(4003); }
        if (!fresh || fresh.id !== screen.id) return bye(4003);
        greeted = true;
        entry.greeted = true;
        quiet(fresh.id);
        entry.screen = fresh;
        conn.screen = fresh;
        clearTimeout(entry.helloTimer);
        sessionId = conn.sessionId = randomBytes(8).toString('hex');
        ws.send(JSON.stringify({type: 'hello', transport: 'websocket', session_id: sessionId, audio_params: HELLO_AUDIO}));
        const prev = active.get(fresh.id); // one connection per screen
        // Step 18c: the old connection gets the same forced end as any other.
        if (prev && prev.ws !== ws) { const pe = clients.get(prev.ws); if (pe?.bye) pe.bye(4000); else prev.ws.close(4000); }
        active.set(fresh.id, {ws, conn});
        try { onConnect?.(conn); } catch { return bye(1011); } // an error in Nimbus stays with this connection
        return;
      }
      if (isBinary) talked.set(entry.screen.id, performance.now());
      if (isBinary) return emit(conn, 'sound', Buffer.isBuffer(data) ? data : Buffer.from(data));
      let msg;
      try { msg = JSON.parse(data.toString()); } catch { return; } // not JSON: ignored
      if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return; // not an object with a type: ignored
      if (msg.type === 'listen' && msg.state !== 'stop') quiet(entry.screen.id);
      emit(conn, 'message', msg);
    });
    ws.on('close', () => {
      ended = true;
      if (killTimer) { clearTimeout(killTimer); killTimer = null; } // step 18c: closed by itself
      clearTimeout(entry.helloTimer);
      clients.delete(ws);
      const current = active.get(entry.screen?.id);
      if (current && current.conn === conn) active.delete(entry.screen?.id);
      emit(conn, 'close');
    });
  }

  function upgradeHandler(req, socket, head) {
    socket.on('error', () => {}); // a connection that is reset while it asks must not end Nimbus
    const address = bare(req.socket.remoteAddress);
    const reject = (status, text) => { socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); };
    if (!isHome(address)) return reject(403, 'Forbidden');
    if (!guard.allowed(address)) return reject(429, 'Too Many Requests');
    const path = (req.url || '/').split('?')[0];
    if (path !== '/voice') return reject(404, 'Not Found');
    const header = req.headers.authorization || '';
    const key = header.startsWith('Bearer ') ? header.slice(7) : '';
    // Step 37: a locked database must not end Nimbus; this connection gets a 500.
    let screen;
    try { screen = key ? screens.open(key) : null; }
    catch { return reject(500, 'Internal Server Error'); }
    if (!screen) {
      guard.failed(address);
      return reject(401, 'Unauthorized');
    }
    wss.handleUpgrade(req, socket, head, ws => attach(ws, screen, key, address));
  }

  // Step 37: end every connection of this screen. One that has said hello gets
  // the polite 4000; one that has not is ended at once.
  function drop(id) {
    for (const [ws, entry] of clients) {
      if (entry.screen?.id !== id) continue;
      if (entry.greeted) entry.bye(4000);
      else { try { ws.terminate(); } catch { /* already gone */ } }
    }
  }

  return {
    async start() {
      wss = new WebSocketServer({noServer: true, maxPayload: MAX_MESSAGE});
      server = https.createServer(tls, httpHandler);
      // Step 37: at most MAX_PER_ADDR open connections of one address; another
      // is destroyed at once and never gets a place in sockets.
      server.on('connection', s => {
        const addr = bare(s.remoteAddress);
        if ((perAddr.get(addr) || 0) >= MAX_PER_ADDR) { s.on('error', () => {}); return s.destroy(); }
        perAddr.set(addr, (perAddr.get(addr) || 0) + 1);
        sockets.add(s);
        s.on('error', () => {});
        s.on('close', () => { sockets.delete(s); perAddr.set(addr, Math.max(0, (perAddr.get(addr) || 1) - 1)); });
      });
      server.on('upgrade', upgradeHandler);
      await new Promise((ok, no) => { server.once('error', no); server.listen(port, host, ok); });
      server.on('error', () => {}); // an error of the server itself must not end Nimbus
      wss.on('error', () => {}); // the same for the WebSocket server
      pingTimer = setInterval(() => {
        for (const [ws, entry] of clients) {
          if (!entry.alive) ws.terminate(); // no pong since the ping before
          else { entry.alive = false; ws.ping(); }
        }
      }, pingMs);
    },
    async stop() {
      if (stopping) return;
      stopping = true;
      clearInterval(pingTimer);
      for (const [ws] of clients) ws.terminate();
      clients.clear();
      active.clear();
      for (const s of sockets) s.destroy();
      sockets.clear();
      if (server) await new Promise(ok => server.close(ok));
      server = null;
    },
    port() { return server?.address()?.port ?? null; },
    drop,
  };
}
