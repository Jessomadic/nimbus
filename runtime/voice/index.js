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
import {createMoves, NAME} from './moves.js'; // step 53: the memory card of the screen
import {createSession} from './session.js';
import {createAnswers} from './answers.js';
import {createQuick} from './quick.js';
import {toldNote} from './told.js';
import {createRepairs} from './repairs.js';
import {createWakeCheck} from './wake-check.js'; // step 45: the second check of the word "Lumos"
import {createSky, momentOf, partsOf} from './sky.js';
import {forSmallSpeaker} from './small-speaker.js'; // the real sky over the house
import {createCharacter} from './character.js'; // his mood, and what he does by himself
import {needsFull, setMoves, setCharacter, MOODS} from './words.js'; // step 53: setMoves and the six feelings

const ONLY_ANSWERS = 'I can only answer questions by voice right now.';
const RECENT_MS = 30 * 60 * 1000; // the quick questions and answers are kept half an hour
const RECENT_MAX = 6; // at most this many texts
// Step 17b: Opus and the gateway load late (on the first connection and inside
// start()), so a missing package never ends Nimbus before the voice runs. The
// Opus path stays fixed next to the program so the import never depends on package exports.
const opusUrl = new URL('../../node_modules/libopus-wasm/dist/index.js', import.meta.url).href;
// Step 17b: with rights 'answers' a hand-over of the quick model is refused here.
const REFUSE = new Error('rights: only answers');

