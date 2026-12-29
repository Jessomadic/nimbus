// Lumos's own life: diary, wishes and honest thinking (runtime/lumos-self).
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createSelfStore, alike} from '../runtime/lumos-self/store.js';
import {createReflection, sift, wrong} from '../runtime/lumos-self/reflect.js';

const DAY = 24 * 3600e3, make = () => { let t = Date.UTC(2026, 11, 29, 20); const db = new DatabaseSync(':memory:'), store = createSelfStore({db, now: () => t}); return {db, store, go: ms => { t += ms; }, now: () => t}; };
const FACTS = [{when: '9:12 AM', text: 'You played with your ball three times because you were bored.', key: 'act:1'}, {when: '11:20 AM', text: 'It began to snow outside.', key: 'sky:2'}, {when: '2:05 PM', text: 'Jesse talked with you about a camera for the desk.', key: 'talk:3'}, {when: '4 PM', text: 'You could not see the snow yourself, you only know it from the weather report.', key: 'blocked:4'}];
const E = (text, based_on, feeling = 'calm') => ({text, feeling, based_on}), W = (title, why, based_on, change = 'new', id) => ({title, why, based_on, change, ...(id ? {id} : {})});

test('only what is based on something that happened may stay', () => {
  const w = (text, on = [1]) => wrong({text, on, facts: FACTS});
  assert.equal(w('I was bored and played with my ball three times.'), null); assert.equal(w('It snowed at 11:20 and I could not see it.', [2, 4]), null);
  for (const [text, on, why] of [['I like the snow a lot today.', [], /nothing it is based on/], ['I like the snow a lot today.', [9], /does not exist/], ['I played with my ball 7 times.', [1], /number 7/], ['Sarah told me about the snow.', [2], /Sarah/], ['I went outside and felt the snow.', [2], /can not have done/], ['I ate a cookie while it snowed.', [2], /can not have done/], ['The hum of the machines sang to me.', [1], /empty phrase/], ['short', [1], /empty/], ['x'.repeat(500), [1], /too long/]]) assert.match(w(text, on) ?? 'accepted', why, text);
  assert.equal(w('Jesse talked with me about a camera.', [3]), null); assert.equal(w('Today I thought about my camera talk with Jesse.', [3]), null, 'a word at the beginning is no name'); assert.match(w('It was quiet. Emma came by and we played with the ball.'), /Emma/); assert.equal(w('Playing with my ball three times was enough. Nobody was here.'), null);
});
test('counts in words are numbers, and what he knows from his own diary is not invented', () => {
  const f = [{text: 'You did "hello" 4 times by yourself.'}], w = (text, known = '') => wrong({text, on: [1], facts: f, known}); assert.equal(w('Four hellos with nobody answering is just me talking.'), null); assert.match(w('I said hello seven times today.'), /count 7/); assert.match(w('Three visitors came by today.'), /count 3/); assert.match(w('It reminds me of Bird Island far away.'), /Bird/); assert.equal(w('It reminds me of the bird house. Bird is just a word to me.', 'the bird house of Jesse'), null);
});
test('a wish needs a true reason, and money or permissions are nothing he takes himself', () => {
  const s = sift({entries: [], wishes: [W('See the snow with my own eye', 'It snowed and I could only read about it.', [2, 4]), W('Buy a camera', 'Jesse talked about a camera.', [3]), W('Learn to juggle', 'Because.', [])]}, FACTS);
  assert.deepEqual(s.wishes.map(w => w.title), ['See the snow with my own eye']); assert.equal(s.dropped.length, 2); assert.ok(s.dropped.some(d => /propose/.test(d.why))); assert.match(sift({wishes: [W('Fly away', 'I was bored and want it so much.', [1], 'stronger', 77)]}, FACTS).dropped[0].why, /no such wish/);
  assert.equal(sift({wishes: [W('Finish one small thing', 'I was bored and want to finish something.', [1], 'stronger')]}, FACTS, {wishes: [{id: 5, title: 'Finish one small thing all the way', why: 'x'}]}).wishes[0].id, 5, 'the title is enough');
  for (const bad of [null, {}, {entries: 'x', wishes: 5}, {entries: [null, 7], wishes: [null]}]) assert.ok(sift(bad, FACTS).entries.length === 0);
});
test('he thinks, the program throws out the invented, a friend asks, he decides; everything keeps its reason', async () => {
  const {store} = make(), asked = [], told = [];
  const answers = [{entries: [E('I played with my ball three times, and then I had enough of it.', [1]), E('Emma visited me and we went for a walk.', [2])], wishes: [W('See the snow with my own eye', 'It snowed and I could only read about it.', [2, 4])]},
    {entries: [E('It snowed and I could not see it. That annoyed me more than being bored.', [2, 4], 'annoyed')], wishes: [W('See the snow with my own eye', 'I only know the snow from a report, and that is not enough for me.', [2, 4])]}];
  const reflect = createReflection({store, think: async m => { asked.push(m); return 'Here it is: ' + JSON.stringify(answers[asked.length - 1]); }, guide: async m => { told.push(m[0].content); return '{"questions":["What bothers you more: the boredom or not seeing?"],"thin":[],"good":["the snow"]}'; }});
  const r = await reflect({facts: FACTS, reason: 'alone for long', feels: 'a little annoyed'}); assert.equal(r.state, 'done');
  assert.match(asked[1].at(-1).content, /What bothers you more/); assert.match(asked[1].at(-1).content, /Emma visited me.*not/s); assert.doesNotMatch(told[0], /Emma|walk/, 'the friend only sees what is true'); assert.doesNotMatch(told[0], /camera/, 'and only what he builds on');
  const d = store.diary(); assert.equal(d.length, 1); assert.deepEqual(d[0].evidence, ['sky:2', 'blocked:4']); assert.equal(d[0].feeling, 'annoyed');
  const [w] = store.wishes(); assert.equal(w.title, 'See the snow with my own eye'); assert.deepEqual(w.evidence, ['sky:2', 'blocked:4']); const s = store.sessions()[0]; assert.equal(s.state, 'done'); assert.equal(s.dropped.length, 1); assert.equal(s.guide.questions.length, 1);
});
test('without a friend he decides alone; with nothing new he does not think; nothing true means nothing written', async () => {
  const {store} = make(); let n = 0; const one = {entries: [E('I played with my ball three times today.', [1])], wishes: []}, think = async () => { n++; return JSON.stringify(one); };
  assert.equal((await createReflection({store, think})({facts: [], reason: 'x'})).state, 'nothing'); assert.equal(n, 0); assert.equal((await createReflection({store, think})({facts: FACTS, reason: 'x'})).entries.length, 1); assert.equal(n, 1, 'nothing to correct: once is enough');
  assert.equal((await createReflection({store, think, guide: async () => { throw new Error('limit reached'); }})({facts: FACTS, reason: 'x'})).guide, null);
  const lies = await createReflection({store, think: async () => JSON.stringify({entries: [E('I met Bob at the lake and swam.', [1])], wishes: []})})({facts: FACTS, reason: 'x'}); assert.equal(lies.entries.length, 0); assert.equal(lies.dropped.length, 2); assert.equal(store.diary().length, 2);
});
test('the owner comes first: he stops at once and nothing half is kept; a broken answer is noted', async () => {
  const {store} = make(), stop = new AbortController(), r = await createReflection({store, think: async () => { stop.abort(new Error('the owner speaks')); return JSON.stringify({entries: [E('I played with my ball three times today.', [1])], wishes: []}); }})({facts: FACTS, reason: 'x', signal: stop.signal});
  assert.equal(r.state, 'interrupted'); assert.equal(store.diary().length, 0); assert.equal(store.sessions()[0].state, 'interrupted'); assert.equal(store.lastThought(), 0);
  await assert.rejects(createReflection({store, think: async () => 'no idea'})({facts: FACTS, reason: 'x'}), /can be read/); assert.equal(store.sessions().filter(s => s.state === 'failed').length, 1);
});
test('wishes live: the same one again makes it stronger, forgotten ones fade, what is over stays over', () => {
  const {store, go} = make(), id = store.wishFor({title: 'See the snow with my own eye', why: 'a', evidence: ['x']}); assert.equal(store.wishFor({title: 'I want to see snow with my eye', why: 'again', evidence: ['y']}), id); let [w] = store.wishes(); assert.ok(w.strength > 0.5); assert.deepEqual(w.evidence, ['x', 'y']); assert.equal(w.history.length, 1);
  go(10 * DAY); assert.ok(Math.abs(store.wishes()[0].strength - w.strength / 2) < 0.01); store.change(id, {state: 'let_go', note: 'I do not need it any more'}); assert.equal(store.wishes().length, 0); assert.equal(store.wishes({over: true}).length, 1); assert.throws(() => store.change(id, {by: 1}), /over/); assert.throws(() => store.change(99), /no such/);
  assert.notEqual(store.wishFor({title: 'See the snow with my own eye', why: 'new', evidence: ['z']}), id, 'later he may want it anew'); assert.throws(() => store.wishFor({title: 'something', why: 'x', evidence: []}), /reason/); assert.throws(() => store.addEntry({text: 'x', evidence: []}), /based on/); assert.ok(alike('see the snow', 'fly to the moon') < 0.6);
});
test('what he overheard never mixes with his own life', async () => {
  const {store} = make(); store.addEntry({text: 'a secret talk', evidence: ['h'], source: 'heard'}); store.wishFor({title: 'something from a talk', why: 'heard', evidence: ['h'], source: 'heard'}); let seen = '';
  await createReflection({store, think: async m => { seen += JSON.stringify(m); return '{"entries":[],"wishes":[]}'; }})({facts: FACTS, reason: 'x'}); assert.doesNotMatch(seen, /secret talk|something from a talk/); assert.equal(store.diary().length, 0); assert.equal(store.diary({source: 'heard'}).length, 1);
});
test('when he looks inward: alone for a while, something to think about, a drive that pushes; never while somebody needs him', async () => {
  const {gather, moved, createInner, skyWords, PRIVATE} = await import('../runtime/lumos-self/inner.js'), level = {play: .2, curiosity: .6, company: .5, rest: .2, pride: .3, frustration: 0}, facts = [{weight: 1}, {weight: 1.2}, {weight: .4}], H = 3600e3;
  assert.equal(moved({facts, level, quiet: 3 * H, hour: 15}), 'something makes me curious'); assert.match(moved({facts, level, quiet: 3 * H, hour: 22}), /day is ending/); for (const no of [{quiet: 20 * 60e3}, {busy: true}, {facts: []}, {facts: [{weight: .3}]}, {level: {play: 1, curiosity: 0, company: 0, pride: 0, frustration: 0, rest: 1}, facts: [{weight: 1}]}]) assert.equal(moved({facts, level, quiet: 3 * H, hour: 15, ...no}), null, JSON.stringify(no));
  const {db, store, now, go} = make(); db.exec('CREATE TABLE lumos_inbox(payload TEXT, received_at INTEGER); CREATE TABLE runs(id INTEGER, bot_id INTEGER, source TEXT, status TEXT, ended_at INTEGER)'); const s = Math.floor(now() / 1000), say = (text, me = false, at = s - 3000) => db.prepare('INSERT INTO lumos_inbox VALUES(?,?)').run(JSON.stringify({data: {text, isFromMe: me}}), at);
  say('I saw a fox in the garden this morning'); say('Pay the Affirm loan with my card please'); say('my own answer from the phone', true); say('ok thx'); say('something old that I said long ago', false, s - 9e5); db.prepare('INSERT INTO runs VALUES(1,45,?,?,?)').run('lumos', 'done', s - 100);
  const f = gather({db, since: now() - 5 * H, now: now(), acts: [{name: 'see_snow', at: now() - H, times: 2, why: 'you were curious'}, {name: 'old', at: now() - 90 * H, why: 'x'}], sky: 'wn', moves: [{name: 'alarm_clock', at: now() - H}]}), text = f.map(x => x.text).join('\n');
  assert.match(text, /fox in the garden/); assert.match(text, /"see snow" 2 times/); assert.match(text, /finished 1 task for/); assert.match(text, /new movement/); assert.match(text, /snowing at night.*can not see it/); assert.doesNotMatch(text, /Affirm|loan|my own answer|thx|long ago|"old"/); assert.equal(skyWords('n4'), 'a clear night with a full moon'); assert.equal(skyWords('zz'), null); for (const p of ['my migraine is back', 'the password is x', 'it costs $ 40', 'call 5555551234']) assert.match(p, PRIVATE);
  // The owner comes: he stops at once. A failure: an hour of rest. Switched off: nothing.
  let quiet = 5 * H, busy = false, seen = null, on = true, calls = 0; const inner = createInner({store, now, enabled: () => on, log: {}, every: () => ({db, acts: [], sky: 'da', moves: [{name: 'alarm_clock', at: now() - H}], level, quiet, busy}), reflect: async ({signal, reason}) => { calls++; seen = reason; await new Promise((r, no) => { signal.addEventListener('abort', () => r()); if (reason === 'x') no(); }); return {state: signal.reason.message}; }});
  const p = inner.look(); await new Promise(r => setTimeout(r, 5)); assert.ok(inner.thinking()); quiet = 1000; await inner.look(); assert.deepEqual(await p, {state: 'the owner comes first'}); assert.ok(seen); assert.equal(inner.thinking(), false); quiet = 5 * H; on = false; assert.equal(await inner.look(), null); on = true; busy = true; assert.equal(await inner.look(), null); assert.equal(calls, 1);
  busy = false; let tries = 0; const bad = createInner({store, now, log: {}, every: () => ({db, acts: [], sky: 'da', moves: [{name: 'alarm_clock', at: now() - H}], level, quiet: 5 * H}), reflect: async () => { tries++; throw new Error('no'); }}); await bad.look(); await bad.look(); assert.equal(tries, 1); go(61 * 60e3); await bad.look(); assert.equal(tries, 2); inner.stop(); bad.stop();
});
test('put together: thinks locally, asks his friend only while the owner has enough left, and can take a break', async () => {
  const {createLife} = await import('../runtime/lumos-self/index.js'), {default: fs} = await import('node:fs'), {default: os} = await import('node:os'), {default: path} = await import('node:path'); const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'life-')); fs.mkdirSync(path.join(dir, 'voice', 'moves'), {recursive: true}); const put = o => fs.writeFileSync(path.join(dir, 'voice', 'moves', 'moves.json'), JSON.stringify(o)); put({ball: 'x'});
  try {
    const {db, now, go} = make(); db.exec("CREATE TABLE lumos_inbox(payload TEXT, received_at INTEGER); CREATE TABLE runs(id INTEGER, bot_id INTEGER, source TEXT, status TEXT, ended_at INTEGER)"); let used = 20, friends = 0, calls = [], quiet = 5 * 3600e3, local = true;
    const life = createLife({db, now, dataDir: dir, log: {}, getConfig: () => ({local: {enabled: local}}), usage: async () => ({ok: true, windows: [{label: '5-hour limit', used}]}), life: () => ({level: {play: .5, curiosity: .8, company: .7, rest: 0, pride: .3, frustration: 0}, acts: [{name: 'ball', at: now() - 3600e3, times: 3, drive: 'play', why: 'you were bored'}], quiet, sky: 'wn', feels: 'a little bored'}),
      chat: async (m, o) => { calls.push(o); return {message: {content: JSON.stringify({entries: [E('I got a new movement and I like it.', [2])], wishes: []})}}; }, friend: async (m, s, tools) => { friends++; assert.equal(tools.length, 1); return '{"questions":["What do you like about it?"],"thin":[],"good":[]}'; }});
    assert.equal(await life.look(), null, 'the first look only learns what is there: nothing new yet'); go(60e3); put({ball: 'x', alarm_clock: 'y'}); const r = await life.look(); assert.equal(r.state, 'done'); assert.equal(friends, 1); assert.ok(calls.every(c => c.session === 'lumos-self' && !c.priority));
    const s = life.status(); assert.equal(s.diary.length, 1); assert.deepEqual(s.diary[0].evidence, ['new:alarm_clock']); assert.equal(s.sessions[0].guide.questions.length, 1); assert.equal(await life.look(), null, 'nothing new: he does not think about the same again');
    used = 91; go(6 * 3600e3); put({ball: 'x', alarm_clock: 'y', kite: 'z'}); await life.look(); assert.equal(friends, 1, 'the last ten percent are for the owner'); go(6 * 3600e3); put({ball: 'x', alarm_clock: 'y', kite: 'z', hat: 'h'}); assert.equal(life.set(false), false); assert.equal(await life.look(), null); life.set(true); db.prepare("INSERT INTO runs VALUES(9,3,'api','running',null)").run(); assert.equal(await life.look(), null, 'work comes first'); db.exec('DELETE FROM runs'); quiet = 60e3; assert.equal(await life.look(), null, 'somebody was just here');
    quiet = 9e6; local = false; assert.equal((await life.look()).state, 'failed'); assert.equal(friends, 1, 'never the cloud instead'); life.stop();
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});
test('his own thoughts are no news: he thinks once about what happened, not in a circle', async () => {
  const {createInner} = await import('../runtime/lumos-self/inner.js'), {db, store, now, go} = make(), H = 3600e3, level = {play: .5, curiosity: 1, company: 1, rest: 0, pride: .5, frustration: 0};
  for (const title of ['Watch the falling dots in the air', 'Learn what the hiccup does', 'Tell apart knowing and adding']) store.wishFor({title, why: 'I want to know it.', evidence: ['x']});
  let rounds = 0; const reflect = createReflection({store, now, id: () => 's' + ++rounds, think: async m => { go(70e3); const n = m[1].content.match(/^\[?(\d+)/m)?.[1] ?? 1; return JSON.stringify({entries: [], wishes: store.wishes().slice(0, 3).map(w => W(w.title, 'I still want to know it.', [Number(n)], 'stronger', w.id))}); }});
  const born = now(), inner = createInner({store, reflect, now, log: {error: (...a) => { throw new Error(a.join(' ')); }}, every: () => ({db, acts: [], sky: 'da', moves: [{name: 'dots', at: born + 1000}, {name: 'kite', at: born + 1000}], level, quiet: 5 * H, feels: ''})}); go(60e3);
  assert.equal((await inner.look()).state, 'done'); assert.ok(store.wishes()[0].history.at(-1).thought, 'he did think about his wishes');
  for (let i = 0; i < 30; i++) { go(60e3); assert.equal(await inner.look(), null, 'nothing has happened since'); } assert.equal(rounds, 1);
  store.change(store.wishes()[0].id, {state: 'fulfilled', note: 'You made it yourself.'}); store.change(store.wishes()[0].id, {state: 'doing', note: 'You began.'}); go(60e3); assert.equal((await inner.look()).state, 'done', 'what really happened to a wish is news'); assert.equal(rounds, 2); inner.stop();
});
test('a wish that is being made right now is not given up in the middle; he knows that it is being made', async () => {
  const {store} = make(), id = store.wishFor({title: 'Watch the falling dots in the air', why: 'I never saw them.', evidence: ['x']}); store.change(id, {state: 'doing', note: 'You began.'}); let seen = [], n = 0;
  const go = change => createReflection({store, id: () => 'r' + n++, think: async m => { seen.push(m); return JSON.stringify({entries: [], wishes: [W('Watch the falling dots in the air', 'I do not know whether it gives me anything.', [1], change, id)]}); }})({facts: FACTS, reason: 'x'});
  for (const change of ['let_go', 'weaker']) { const r = await go(change), w = store.wishes()[0]; assert.equal(w.state, 'doing'); assert.equal(w.strength, 0.4); assert.match(r.dropped[0].why, /being made right now/); }
  assert.match(seen[0][1].content, /BEING MADE RIGHT NOW/); assert.match(seen[1].at(-1).content, /decide about it when it is finished/, 'he is told why'); await go('stronger'); assert.ok(store.wishes()[0].strength > 0.5, 'he may think about it');
  store.change(id, {state: 'alive'}); await go('let_go'); assert.equal(store.wishes().length, 0, 'the decision stays his');
});
