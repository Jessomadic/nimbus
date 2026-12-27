// Lumos Display, step 17: the voice put together.
// createVoice({db, getConfig, dataDir, lumos, turns, speech, warm, log}) wires the
// gateway (step 10), the screens (step 09), the sessions (step 13), the answers
// (step 15), the quick models (step 16) and the warm client (step 16) into one
// object. What the owner says and hears is never written to the log.
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {createScreens, createGuard} from './screens.js';
import {createFinder} from './finder.js';
import {createFiles} from './files.js';
import {createSession} from './session.js';
import {createAnswers} from './answers.js';
import {createQuick} from './quick.js';
import {createWakeCheck} from './wake-check.js'; // step 45: the second check of the word "Lumos"
import {needsFull} from './words.js';

const ONLY_ANSWERS = 'I can only answer questions by voice right now.';
const RECENT_MS = 30 * 60 * 1000; // the quick questions and answers are kept half an hour
const RECENT_MAX = 6; // at most this many texts
// Step 17b: Opus and the gateway load late (on the first connection and inside
// start()), so a missing package never ends Nimbus before the voice runs. The
// Opus path stays fixed next to the program so the import never depends on package exports.
const opusUrl = new URL('../../node_modules/libopus-wasm/dist/index.js', import.meta.url).href;
// Step 17b: with rights 'answers' a hand-over of the quick model is refused here.
const REFUSE = new Error('rights: only answers');

