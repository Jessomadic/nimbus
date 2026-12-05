import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import nodeFs from 'node:fs';
import nodeOs from 'node:os';
import nodePath from 'node:path';
import {thumbprint, signRequest, directoryResponse, publicJwk, generateKey, verifyRequest, loadIdentity, DIRECTORY_TYPE} from '../runtime/web-bot-auth.js';

// RFC 9421 Appendix B.1.4 test key (public test data, never used for real requests).
const TEST_KEY = {kty: 'OKP', crv: 'Ed25519', d: 'n4Ni-HpISpVObnQMW0wOhCKROaIKqKtW_2ZYb2p9KcU', x: 'JrQLj5P_89iXES9-vFgrIy29clF9CC_oPPsw3c5D0bs'};

function parseInput(header) {
  const [, label, list, params] = /^(\w+)=\(([^)]*)\)(.*)$/.exec(header);
  return {label, list, params, components: list.split(' ').map(s => s.replace(/;req$/, '').replace(/"/g, ''))};
}

function verifies(headers, authority, key = TEST_KEY) {
  const {list, params} = parseInput(headers['Signature-Input']);
  const value = {'"@authority"': authority, '"signature-agent"': headers['Signature-Agent'], '"content-digest"': headers['Content-Digest']};
  const lines = list.split(' ').map(item => `${item}: ${value[item.replace(/;req$/, '')]}`);
  lines.push(`"@signature-params": (${list})${params}`);
  const sig = Buffer.from(/=:([^:]+):$/.exec(headers.Signature)[1], 'base64');
  return crypto.verify(null, Buffer.from(lines.join('\n')), crypto.createPublicKey({key: publicJwk(key), format: 'jwk'}), sig);
}

test('keyid is the RFC 7638 thumbprint Cloudflare documents for the RFC 9421 test key', () => {
  assert.equal(thumbprint(TEST_KEY), 'poqkLGiymh_W0uP6PZFw-dvez3QJT5SolqXBCW38r0U');
});

test('request signatures cover @authority and signature-agent with the web-bot-auth tag', () => {
  const now = Date.parse('2026-12-01T18:00:00Z');
  const h = signRequest({jwk: TEST_KEY, url: 'https://shop.example/u/loans', agent: 'https://nimbus.example.com', now, nonce: 'n0nce'});
  assert.equal(h['Signature-Agent'], '"https://nimbus.example.com"');
  assert.equal(h['Signature-Input'], 'sig1=("@authority" "signature-agent");created=1796148000;keyid="poqkLGiymh_W0uP6PZFw-dvez3QJT5SolqXBCW38r0U"'
    + ';alg="ed25519";expires=1796148060;nonce="n0nce";tag="web-bot-auth"');
  assert.ok(verifies(h, 'shop.example'));
  assert.ok(!verifies(h, 'evil.example'), 'the signature is bound to the site');
  assert.throws(() => signRequest({jwk: TEST_KEY, url: 'https://a.example', agent: 'http://insecure.example'}));
  assert.throws(() => signRequest({jwk: publicJwk(TEST_KEY), url: 'https://a.example', agent: 'https://b.example'}));
});

test('the key directory publishes only public keys and is signed by each key', () => {
  const second = generateKey();
  const {body, headers} = directoryResponse({jwks: [TEST_KEY, second], authority: 'nimbus.example.com'});
  assert.equal(headers['Content-Type'], DIRECTORY_TYPE);
  assert.deepEqual(JSON.parse(body), {keys: [TEST_KEY, second].map(k => ({...publicJwk(k), kid: thumbprint(k)}))});
  // A cached copy must never outlive its signature (created + lifetime).
  const maxAge = Number(/max-age=(\d+)/.exec(headers['Cache-Control'])[1]);
  const [, created, expires] = /created=(\d+);expires=(\d+)/.exec(headers['Signature-Input']).map(Number);
  assert.ok(maxAge > 0 && maxAge < expires - created, `max-age ${maxAge} must be shorter than the signature lifetime ${expires - created}`);
  assert.ok(!body.includes(TEST_KEY.d) && !body.includes(second.d));
  // Cloudflare's http-signature-directory 0.8.0 requires a SHA-256 Content-Digest
  // of the body, covered by each directory signature.
  assert.equal(headers['Content-Digest'], `sha-256=:${crypto.createHash('sha256').update(body).digest('base64')}:`);
  const inputs = headers['Signature-Input'].split(', '), sigs = headers.Signature.split(', ');
  assert.equal(inputs.length, 2);
  [TEST_KEY, second].forEach((key, i) => {
    assert.match(inputs[i], /^sig\d=\("@authority";req "content-digest"\);alg="ed25519";keyid="[^"]+";nonce="[^"]+";tag="http-message-signatures-directory";created=\d+;expires=\d+$/);
    assert.ok(verifies({'Signature-Input': inputs[i], Signature: sigs[i], 'Content-Digest': headers['Content-Digest']}, 'nimbus.example.com', key));
    assert.ok(!verifies({'Signature-Input': inputs[i], Signature: sigs[i], 'Content-Digest': 'sha-256=:AAAA:'}, 'nimbus.example.com', key), 'the digest is covered');
  });
});

test('verifyRequest accepts a genuine signature and names why others fail', () => {
  const now = Date.parse('2026-12-01T18:00:00Z');
  const signed = signRequest({jwk: TEST_KEY, url: 'https://nimbus.example.com/agent/check', agent: 'https://nimbus.example.com', now});
  // Node lower-cases incoming header names.
  const incoming = Object.fromEntries(Object.entries(signed).map(([k, v]) => [k.toLowerCase(), v]));
  const check = (headers, extra = {}) => verifyRequest({headers, authority: 'nimbus.example.com', jwks: [TEST_KEY], now, ...extra});
  assert.deepEqual(check(incoming), {ok: true, reason: 'valid', keyid: thumbprint(TEST_KEY)});
  assert.equal(check({}).reason, 'unsigned');
  assert.equal(check(incoming, {authority: 'other.example.com'}).reason, 'bad signature');
  assert.equal(check({...incoming, 'signature-agent': '"https://evil.example"'}).reason, 'bad signature');
  assert.equal(check(incoming, {now: now + 120000}).reason, 'expired');
  assert.equal(check(incoming, {jwks: [generateKey()]}).reason, 'unknown key');
  assert.equal(check({...incoming, 'signature-input': 'garbage'}).reason, 'malformed Signature-Input');
});

test('the worker browser signs HTTPS requests only when Web Bot Auth is switched on', async t => {
  const {BrowserGroups} = await import('../runtime/browser.js');
  const fs = await import('node:fs'), os = await import('node:os'), path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nimbus-wba-browser-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  // A fake Playwright context: pages and per-page DevTools sessions.
  const sessions = [];
  const makeContext = () => {
    const listeners = [];
    return {
      route: async () => { throw new Error('context.route must not be used: it re-sends headers on redirects and disables the cache'); },
      on: (event, fn) => { if (event === 'page') listeners.push(fn); },
      newPage: async () => { const page = {isClosed: () => false, on() {}, once() {}, off() {}}; listeners.forEach(fn => fn(page)); return page; },
      newCDPSession: async () => {
        const session = {handlers: {}, sent: [], on(event, fn) { this.handlers[event] = fn; }, async send(method, params) { this.sent.push({method, params}); return {}; }};
        sessions.push(session); return session;
      },
      close: async () => {},
    };
  };
  const browserType = {launch: async () => ({newContext: async () => makeContext(), close: async () => {}})};
  const make = () => new BrowserGroups({dataDir: dir, browserType, protectState: async s => s, unprotectState: async s => s});
  const openPage = async id => { const group = await make().group(id); const page = await group.context.newPage(); await group.sign(page); return page; };

  await openPage(1);
  assert.equal(sessions.length, 0, 'no identity configured: requests are left untouched');

  fs.mkdirSync(path.join(dir, 'webbotauth'));
  fs.writeFileSync(path.join(dir, 'webbotauth', 'keys.json'), JSON.stringify({keys: [TEST_KEY]}));
  fs.writeFileSync(path.join(dir, 'webbotauth', 'config.json'), JSON.stringify({agent: 'https://nimbus.example', enabled: false}));
  await openPage(2);
  assert.equal(sessions.length, 0, 'signing switched off: no interception');

  fs.writeFileSync(path.join(dir, 'webbotauth', 'config.json'), JSON.stringify({agent: 'https://nimbus.example', enabled: true}));
  await openPage(3);
  assert.equal(sessions.length, 1, 'one DevTools session per page, made once');
  const [session] = sessions;
  assert.deepEqual(session.sent[0], {method: 'Fetch.enable', params: {patterns: [{urlPattern: 'https://*', requestStage: 'Request'}]}});
  const continued = (requestId, url, headers) => {
    session.handlers['Fetch.requestPaused']({requestId, request: {url, headers}});
    const params = session.sent.find(s => s.method === 'Fetch.continueRequest' && s.params.requestId === requestId).params;
    return Object.fromEntries((params.headers || []).map(h => [h.name.toLowerCase(), h.value]));
  };
  const first = continued('r1', 'https://shop.example/a', {Accept: 'text/html', Signature: 'stale'});
  assert.equal(first.accept, 'text/html');
  assert.equal(first['signature-agent'], '"https://nimbus.example"');
  assert.ok(verifyRequest({headers: first, authority: 'shop.example', jwks: [TEST_KEY]}).ok, 'the stale page-set signature is replaced by a valid one');
  // A redirect hop to another host is paused again and signed for that host.
  const hop = continued('r2', 'https://www.shop2.example/b', {Accept: 'text/html'});
  assert.ok(verifyRequest({headers: hop, authority: 'www.shop2.example', jwks: [TEST_KEY]}).ok);
  assert.equal(verifyRequest({headers: hop, authority: 'shop.example', jwks: [TEST_KEY]}).ok, false);
});

test('loadIdentity signs only with an Ed25519 private key', t => {
  const fs = nodeFs, dir = fs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), 'nimbus-wba-key-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  fs.mkdirSync(nodePath.join(dir, 'webbotauth'));
  fs.writeFileSync(nodePath.join(dir, 'webbotauth', 'config.json'), JSON.stringify({agent: 'https://nimbus.example', enabled: true}));
  for (const key of [{kty: 'EC', crv: 'P-256', d: 'x', x: 'y'}, {...publicJwk(TEST_KEY)}, {kty: 'OKP', crv: 'X25519', d: 'a', x: 'b'}]) {
    fs.writeFileSync(nodePath.join(dir, 'webbotauth', 'keys.json'), JSON.stringify({keys: [key]}));
    assert.deepEqual(loadIdentity(dir), {agent: 'https://nimbus.example', jwk: null});
  }
  fs.writeFileSync(nodePath.join(dir, 'webbotauth', 'keys.json'), JSON.stringify({keys: [TEST_KEY]}));
  assert.equal(loadIdentity(dir).jwk.d, TEST_KEY.d);
});
