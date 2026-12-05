import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {parseRobots, rulesFor, allowedBy, createRobotsGate, isLoopback, MIN_INTERVAL_MS} from '../runtime/robots.js';
import {execute} from '../runtime/toolsets/research.js';
import {generateKey, verifyRequest, loadIdentity, identityHeaders} from '../runtime/web-bot-auth.js';

const ROBOTS = `
User-agent: *
Disallow: /private
Allow: /private/ok
Crawl-delay: 5

User-agent: Nimbus
User-agent: OtherBot
Disallow: /no-nimbus
Allow: /no-nimbus/yes$
Disallow: /*.pdf$
`;

test('robots.txt groups: the Nimbus group replaces "*", longest match wins, Allow wins ties, * and $ work', () => {
  const groups = parseRobots(ROBOTS);
  const nimbus = rulesFor(groups, 'Nimbus'), star = rulesFor(groups, 'SomeoneElse');
  assert.equal(allowedBy(nimbus, '/no-nimbus/page'), false);
  assert.equal(allowedBy(nimbus, '/no-nimbus/yes'), true);
  assert.equal(allowedBy(nimbus, '/no-nimbus/yes/more'), false, '$ anchors the end');
  assert.equal(allowedBy(nimbus, '/files/report.pdf'), false);
  assert.equal(allowedBy(nimbus, '/files/report.pdf?x=1'), true, '$ after .pdf does not match a query');
  assert.equal(allowedBy(nimbus, '/private'), true, 'the * group does not apply when a Nimbus group exists');
  assert.equal(allowedBy(star, '/private/x'), false);
  assert.equal(allowedBy(star, '/private/ok/x'), true);
  assert.equal(allowedBy(rulesFor(parseRobots('User-agent: nimbus\nAllow: /a\nDisallow: /a\n')), '/a'), true, 'Allow wins a tie');
  assert.equal(allowedBy([], '/anything'), true);
  assert.equal(allowedBy(rulesFor(parseRobots('User-agent: *\nDisallow: /\n')), '/robots.txt'), true);
});

function fakeSite(routes) {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    const u = new URL(url); calls.push({url: u.href, headers: options.headers || {}});
    const r = routes[u.pathname] ?? routes.default;
    if (r instanceof Error) throw r;
    return new Response(r.body ?? '', {status: r.status ?? 200, headers: {'content-type': r.type || 'text/plain'}});
  };
  return {fetchImpl, calls};
}

test('robots gate: 4xx allows, 5xx and network errors disallow, results are cached, loopback is exempt', async () => {
  let clock = 0;
  const gate = (routes) => { const site = fakeSite(routes); return {site, gate: createRobotsGate({fetchImpl: site.fetchImpl, now: () => clock, sleep: async ms => { clock += ms; }})}; };
  {
    const {site, gate: g} = gate({'/robots.txt': {status: 404}, default: {body: 'ok'}});
    assert.deepEqual(await g.check('https://a.example/x'), {allowed: true});
    clock += 5000; await g.check('https://a.example/y');
    assert.equal(site.calls.filter(c => c.url.endsWith('/robots.txt')).length, 1, 'cached');
  }
  {
    const {gate: g} = gate({'/robots.txt': {status: 503}});
    await assert.rejects(g.check('https://b.example/x'), e => e.code === 'ROBOTS_UNREACHABLE');
  }
  {
    const {gate: g} = gate({'/robots.txt': new TypeError('fetch failed')});
    await assert.rejects(g.check('https://c.example/x'), e => e.code === 'ROBOTS_UNREACHABLE');
  }
  {
    const {gate: g} = gate({'/robots.txt': {body: 'User-agent: Nimbus\nDisallow: /secret\n'}});
    await assert.rejects(g.check('https://d.example/secret/1'), e => e.code === 'ROBOTS_DISALLOWED');
    clock += 5000; assert.deepEqual(await g.check('https://d.example/open'), {allowed: true});
  }
  {
    const {site, gate: g} = gate({});
    assert.deepEqual(await g.check('http://127.0.0.1:9/x'), {exempt: true});
    assert.deepEqual(await g.check('http://localhost/x'), {exempt: true});
    assert.equal(site.calls.length, 0);
    assert.ok(isLoopback('[::1]') && !isLoopback('example.com') && !isLoopback('127.example.com'));
  }
});

test('robots gate paces requests to one per second per site', async () => {
  let clock = 0; const waits = [];
  const site = fakeSite({'/robots.txt': {status: 404}});
  const g = createRobotsGate({fetchImpl: site.fetchImpl, now: () => clock, sleep: async ms => { waits.push(ms); clock += ms; }});
  await g.check('https://e.example/1');   // robots.txt fetch, then the page waits a full second
  await g.check('https://e.example/2');   // another full second
  await g.check('https://f.example/1');   // a different site has its own slot (robots first)
  assert.deepEqual(waits, [MIN_INTERVAL_MS, MIN_INTERVAL_MS, MIN_INTERVAL_MS]);
});

