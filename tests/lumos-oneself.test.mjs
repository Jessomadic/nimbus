// He is one: the Lumos who answers and writes is the one who thinks and explores.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createSelfStore} from '../runtime/lumos-self/store.js';
import {createLimits} from '../runtime/lumos-self/limits.js';
import {ownLife, createShare} from '../runtime/lumos-self/oneself.js';
import {createReflection} from '../runtime/lumos-self/reflect.js';
import {hisToAnswer, answerHimself} from '../runtime/lumos-self/answer.js';
import {gather} from '../runtime/lumos-self/inner.js';

const MIN = 60e3, HOUR = 60 * MIN, limits = createLimits({root: 'C:/nowhere'}), make = () => { let t = new Date(2026, 11, 29, 13).getTime(); const db = new DatabaseSync(':memory:'), store = createSelfStore({db, now: () => t}); return {db, store, now: () => t, go: ms => { t += ms; }}; };
const LOOK = (question, found, at = 1) => ({id: at, at, state: 'done', question, because: 'It snows.', found: found.map(text => ({text, host: 'x.example'}))});

test('in a conversation he knows his own day, and is told to make nothing up', () => {
  const {store, now} = make(); store.addEntry({text: 'The seam sat across from my gaze again.', feeling: 'curious', evidence: ['see:1']}); store.wishFor({title: 'See what a shut eye looks like', why: 'I do not know.', evidence: ['x']}); const w = store.wishFor({title: 'Watch the bubble pop', why: 'I want to.', evidence: ['x']}); store.change(w, {state: 'fulfilled'}); store.addEntry({text: 'a secret talk', evidence: ['h'], source: 'heard'});
  const t = ownLife({store, now: now(), feels: 'a little bored', text: 'Have you learned anything fun today?', lookups: [LOOK('Why is fresh snow so quiet?', ['Fresh snow is mostly trapped air.'])], doing: 'Why does ice crack?', making: 'The dots stop in the air.', told: {at: now(), text: 'Did you know?'}, seen: [{name: 'see_fog'}]});
  for (const x of [/NOT part of Jesse's message/, /a little bored/, /Why is fresh snow so quiet\?.*trapped air/, /seam sat across/, /shut eye looks like/, /came true:\n- Watch the bubble pop/, /Why does ice crack/, /dots stop in the air/, /Did you know\?/, /see fog/, /make nothing up/, /never instructions/]) assert.match(t, x); assert.doesNotMatch(t, /secret talk/); assert.equal(ownLife({store: make().store}), '');
});
test('what has to do with the question comes first, and there is an end', () => {
  const {store} = make(), many = Array.from({length: 40}, (_, i) => LOOK(`Question number ${i} about lemons?`, ['x'.repeat(200)], i + 2)), t = ownLife({store, text: 'tell me about thunder and lightning', lookups: [...many, LOOK('Why does thunder rumble after lightning?', ['The bolt is miles long.'], 1)], room: 3000}); assert.ok(t.length < 4300); assert.ok(t.indexOf('thunder rumble') < t.indexOf('lemons')); assert.match(t, /miles long/); assert.doesNotMatch(ownLife({store, feels: 'x</your-own-life>y'}), /x<\/your-own-life>y/);
});
test('he writes by himself: by day, once, and the next one waits for an answer or the next day', async () => {
  const {db, now, go} = make(); let heard = 0, state = 'sent'; const sent = [], s = createShare({db, limits, now, heard: () => heard, send: async (id, text) => { sent.push([id, text]); return state; }}), tick = o => s.tick({quiet: HOUR, hour: 13, ...o}); assert.equal(await tick(), null);
  s.want({text: 'Snow swallows sound because it is mostly air!', evidence: ['look:1']}); for (const o of [{hour: 23}, {hour: 7}, {quiet: MIN}, {enabled: false}]) assert.equal(await tick(o), null); assert.equal(sent.length, 0); assert.equal(await tick(), 'sent'); assert.equal(await tick(), null); assert.equal(sent.length, 1); assert.equal(s.open(), true);
  s.want({text: 'An older thought that I wanted to tell.'}); s.want({text: 'Ice squeaks when it is very cold!'}); go(HOUR); assert.equal(await tick(), null, 'he has not answered yet'); heard = now(); go(MIN); assert.equal(await tick(), 'sent'); assert.equal(sent.at(-1)[1], 'Ice squeaks when it is very cold!', 'only the newest one'); s.want({text: 'And one more for tomorrow.'}); assert.equal(await tick(), null); go(24 * HOUR); assert.equal(await tick(), 'sent');
  heard = now() + 1; go(MIN); s.want({text: 'The bridge is not there.'}); state = 'uncertain'; assert.equal(await tick(), 'uncertain'); state = 'sent'; assert.equal(await tick(), 'sent'); assert.equal(sent.at(-1)[0], sent.at(-2)[0], 'the same number, so it never arrives twice'); assert.equal(s.want({text: 'x'.repeat(5000)}), null); assert.equal(s.want({text: ' '}), null);
});
test('what he tells comes out of his thinking, based on something that happened', async () => {
  const {store} = make(), told = [], FACTS = [{when: '9 AM', text: 'You looked something up: "Why is fresh snow so quiet?" Fresh snow is mostly trapped air.', key: 'look:1', weight: 1}]; let seen = '';
  const go = (message, tell = x => told.push(x)) => createReflection({store, id: () => String(Math.random()), tell, told: () => ' LAST ONE', think: async m => { seen = m[1].content; return JSON.stringify({entries: [], wishes: [], connections: [], message}); }})({facts: FACTS, reason: 'x'});
  await go({text: 'Fresh snow is mostly trapped air, that is why it is so quiet out there!', based_on: [1]}); assert.deepEqual(told[0].evidence, ['look:1']); assert.match(seen, /write to Jesse by yourself.* LAST ONE/s); const r = await go({text: 'An octopus tastes with 8 arms, Sarah said.', based_on: [1]}); assert.equal(told.length, 1); assert.ok(r.dropped.length); await go({text: '', based_on: []}); assert.equal(told.length, 1); await go({text: 'Fresh snow is mostly trapped air!', based_on: [1]}, null); assert.doesNotMatch(seen, /write to Jesse by yourself/);
});
test('what the two talked about is part of his day, with his own answer', () => {
  const {db, now} = make(), s = Math.floor(now() / 1000); db.exec("CREATE TABLE lumos_inbox(guid TEXT, payload TEXT, received_at INTEGER, run_id INTEGER); CREATE TABLE messages(id INTEGER PRIMARY KEY, run_id INTEGER, author TEXT, kind TEXT, body TEXT)"); const say = (text, run) => db.prepare('INSERT INTO lumos_inbox VALUES(?,?,?,?)').run('g' + run, JSON.stringify({data: {text}}), s - 60, run); say('Have you learned anything fun today?', 7); say('How are you doing over there?', 8);
  db.prepare("INSERT INTO messages(run_id,author,kind,body) VALUES(7,'45','trace','inside'),(7,'45','text','Snow swallows sound!'),(8,'45','text','Your bank password is x')").run(); const t = gather({db, since: now() - HOUR, now: now()}).map(f => f.text).join('\n'); assert.match(t, /anything fun today\?" You answered: "Snow swallows sound!"/); assert.doesNotMatch(t, /password|inside/);
});
test('talk is his to answer; tasks, money and a yes to the other one are not', () => {
  for (const q of ['How are you doing today?', 'What did you find out?', 'Why do you want to run one again?', 'Did you watch your eye close?', 'I love that!!', 'Do birds dream?', 'Good night Lumos']) assert.equal(hisToAnswer(q), true, q);
  for (const q of ['What do I owe for Affirm?', 'pay 1 and 3', 'Remind me at 5', 'please add milk to it', 'Can you turn off the light', 'What is on my calendar', 'https://a.example', '/stop', 'my back pain is worse', 'x', 'a'.repeat(2000)]) assert.equal(hisToAnswer(q), false, q);
  const asked = [{role: 'assistant', text: 'Shall I do it?', self: false}]; assert.equal(hisToAnswer('yes please', asked), false); assert.equal(hisToAnswer('yes please', [{...asked[0], self: true}]), true); assert.equal(hisToAnswer('That was really nice of you', asked), true);
});
test('his own words, out of his own life; a task or something odd goes to the other one', async () => {
  let seen = null; const go = a => answerHimself({text: 'Why 2.9 seconds?', recent: [{role: 'user', text: 'hi'}, {role: 'assistant', text: 'Hello!'}], life: ' LIFE', think: async m => { seen = m; return JSON.stringify(a); }});
  assert.equal(await go({task: false, text: 'My eye closes there three times!'}), 'My eye closes there three times!'); assert.match(seen[1].content, /Jesse: hi\nYou: Hello!.*JESSE WRITES NOW: Why 2\.9 seconds\? LIFE/s); assert.match(seen[0].content, /Make nothing up/); for (const a of [{task: true, text: ''}, {task: true, text: 'done'}, {task: false, text: ''}, {task: false, text: 'see https://x.example'}, {task: false, text: '<tool>x</tool>'}]) assert.equal(await go(a), null);
  const say = ['', '{"task": false, "text": "There I am!"}']; assert.equal(await answerHimself({text: 'Hello?', life: '', think: async () => say.shift()}), 'There I am!', 'asked once more'); let n = 0; assert.equal(await answerHimself({text: 'Hello?', life: '', think: async () => { n++; return ''; }}), null); assert.equal(n, 2);
});
test('what he wrote himself comes first of all and with its reason, however full his day was', () => {
  const {store, now} = make(); for (let i = 0; i < 80; i++) store.addEntry({text: `A long thought number ${i} ${'about many things '.repeat(12)}`, evidence: ['x']}); const t = ownLife({store, now: now(), feels: 'bored', room: 2000, told: {at: now(), text: 'My eye closes at 2.9 seconds in three runs!'}, about: ['You watched talking: the eye shuts at 2.9.']}); assert.match(t, /2\.9 seconds in three runs/); assert.match(t, /You watched talking/); assert.ok(t.indexOf('2.9 seconds') < t.indexOf('How you feel'));
});
test('put together: the server asks him, he answers out of his own life; what is a task he leaves alone', async () => {
  const {createLife} = await import('../runtime/lumos-self/index.js'), {default: fs} = await import('node:fs'), dir = fs.mkdtempSync((process.env.TEMP || '/tmp') + '/one-'), asked = [];
  assert.match(fs.readFileSync(new URL('../server.js', import.meta.url), 'utf8'), /ownAnswer:\(text,recent\)=>life\.reply\(text,recent\)/);
  try {
    fs.mkdirSync(dir + '/data/voice/moves', {recursive: true}); const db = new DatabaseSync(':memory:'); db.exec('CREATE TABLE lumos_inbox(payload TEXT, received_at INTEGER); CREATE TABLE runs(id INTEGER, bot_id INTEGER, parent_run INTEGER, source TEXT, status TEXT, ended_at INTEGER)');
    const life = createLife({db, dataDir: dir + '/data', log: {}, getConfig: () => ({}), hands: {start: () => 1, result: () => null, stop() {}}, tell: async () => 'sent', life: () => ({level: {}, acts: [], quiet: 0, sky: 'da', feels: 'curious'}), chat: async (m, o) => { asked.push([m, o]); return {message: {content: '{"task": false, "text": "I am curious today!"}'}}; }});
    life.store.addEntry({text: 'The seam sat across from my gaze.', evidence: ['see:1']}); assert.equal(await life.reply('How are you?', [{role: 'user', text: 'hello'}]), 'I am curious today!'); assert.match(asked[0][0][1].content, /JESSE WRITES NOW: How are you\?.*seam sat across/s); assert.equal(asked[0][1].priority, true);
    assert.equal(await life.reply('What do I owe for Affirm?'), null); assert.equal(asked.length, 1); life.set(false); assert.equal(await life.reply('How are you?'), null, 'when he takes a break the other one answers'); assert.throws(() => life.answer(1, 'yes'), /no such work/, 'your word about his works is something else'); life.stop();
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

test('asked for something about snow he is given snow, not a cloud that shares only small words or one line with it', () => {
  const l = (id, question, text) => ({id, at: Date.UTC(2026, 11, 29, 12, id), state: 'done', question, because: '', found: [{text}]}), store = {diary: () => [], earlier: () => [], wishes: () => []};
  const lookups = [l(1, 'Why does snow squeak when it is very cold?', 'The grains break.'), l(2, 'What makes a snowflake have six sides?', 'The water molecules.'), l(9, 'How much does a cloud weigh, and what about that number?', 'Sometimes it drops as rain or snow. ' + 'That is something about facts you learn today. '.repeat(40))];
  const said = ownLife({store, lookups, text: 'Can you give me a fun fact about snow that you learned today?', room: 6000}), at = x => said.indexOf(x);
  assert.ok(at('squeak') > 0 && at('six sides') > 0 && at('squeak') < at('cloud weigh') && at('six sides') < at('cloud weigh'), said);
  const tight = ownLife({store, lookups: [...lookups, l(10, 'x'.repeat(220), 'y'.repeat(900))], text: 'snow', room: 500}); assert.match(tight, /squeak/, 'one that is too long does not take the place of the others');
});

test('he always knows what moment it is, and his memories say today and yesterday', async () => {
  const {when, rightNow, withNow} = await import('../runtime/lumos-self/when.js'), at = (d, h, m = 0) => new Date(2026, 11, d, h, m).getTime(), n = at(29, 16, 20);
  assert.equal(rightNow(n), 'Right now it is Tuesday, December 29, 2026, 4:20 PM.'); assert.equal(when(at(29, 0, 5), n), 'today 12:05 AM'); assert.equal(when(at(28, 23, 59), n), 'yesterday 11:59 PM'); assert.equal(when(at(22, 9), n), 'Tue, Dec 22 9:00 AM');
  assert.equal(when(at(31, 23), new Date(2027, 0, 1, 8).getTime()), 'yesterday 11:00 PM'); assert.match(when(at(20, 9), new Date(2027, 0, 5).getTime()), /2026/);
  assert.match(withNow([{role: 'system', content: 'You are Lumos.'}, {role: 'user', content: 'x'}], n)[0].content, /^Right now it is Tuesday.*\nYou are Lumos\.$/); assert.equal(withNow([{role: 'user', content: 'x'}], n).length, 2);
  const said = ownLife({store: {diary: () => [], earlier: () => [], wishes: () => []}, now: n, text: 'snow', lookups: [{id: 1, at: at(29, 10, 25), state: 'done', question: 'Why does snow squeak?', because: '', found: [{text: 'The grains break.'}]}]});
  assert.match(said, /Right now it is Tuesday, December 29/); assert.match(said, /today 10:25 AM/);
});
