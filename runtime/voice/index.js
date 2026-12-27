// Lumos Display, step 17: the voice put together.
// createVoice({db, getConfig, dataDir, lumos, turns, speech, warm, log}) wires the
// gateway (step 10), the screens (step 09), the sessions (step 13), the answers
// (step 15), the quick models (step 16) and the warm client (step 16) into one
// object. What the owner says and hears is never written to the log.
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {createGateway} from './gateway.js';
import {createScreens, createGuard} from './screens.js';
import {createSession} from './session.js';
import {createAnswers} from './answers.js';
import {createQuick} from './quick.js';
import {needsFull} from './words.js';

const ONLY_ANSWERS = 'I can only answer questions by voice right now.';
const RECENT_MS = 30 * 60 * 1000; // the quick questions and answers are kept half an hour
const RECENT_MAX = 6; // at most this many texts
// Opus lives next to the program; the path is fixed so the import never depends on package exports.
const opusP = import(new URL('../../node_modules/libopus-wasm/dist/index.js', import.meta.url).href);

export function createVoice({db, getConfig, dataDir, lumos, turns, speech, warm, log = console}) {
  let gateway = null;
  let screens = null;
  let lastError = null;
  const sessions = new Set(); // one entry per connection: {conn, session, closed, decoder, encoder}
  const recent = []; // {who, text, at} of the quick questions and answers

  const getScreens = () => screens || (screens = createScreens({db}));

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
    full: x => lumos().heard(x),
    note: (asked, said) => {
      remember('owner', asked);
      remember('lumos', said);
      lumos().recordSent('voice-' + randomUUID(),
        'A quick answer by voice. ' + ownerName() + ' asked: "' + asked + '" You said: "' + said + '"');
    },
  });

  // With rights 'answers' a text that needs the full Lumos is not passed on.
  const answerFor = (text, opts) => {
    if (getConfig().voice?.rights === 'answers' && needsFull(text)) {
      opts.onText(ONLY_ANSWERS);
      return Promise.resolve(ONLY_ANSWERS);
    }
    return answers.answer(text, opts);
  };

  // One connection: the codec is made while the screen may already send; the sound
  // that arrives before is kept. After close both are freed.
  function connect(conn) {
    const entry = {conn, session: null, closed: false, decoder: null, encoder: null};
    sessions.add(entry);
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
      const m = await opusP;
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
      });
      attached = true;
      for (const [ev, arg] of held.splice(0)) conn.emit(ev, arg);
    })().catch(() => { try { conn.close(); } catch { /* the connection is gone */ } });
  }

  return {
    // Never throws: a failure stays in status().lastError.
    async start() {
      try {
        const v = getConfig().voice || {};
        if (v.enabled !== true) return;
        const tls = {
          cert: fs.readFileSync(path.join(dataDir, 'voice', 'tls', 'cert.pem')),
          key: fs.readFileSync(path.join(dataDir, 'voice', 'tls', 'key.pem')),
        };
        const gw = createGateway({screens: getScreens(), guard: createGuard(), tls, port: v.port, onConnect: connect});
        await gw.start();
        gateway = gw;
        lastError = null;
        await warm?.prepare?.();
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
      try { await gw?.stop(); } catch { /* the gateway is gone */ }
      try { warm?.stop?.(); } catch { /* the warm client is gone */ }
    },
    status() {
      const v = getConfig().voice || {};
      return {
        enabled: v.enabled === true,
        listening: !!gateway,
        port: gateway ? gateway.port() : null,
        lastError,
        connected: [...sessions].filter(e => !e.closed).map(e => e.conn.screen.id),
      };
    },
    // The screens are made when they are first needed, also while voice is off.
    get screens() { return getScreens(); },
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