test('parallel checks to one site share one robots.txt fetch and still go one per second', async () => {
  // check_links runs several URLs at once.
  let clock = 0; const waits = [], site = fakeSite({'/robots.txt': {status: 404}});
  const g = createRobotsGate({fetchImpl: site.fetchImpl, now: () => clock, sleep: async ms => { waits.push(ms); clock += ms; }});
  await Promise.all([1, 2, 3, 4].map(n => g.check(`https://p.example/${n}`)));
  assert.equal(site.calls.filter(c => c.url.endsWith('/robots.txt')).length, 1, 'one robots.txt fetch');
  // robots.txt goes at 0; the four pages then each wait a full second in turn.
  assert.deepEqual(waits, [1, 1, 1, 1].map(n => n * MIN_INTERVAL_MS));
  assert.equal(clock, 4 * MIN_INTERVAL_MS);
  // A caller that gives up while waiting does not poison the cache for others.
  const slow = createRobotsGate({fetchImpl: async () => { await new Promise(r => setTimeout(r, 30)); return new Response('', {status: 404}); }});
  const controller = new AbortController(), first = slow.check('https://q.example/a', {signal: controller.signal}), second = slow.check('https://q.example/b');
  controller.abort(new Error('caller stopped'));
  await assert.rejects(first, /caller stopped/);
  assert.deepEqual(await second, {allowed: true});
});

test('research_fetch refuses robots-disallowed pages and identifies and signs its requests when switched on', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nimbus-robots-test-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const workspace = path.join(root, 'w'), dataDir = path.join(root, 'data'), key = generateKey();
  fs.mkdirSync(workspace, {recursive: true}); fs.mkdirSync(path.join(dataDir, 'webbotauth'), {recursive: true});
  const writeConfig = config => fs.writeFileSync(path.join(dataDir, 'webbotauth', 'config.json'), JSON.stringify(config));
  fs.writeFileSync(path.join(dataDir, 'webbotauth', 'keys.json'), JSON.stringify({keys: [key]}));
  const site = fakeSite({'/robots.txt': {body: 'User-agent: *\nDisallow: /blocked\n'}, default: {body: 'public text'}});
  let clock = 0;
  const ctx = {workspace, dataDir, fetchImpl: site.fetchImpl, robots: createRobotsGate({now: () => clock, sleep: async ms => { clock += ms; }})};

  await assert.rejects(execute('research_fetch', {url: 'https://site.example/blocked/page'}, ctx), /robots\.txt .* disallows Nimbus/);
  assert.ok(!site.calls.some(c => c.url.endsWith('/blocked/page')), 'the disallowed page itself was never requested');

  writeConfig({agent: 'https://nimbus.example', enabled: false});
  await execute('research_fetch', {url: 'https://site.example/open'}, ctx);
  let last = site.calls.at(-1);
  assert.equal(last.headers['user-agent'], 'Nimbus/0.2 (+https://nimbus.example/agent)');
  assert.equal(last.headers.signature, undefined, 'no signature while signing is switched off');

  writeConfig({agent: 'https://nimbus.example', enabled: true});
  await execute('research_fetch', {url: 'https://site.example/open2'}, ctx);
  last = site.calls.at(-1);
  assert.equal(last.headers['signature-agent'], '"https://nimbus.example"');
  assert.equal(verifyRequest({headers: last.headers, authority: 'site.example', jwks: [key]}).ok, true);
  const robotsCall = site.calls.find(c => c.url.endsWith('/robots.txt'));
  assert.match(robotsCall.headers['user-agent'], /^Nimbus\/0\.2/);
});

test('identity: missing, http or malformed config adds nothing; http URLs are never signed', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nimbus-identity-test-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  assert.equal(loadIdentity(root), null);
  fs.mkdirSync(path.join(root, 'webbotauth'));
  fs.writeFileSync(path.join(root, 'webbotauth', 'config.json'), JSON.stringify({agent: 'http://insecure.example', enabled: true}));
  assert.equal(loadIdentity(root), null);
  fs.writeFileSync(path.join(root, 'webbotauth', 'config.json'), JSON.stringify({agent: 'https://nimbus.example/', enabled: true}));
  assert.deepEqual(loadIdentity(root), {agent: 'https://nimbus.example', jwk: null}, 'enabled without keys does not sign');
  fs.writeFileSync(path.join(root, 'webbotauth', 'keys.json'), JSON.stringify({keys: [generateKey()]}));
  const identity = loadIdentity(root);
  assert.ok(identity.jwk);
  assert.equal(identityHeaders(identity, 'http://plain.example/').signature, undefined);
  assert.ok(identityHeaders(identity, 'https://tls.example/').signature);
  assert.deepEqual(identityHeaders(null, 'https://tls.example/', {userAgent: 'Nimbus/0.2'}), {'user-agent': 'Nimbus/0.2'});
});