export function createVoice({db, getConfig, dataDir, lumos, turns, speech, warm, wakeCheck = createWakeCheck, ownLife = () => '', overheard = () => {}, hike = null, prepareModels = () => {}, repair = {}, movesMs = 20000, lifeMs = 60000,
  sky = createSky({place: () => getConfig().voice?.place ?? null}),
  character = createCharacter({file: path.join(dataDir, 'voice', 'character.json'), weather: () => momentOf(sky.scene())}), log = console}) {
  let gateway = null;
  let finder = null;
  let word = null; // step 45: the wake-word check of the large model, when it is set up
  let screens = null;
  let lastError = null;
  const sessions = new Set(); // one entry per connection: {conn, session, closed, decoder, encoder, card}
  const recent = []; // {who, text, at} of the quick questions and answers

  // Step 53: the memory card of the screen, seen from Nimbus. The list is read
  // after the gateway started and then every movesMs; a change tells every open
  // connection once. The card reports of the screens are kept with the connection.
  const moves = createMoves({dir: path.join(dataDir, 'voice', 'moves')});
  const repairs = createRepairs({db, make: repair.make ?? null, may: repair.may ?? (() => true), log});
  let latelyOf = null; // runtime/lumos-self: what he looked up by himself
  let lastList = []; // the list of the last reading, with the "when" texts
  let lastSig = null; // names and hashes of that list, or null before the first reading
  let movesTimer = null;
  let scanning = false;

  // His character: once a minute he learns what has become of the work of Nimbus, and perhaps he does something
  // small by himself. Two movements of the built-in memory belong to it too.
  const endings = [];
  const ALONE = [{name: 'happy', alone: ['cheerful'], drives: {pride: 0.25}}, {name: 'hello', alone: ['any'], drives: {company: 0.3}}];
  let lifeTimer = null;
  let workSince = 0; // seconds; work that ended after this is new
  // The sky and how he waits: told to every screen at the beginning of its connection and when it changes.
  let scene = null; // what the screens show now, null: no sky
  let waitsNow = 'idle', ran = null; // ran: the last movement he did by himself on a screen, and when it began
  const ways = () => bases().filter(m => m.waits?.length && [...sessions].some(e => !e.closed && canShow(e, m.name)));
  const tell = () => {
    let now = null, idle = 'idle';
    try { now = sky.scene(); idle = character.waits?.(ways()) || 'idle'; waitsNow = idle; } catch { /* he stays as he is */ }
    if (now !== scene) { scene = now; applyMoves(); }
    for (const e of sessions) {
      const word = (scene ?? '') + ' ' + idle;
      if (e.closed || e.told === word || (!e.told && scene === null && idle === 'idle')) continue;
      try { e.conn.send?.({type: 'lumos', scene: scene ?? '', idle}); e.told = word; } catch { /* the connection is gone */ }
    }
  };
  // Can this screen show this movement now? In the light of the sky, or without a sky in its plain form.
  const canShow = (e, base) => !!e.card && e.card.moves.includes(scene ? base + '_' + scene : base);
  const life = () => {
    tell();
    try {
      const done = db.prepare("SELECT status, ended_at FROM runs WHERE parent_run IS NULL AND ended_at > ? AND status IN ('done', 'error') ORDER BY ended_at LIMIT 50").all(workSince);
      for (const r of done) { character.worked(r.status === 'done'); workSince = Math.max(workSince, Number(r.ended_at) || 0); }
    } catch { /* without the runs only his own things count */ }
    const awake = [...sessions].filter(e => !e.closed && e.session);
    for (const e of awake) if (e.session.state() !== 'idle') e.shown = Date.now();
    if (!awake.length || awake.some(e => e.session.state() !== 'idle')) return; // never while somebody speaks with him
    const free = awake.filter(e => getScreens().get(e.conn.screen.id)?.settings?.alone !== false);
    if (!free.length) return;
    // Like the screen itself (lumos_view.cc): so many minutes after the last word or movement he falls asleep.
    // The owner's minutes are for when he is tired; wide awake he stays up longer. The screen is told, so both think the same.
    const minutes = e => { const own = Math.max(1, getScreens().get(e.conn.screen.id)?.settings?.dimMinutes ?? 5), m = character.awakeFor?.(own) ?? own; return Number.isFinite(m) ? Math.min(240, Math.max(1, Math.round(m))) : own; };
    for (const e of free) { const m = minutes(e); if (Math.abs(m - (e.minutes ?? 0)) >= Math.max(1, (e.minutes ?? 0) * 0.15)) { e.minutes = m; try { e.conn.send?.({type: 'lumos', dim_minutes: m}); } catch { /* the connection is gone */ } } }
    const sleeps = e => Math.min(Date.now() - e.shown, character.quiet?.() ?? 0) >= (e.minutes ?? minutes(e)) * 60000;
    const all = [...ALONE, ...bases().filter(m => m.alone.length && free.some(e => canShow(e, m.name)))], name = character.alone(all, {asleep: free.every(sleeps)});
    if (!name) return;
    for (const e of free) {
      if (!ALONE.some(a => a.name === name) && !canShow(e, name)) continue;
      e.shown = Date.now(); // a movement wakes him, also on the screen
      try { if (!(all.find(m => m.name === name)?.aloud && e.session.ring?.(name))) e.conn.send?.({type: 'llm', emotion: name}); ran = {name, at: Date.now()}; } catch { /* the connection is gone */ }
    }
  };

  const getScreens = () => screens || (screens = createScreens({db}));

  // Step 53: words.js is told the names of all in the list and, of those, the
  // ones on the card of an open connection. Runs after every reading, every card
  // report and every end of a connection.
  const applyMoves = () => {
    const all = bases();
    setMoves(all.map(m => m.name), all.filter(m => [...sessions].some(e => !e.closed && canShow(e, m.name))));
  };
  // The movements themselves: the files of all scenes of one count as one.
  function bases() {
    const out = new Map();
    for (const m of lastList) { const name = m.base ?? m.name; if (!out.has(name)) out.set(name, {name, when: m.when, alone: m.alone ?? [], aloud: m.aloud === true, ...(m.waits ? {waits: m.waits} : {}), ...(m.drives ? {drives: m.drives} : {})}); }
    return [...out.values()];
  }

  // Step 53: one reading of the list. When names or hashes differ from the list
  // before, every open connection hears {type: 'lumos', moves: 'changed'}, once
  // per change. An error is ignored.
  const scanMoves = async () => {
    if (scanning) return;
    scanning = true;
    try {
      const list = await moves.list();
      lastList = list;
      const sig = list.map(m => m.name + ':' + m.sha256).join('|');
      if (lastSig !== null && sig !== lastSig) {
        for (const e of [...sessions]) {
          if (e.closed) continue;
          try { e.conn.send?.({type: 'lumos', moves: 'changed'}); } catch { /* the connection is gone */ }
        }
      }
      lastSig = sig;
      applyMoves();
      mend();
    } catch { /* an error of the list is ignored */ }
    finally { scanning = false; }
  };

  // What he had to leave out is put right: loaded next, loaded again or rendered (repairs.js).
  const changed = () => { for (const e of [...sessions]) if (!e.closed) { try { e.conn.send?.({type: 'lumos', moves: 'changed'}); } catch { /* the connection is gone */ } } };
  const mend = () => {
    const cards = [...sessions].filter(e => !e.closed && e.card?.state === 'ok');
    return repairs.tick({known: new Set(lastList.map(m => m.name)), card: cards.length ? new Set(cards.flatMap(e => e.card.moves)) : null}).catch(err => log.error?.('voice: repairs:', err?.message ?? err));
  };

  // Step 53: a card report of a screen, kept only when it makes sense: one of
  // the four states, bytes from 0 on (else 0), names of the file rule. Very many
  // names come in parts: from says where a part begins, more that another follows.
  const parseCard = m => {
    if (!m || typeof m !== 'object' || m.type !== 'lumos') return null;
    const c = m.card;
    if (!c || typeof c !== 'object' || Array.isArray(c)) return null;
    if (c.state !== 'ok' && c.state !== 'none' && c.state !== 'unreadable' && c.state !== 'full') return null;
    const bytes = v => (typeof v === 'number' && Number.isFinite(v) && v >= 0) ? v : 0;
    const mv = (Array.isArray(c.moves) ? c.moves : [])
      .filter(n => typeof n === 'string' && NAME.test(n));
    return {state: c.state, total: bytes(c.total), free: bytes(c.free), moves: mv, from: bytes(c.from), more: c.more === true};
  };

  // Step 17b: the warm client is prepared without waiting; its errors, also of
  // the promise, are ignored.
  const prepareWarm = () => { try { warm?.prepare?.()?.catch?.(() => {}); } catch { /* ignored */ } try { prepareModels(); } catch { /* ignored */ } };
  // How long the last answers took, in milliseconds from the end of listening; only numbers.
  const paces = [];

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

  // His own life belongs to the quick answers too (2026-12-29: asked aloud what he had learned about snow, he said "nothing",
  // although he had read five things about it that day). Without it he still answers.
  const lifeOf = text => { try { return String(ownLife(text) || ''); } catch (err) { log.error?.('voice: his own life:', (err && err.message) || err); return ''; } };
  // What he has told today already, so that he does not tell it again. From midnight on, or the last three hours just after midnight.
  const toldOf = text => {
    try {
      const day = new Date(); day.setHours(0, 0, 0, 0);
      const from = Math.floor(Math.min(day.getTime(), Date.now() - 3 * 3600 * 1000) / 1000);
      return toldNote(db.prepare("SELECT text FROM lumos_notes WHERE updated_at >= ? AND text LIKE 'A quick answer by voice.%' ORDER BY updated_at DESC LIMIT 60").all(from), text, ownerName());
    } catch { return ''; }   // no notes yet
  };
  const context = text => {
    const cut = Date.now() - RECENT_MS;
    return {
      life: lifeOf(text),
      told: toldOf(text),
      owner: ownerName(),
      now: new Date().toLocaleString('en-US', {weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit'}),
      recent: recent.filter(r => r.at > cut).slice(-RECENT_MAX),
    };
  };

  // The answers of step 15. A note remembers the exchange and tells Lumos what was said.
  const answers = createAnswers({
    overheard, // not said to him: he keeps silent and may think about it later
    quick: createQuick({order, turns, context, hike}),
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
    character.heard(text); // looked at for a kind or unkind word, never kept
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
    const entry = {conn, session: null, closed: false, decoder: null, encoder: null, card: null, shown: Date.now()};
    sessions.add(entry);
    sendSettings(conn); // step 18b: once at the beginning of every connection
    tell();
    const held = [];
    let attached = false;
    // Step 53: the card listener is there from the beginning, also before the
    // codec loads; a report that makes sense is kept with the connection.
    conn.on('message', m => {
      if (m?.type === 'lumos' && Array.isArray(m.missed) && repairs.missed(m.missed, lastList.length ? new Set(lastList.map(x => partsOf(x.name).base)) : null)) mend().then(changed);
      const card = parseCard(m);
      if (card) {
        const {from, more, ...part} = card;
        // A part that does not follow the one before is not taken; the next report begins at 0 again.
        if (from === 0) entry.parts = {next: 0, names: []};
        const p = entry.parts;
        if (p && from === p.next) {
          for (const n of part.moves) p.names.push(n);
          p.next += Array.isArray(m.card.moves) ? m.card.moves.length : 0;
          if (!more) { entry.card = {...part, moves: [...new Set(p.names)]}; entry.parts = null; applyMoves(); }
        }
      }
      if (!attached) held.push(['message', m]);
    });
    conn.on('sound', p => { if (!attached) held.push(['sound', p]); });
    conn.on('close', () => {
      entry.closed = true;
      sessions.delete(entry);
      applyMoves(); // step 53: the card of this connection is no longer offered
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
        // A real screen has a small speaker (its number is the one of its network chip); the window on the monitor has the speakers of the PC.
        speak: async x => { if (!speech) throw new Error('no speech service'); const sound = await speech.speak(x); return /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(conn.screen?.deviceId ?? '') ? forSmallSpeaker(sound) : sound; },
        answer: answerFor,
        codec: {
          // A packet that cannot be decoded counts as 960 zeros.
          decode: packet => { try { return decoder.decode(packet); } catch { return new Int16Array(960); } },
          encode: packet => encoder.encode(packet),
        },
        now: () => performance.now(),
        later: (fn, ms) => setTimeout(fn, ms),
        cancel: t => clearTimeout(t),
        onListen: () => { prepareWarm(); try { speech?.wakeUp?.(); } catch { /* ignored */ } }, // step 17b: the quick model is prepared while he listens
        onPause: () => { try { warm?.limits?.(); } catch { /* ignored */ } },
        onPace: p => { paces.push({...p, ...(turns?.steps?.() ?? {})}); while (paces.length > 20) paces.shift(); },
        wake: () => word?.open() ?? null, // step 45: the session uses it in step 46
        wakeOver: () => word?.open({endless: true, least: 0.6}) ?? null, // "Lumos" while he talks himself
        // Step 53: the screen may show the six feelings and a movement that is
        // on the card of this very connection.
        shows: name => MOODS.includes(name) || canShow(entry, name),
        soundOf: name => moves.sound(name),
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
          files: createFiles({dir: path.join(dataDir, 'voice')}), // step 33: the animations and the screen software
          scene: () => scene, moves, urgent: () => repairs.urgent(), broken: () => repairs.broken(),
          dropped: names => { for (const n of names) repairs.loaded(n); setTimeout(changed, 5000).unref?.(); }}); // step 51/53: the same list serves the download and the watching
        await gw.start();
        gateway = gw;
        lastError = null;
        prepareWarm(); // step 17b: start does not wait for the warm client
        // Step 53: the list is read once after the gateway started and then every
        // movesMs; the timer does not hold the process and ends in stop().
        scanMoves();
        movesTimer = setInterval(() => scanMoves(), movesMs);
        movesTimer.unref?.();
        setCharacter(owner => { let more = ''; try { more = latelyOf?.() ?? ''; } catch { /* nothing to tell */ } return character.note(owner) + more; });
        workSince = Math.floor(Date.now() / 1000);
        sky.start?.();
        tell();
        lifeTimer = setInterval(life, lifeMs);
        lifeTimer.unref?.();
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
      for (const fn of endings) { try { fn(); } catch { /* the voice ends all the same */ } }
      for (const e of [...sessions]) { try { e.session?.stop(); } catch { /* the session is gone */ } }
      sessions.clear();
      if (movesTimer) { clearInterval(movesTimer); movesTimer = null; } // step 53
      if (lifeTimer) { clearInterval(lifeTimer); lifeTimer = null; setCharacter(null); sky.stop?.(); }
      lastList = []; // step 53: the next start reads the list anew
      lastSig = null;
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
        sky: scene, // the scene on the screens, null without a place
        mood: character.word(), // how he feels right now, one word
        wordCheck: word ? word.ready?.() === true : false, // step 45
        paces: paces.slice(-10),
        repairs: repairs.list(20),
        // Step 53: all names of the list, and the card of every open connection
        // that reported one (moves there is the number of names).
        moves: lastList.map(m => m.name),
        cards: [...sessions].filter(e => !e.closed && e.card).map(e => ({
          id: e.conn.screen?.id, state: e.card.state, total: e.card.total,
          free: e.card.free, moves: new Set(e.card.moves.map(n => partsOf(n).base)).size,
          files: e.card.moves.length,
        })),
      };
    },
    // For tests: the first screen that rests says this aloud (session.js, say). False: no screen, or he is busy.
    say(sentences) { for (const e of sessions) if (!e.closed && e.session?.say?.(sentences)) return true; return false; },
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
    // His own movements for runtime/lumos-self: which there are, and one of them now, when a screen is there and nobody speaks with him. One with a loud sound only by day.
    can: () => bases().filter(m => m.when && !m.name.startsWith('idle')).map(({name, when}) => ({name, when})),
    show(name) {
      const h = new Date().getHours() + new Date().getMinutes() / 60, m = bases().find(x => x.name === name); if (!m || h < 8 || h >= 22.5 || (m.aloud && h >= 21)) return false; // at night his screen stays quiet
      let seen = false; for (const e of sessions) { if (e.closed || e.session?.state() !== 'idle' || !canShow(e, name)) continue; e.shown = Date.now(); try { if (!(m.aloud && e.session.ring?.(name))) e.conn.send?.({type: 'llm', emotion: name}); ran = {name, at: Date.now()}; seen = true; } catch { /* the connection is gone */ } } return seen;
    },
    // How he waits right now (null: no screen, or somebody speaks with him), and how many ways he has for how he feels.
    waiting: () => ({now: [...sessions].some(e => !e.closed && e.session?.state() === 'idle') ? waitsNow : null, ways: character.ways?.(ways()).length ?? 1}),
    // What a screen shows right now, so that he can watch himself (runtime/lumos-self/eyes.js): {name, ran}, or null without a screen or while somebody speaks with him.
    showing: () => { const on = [...sessions].filter(e => !e.closed && e.session?.state() === 'idle'); return on.length ? {name: ran && Date.now() - ran.at < 8000 ? ran.name : on.every(e => Math.min(Date.now() - (e.shown ?? 0), character.quiet?.() ?? 0) >= (e.minutes ?? 5) * 60000) ? 'asleep' : waitsNow, ran} : null; },
    feel: {blocked: by => character.blocked?.(by), moved: by => character.moved?.(by), learned: by => character.learned?.(by)},
    lately(fn) { latelyOf = fn; }, // what he did by himself besides his movements, for a conversation
    onStop(fn) { endings.push(fn); }, // what has to end together with the voice
    // His inner state for runtime/lumos-self: what drives him, what he did by himself and why, how long nobody has spoken with him.
    life: () => ({level: character.drives?.() ?? {}, acts: character.acts?.() ?? [], quiet: [...sessions].some(e => !e.closed && e.session && e.session.state() !== 'idle') ? 0 : character.quiet?.() ?? 0, sky: scene, feels: character.word()}),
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