export function createVoice({db, getConfig, dataDir, lumos, turns, speech, warm, wakeCheck = createWakeCheck, log = console}) {
  let gateway = null;
  let finder = null;
  let word = null; // step 45: the wake-word check of the large model, when it is set up
  let screens = null;
  let lastError = null;
  const sessions = new Set(); // one entry per connection: {conn, session, closed, decoder, encoder}
  const recent = []; // {who, text, at} of the quick questions and answers

  const getScreens = () => screens || (screens = createScreens({db}));

  // Step 17b: the warm client is prepared without waiting; its errors, also of
  // the promise, are ignored.
  const prepareWarm = () => { try { warm?.prepare?.()?.catch?.(() => {}); } catch { /* ignored */ } };

  // The name the prompts use for the person Lumos serves.
  const ownerName = () => {
    try {
      const l = lumos();
      if (typeof l?.ownerName === 'function') return String(l.ownerName());
    } catch { /* the Lumos of the moment may not answer */ }
    const n = getConfig().lumos?.ownerName;
    return typeof n === 'string' && n.trim() ? n.trim() : 'the owner';
  };

  // The order of the quick models: the setting, else the waterfall of the bot, else a short list.
  const order = () => {
    const cfg = getConfig();
    const v = cfg.voice || {};
    if (Array.isArray(v.quickOrder) && v.quickOrder.length) return v.quickOrder;
    try {
      const botId = cfg.lumos?.botId;
      if (botId != null) {
        const row = db.prepare('SELECT model_waterfall FROM bots WHERE id = ?').get(botId);
        const list = row?.model_waterfall ? JSON.parse(row.model_waterfall) : null;
        if (Array.isArray(list) && list.length) return list;
      }
    } catch { /* no waterfall: the short list below */ }
    return ['sol', 'claude-sonnet', 'local'];
  };

  const remember = (who, text) => {
    recent.push({who, text: String(text ?? '').slice(0, 400), at: Date.now()});
    while (recent.length > RECENT_MAX) recent.shift();
  };

  const context = () => {
    const cut = Date.now() - RECENT_MS;
    return {
      owner: ownerName(),
      now: new Date().toLocaleString('en-US', {weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit'}),
      recent: recent.filter(r => r.at > cut).slice(-RECENT_MAX),
    };
  };

  // The answers of step 15. A note remembers the exchange and tells Lumos what was said.
  const answers = createAnswers({
    quick: createQuick({order, turns, context}),
    // Step 17b: the setting is read anew for each request; with 'answers' nothing
    // ever reaches the full Lumos.
    full: x => {
      if (getConfig().voice?.rights === 'answers') throw REFUSE;
      return lumos().heard(x);
    },
    note: (asked, said) => {
      remember('owner', asked);
      remember('lumos', said);
      // Step 41: with 'answers' nothing reaches the full Lumos, so nothing is noted for him.
      if (getConfig().voice?.rights === 'answers') return;
      lumos().recordSent('voice-' + randomUUID(),
        'A quick answer by voice. ' + ownerName() + ' asked: "' + asked + '" You said: "' + said + '"');
    },
    // Step 42: the voice reports whether a handed-over reply was played to the
    // end. An error of the report is logged, without the text of the reply.
    delivered: x => {
      try { lumos().voiceHeard(x); }
      catch (err) { log.error?.('voice: report failed:', (err && err.message) || err); }
    },
  });

  // With rights 'answers' a text that needs the full Lumos is not passed on, and a
  // hand-over of the quick model is refused too: the first words are not said, what
  // was passed on is taken back by answers itself, and the refusal answers.
  const answerFor = (text, opts) => {
    const only = getConfig().voice?.rights === 'answers';
    if (only && needsFull(text)) {
      opts.onText(ONLY_ANSWERS);
      return Promise.resolve(ONLY_ANSWERS);
    }
    if (!only) return answers.answer(text, opts);
    return answers.answer(text, {
      ...opts,
      onText: (t, mark) => { if (!(mark && mark.ack)) opts.onText(t, mark); }, // no 'One moment.'
    }).catch(err => {
      if (err !== REFUSE) throw err;
      opts.onText(ONLY_ANSWERS);
      return ONLY_ANSWERS;
    });
  };

  // Step 18b: the settings a screen must apply, sent as one message. An error of
  // a connection never comes out.
  const sendSettings = conn => {
    const s = conn.screen?.settings;
    if (!s) return;
    try { conn.send?.({type: 'lumos', volume: s.volume, brightness: s.brightness, dim_minutes: s.dimMinutes}); } catch { /* the connection is gone */ }
  };

  // Step 18b: end every open connection of this screen, also one that is still
  // waiting for Opus (without a session) and one that is just being answered.
  const closeConnections = id => {
    // Step 37: the gateway ends its connections first, also one that has not
    // said hello yet and never reached a session here.
    try { gateway?.drop(id); } catch { /* the gateway is gone */ }
    for (const e of [...sessions]) {
      if (e.conn.screen?.id !== id) continue;
      sessions.delete(e); // step 18c: out of the list at once
      e.closed = true; // step 18c: one waiting for Opus never gets a session
      try { e.session?.stop(); } catch { /* the session is gone */ }
      try { e.conn.close(); } catch { /* the connection is gone */ }
    }
  };

  // One connection: the codec is made while the screen may already send; the sound
  // that arrives before is kept. After close both are freed.
  function connect(conn) {
    const entry = {conn, session: null, closed: false, decoder: null, encoder: null};
    sessions.add(entry);
    sendSettings(conn); // step 18b: once at the beginning of every connection
    const held = [];
    let attached = false;
    conn.on('message', m => { if (!attached) held.push(['message', m]); });
    conn.on('sound', p => { if (!attached) held.push(['sound', p]); });
    conn.on('close', () => {
      entry.closed = true;
      sessions.delete(entry);
      try { entry.decoder?.free(); } catch { /* already freed */ }
      try { entry.encoder?.free(); } catch { /* already freed */ }
    });
    (async () => {
      const m = await import(opusUrl); // step 17b: loaded when the screen connects
      const decoder = await m.createDecoder({sampleRate: 16000, channels: 1});
      const encoder = await m.createEncoder({sampleRate: 24000, channels: 1, frameSize: 1440, application: m.Application.Voip, bitrate: 32000});
      if (entry.closed) { // the screen went while the codec was made
        try { decoder.free(); } catch { /* ignore */ }
        try { encoder.free(); } catch { /* ignore */ }
        return;
      }
      entry.decoder = decoder;
      entry.encoder = encoder;
      entry.session = createSession({
        connection: conn,
        hear: b => { if (!speech) throw new Error('no speech service'); return speech.hear(b); },
        speak: x => { if (!speech) throw new Error('no speech service'); return speech.speak(x); },
        answer: answerFor,
        codec: {
          // A packet that cannot be decoded counts as 960 zeros.
          decode: packet => { try { return decoder.decode(packet); } catch { return new Int16Array(960); } },
          encode: packet => encoder.encode(packet),
        },
        now: () => performance.now(),
        later: (fn, ms) => setTimeout(fn, ms),
        cancel: t => clearTimeout(t),
        onListen: prepareWarm, // step 17b: the quick model is prepared while he listens
        wake: () => word?.open() ?? null, // step 45: the session uses it in step 46
      });
      attached = true;
      for (const [ev, arg] of held.splice(0)) conn.emit(ev, arg);
    })().catch(err => {
      // Step 17b: a codec that cannot load ends this connection only.
      lastError = String(err?.message ?? err);
      log.error?.('voice: codec failed:', lastError);
      try { conn.close(); } catch { /* the connection is gone */ }
    });
  }

  return {
    // Never throws: a failure stays in status().lastError.
    async start() {
      if (gateway) return; // step 17b: a second start does nothing
      try {
        const v = getConfig().voice || {};
        if (v.enabled !== true) return;
        const tls = {
          cert: fs.readFileSync(path.join(dataDir, 'voice', 'tls', 'cert.pem')),
          key: fs.readFileSync(path.join(dataDir, 'voice', 'tls', 'key.pem')),
        };
        // Step 17b: the gateway loads here, so a missing package ends nothing.
        const {createGateway} = await import('./gateway.js');
        const gw = createGateway({screens: getScreens(), guard: createGuard(), tls, port: v.port, onConnect: connect,
          files: createFiles({dir: path.join(dataDir, 'voice')})}); // step 33: the animations and the screen software
        await gw.start();
        gateway = gw;
        lastError = null;
        prepareWarm(); // step 17b: start does not wait for the warm client
        // Step 45: the large model checks the word "Lumos" when a program and a
        // model are set up. A failure here ends nothing; it stays in lastError.
        try {
          if (v.wakePython && fs.existsSync(path.join(dataDir, v.wakeModel))) {
            word = wakeCheck({python: v.wakePython, model: path.join(dataDir, v.wakeModel), log});
            word.start();
          }
        } catch (err) {
          lastError = 'wake-check: ' + String(err?.message ?? err);
          log.warn?.('voice: wake check failed:', lastError);
        }
        // Step 26/17b: the finder answers the UDP question; when it fails the
        // gateway goes on and the failure stays in lastError.
        try {
          finder = createFinder({port: gw.port()});
          await finder.start();
        } catch (err) {
          lastError = 'finder: ' + String(err?.message ?? err);
          log.warn?.('voice: finder failed:', lastError);
        }
      } catch (err) {
        lastError = String(err?.message ?? err);
        log.error?.('voice: start failed:', lastError);
      }
    },
    async stop() {
      for (const e of [...sessions]) { try { e.session?.stop(); } catch { /* the session is gone */ } }
      sessions.clear();
      const gw = gateway;
      gateway = null;
      const fd = finder;
      finder = null;
      try { await fd?.stop(); } catch { /* the finder is gone */ }
      try { await gw?.stop(); } catch { /* the gateway is gone */ }
      try { warm?.stop?.(); } catch { /* the warm client is gone */ }
      const w = word; // step 45: the wake-word check is stopped and forgotten
      word = null;
      try { w?.stop?.(); } catch { /* the program is gone */ }
    },
    status() {
      const v = getConfig().voice || {};
      return {
        enabled: v.enabled === true,
        listening: !!gateway,
        port: gateway ? gateway.port() : null,
        lastError,
        connected: [...sessions].filter(e => !e.closed).map(e => e.conn.screen.id),
        wordCheck: word ? word.ready?.() === true : false, // step 45
      };
    },
    // The screens are made when they are first needed, also while voice is off.
    get screens() { return getScreens(); },
    // Step 18b: the screen controls of the owner. Errors of screens (unknown_code,
    // not_found ...) come out as they are; an error of a connection never does.
    approveScreen(code, name) {
      const screen = getScreens().approve(code, name);
      closeConnections(screen.id); // the same device paired anew: its old connection ends
      return screen;
    },
    updateScreen(id, {name, settings} = {}) {
      const screen = getScreens().update(id, {name, settings});
      for (const e of [...sessions]) {
        if (e.conn.screen?.id !== id) continue;
        e.conn.screen = screen; // followUp counts from the next answer on
        if (settings !== undefined) sendSettings(e.conn); // step 18b: B
      }
      return screen;
    },
    removeScreen(id) {
      const existed = getScreens().remove(id);
      if (existed) closeConnections(id); // also when it is just being answered
      return existed;
    },
    // True when somebody still waits for this task; false when nothing runs.
    voiceReply(x) { return answers.voiceReply(x); },
    // Events of Nimbus that concern a spoken answer. Never throws.
    event(type, data) {
      try {
        if (type === 'answer_live') { answers.live(data); return; }
        if (type === 'task_event' && data && typeof data === 'object') {
          const t = data.type;
          if (t === 'task.error' || t === 'task.stopped' || t === 'task.needs_review') {
            answers.ended({runId: data.run_id ?? data.runId, status: t.slice(5)});
          }
        }
      } catch { /* an event never breaks Nimbus */ }
    },
  };
}