test('a caller that gives up leaves the pacing queue, so later requests are not pushed back', async () => {
  let clock = 0; const timers = [];
  // A sleep that only resolves when the test advances time.
  const sleep = ms => new Promise(resolve => timers.push({at: clock + ms, resolve}));
  const tick = async ms => { clock += ms; for (const t of timers.splice(0)) (t.at <= clock ? t.resolve() : timers.push(t)); await new Promise(r => setImmediate(r)); };
  const g = createRobotsGate({fetchImpl: fakeSite({'/robots.txt': {status: 404}}).fetchImpl, now: () => clock, sleep});
  const first = g.check('https://r.example/0');               // robots.txt at 0, then waits for 1000
  await tick(0);
  const controllers = [1, 2, 3].map(() => new AbortController());
  const gaveUp = controllers.map((c, i) => g.check(`https://r.example/${i + 1}`, {signal: c.signal}).then(() => 'ran', e => e.message));
  await tick(0);
  controllers.forEach(c => c.abort(new Error('timed out')));
  assert.deepEqual(await Promise.all(gaveUp), ['timed out', 'timed out', 'timed out']);
  let at = null; const later = g.check('https://r.example/later').then(() => { at = clock; });
  for (let i = 0; i < 6 && at === null; i++) await tick(MIN_INTERVAL_MS);
  await first; await later;
  assert.equal(at, 2 * MIN_INTERVAL_MS, 'the next request goes out one second after the first page, not behind the abandoned slots');
});

test('robots matching is linear-time, normalises percent-encoding and reads groups like RFC 9309', () => {
  // A backtracking matcher takes minutes on this; the linear one is instant.
  const bomb = [{allow: false, path: '/' + '*a'.repeat(30) + '*b'}];
  const started = Date.now();
  assert.equal(allowedBy(bomb, '/' + 'a'.repeat(2000)), true);
  assert.ok(Date.now() - started < 1000, `took ${Date.now() - started}ms`);
  // Percent-encoding (RFC 9309 2.2.2).
  const rules = rulesFor(parseRobots('User-agent: *\nDisallow: /café\nDisallow: /%7Euser\nDisallow: /x/%61dmin\n'));
  assert.equal(allowedBy(rules, new URL('https://x.test/café').pathname), false);
  assert.equal(allowedBy(rules, '/~user/page'), false);
  assert.equal(allowedBy(rules, '/x/admin'), false);
  assert.equal(allowedBy(rules, '/x/other'), true);
  // Unknown lines between User-agent lines do not split the group.
  assert.equal(allowedBy(rulesFor(parseRobots('User-agent: nimbus\nCrawl-delay: 1\nUser-agent: *\nDisallow: /\n')), '/x'), false);
  // "Nimbus/0.2" names the Nimbus token.
  assert.equal(allowedBy(rulesFor(parseRobots('User-agent: Nimbus/0.2\nDisallow: /x\n')), '/x'), false);
});

test('robots.txt redirects are followed hop by hop, each signed for its own host, and 429 disallows', async () => {
  const key = generateKey(), identity = {agent: 'https://nimbus.example', jwk: key};
  const calls = [];
  const fetchImpl = async (url, options) => {
    const u = new URL(url); calls.push({host: u.host, protocol: u.protocol, headers: options.headers, redirect: options.redirect});
    if (u.host === 'example.test') return new Response('', {status: 301, headers: {location: 'https://www.example.test/robots.txt'}});
    if (u.host === 'www.example.test' && u.pathname === '/robots.txt') return new Response('User-agent: *\nDisallow: /no\n');
    if (u.host === 'busy.test') return new Response('', {status: 429});
    return new Response('ok');
  };
  const identified = (target, options) => fetchImpl(target, {...options, headers: {...options.headers, ...identityHeaders(identity, String(target), {userAgent: 'Nimbus/0.2'})}});
  let clock = 0;
  const g = createRobotsGate({now: () => clock, sleep: async ms => { clock += ms; }});
  await assert.rejects(g.check('https://example.test/no/x', {fetcher: identified}), e => e.code === 'ROBOTS_DISALLOWED', 'the redirected robots.txt applies');
  assert.deepEqual(calls.map(c => [c.host, c.redirect]), [['example.test', 'manual'], ['www.example.test', 'manual']]);
  for (const c of calls) assert.ok(verifyRequest({headers: c.headers, authority: c.host, jwks: [key]}).ok, `${c.host} got a signature for itself`);
  await assert.rejects(g.check('https://busy.test/a', {fetcher: identified}), e => e.code === 'ROBOTS_UNREACHABLE');
});

test('time spent queued behind Nimbus\'s own requests does not count against the robots.txt timeout', async () => {
  // Real clock, pacing sleeps shortened 100x: twelve queued requests take ~120 ms,
  // longer than this gate's 60 ms robots.txt timeout.
  const site = fakeSite({'/robots.txt': {status: 404}});
  const g = createRobotsGate({fetchImpl: site.fetchImpl, sleep: ms => new Promise(r => setTimeout(r, ms / 100)), robotsTimeoutMs: 60});
  await g.check('https://h.test/first');
  const queued = Array.from({length: 12}, (_, i) => g.check(`https://h.test/${i}`));
  assert.deepEqual(await g.check('http://h.test/x'), {allowed: true}, 'the http origin\'s robots.txt is fetched once its slot comes up');
  await Promise.all(queued);
});
