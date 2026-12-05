// Web Bot Auth (HTTP Message Signatures, RFC 9421) for agents that identify
// themselves to Cloudflare-protected sites instead of hiding that they are
// automated. Builds the key directory a site's Cloudflare fetches and the
// Signature-Agent / Signature-Input / Signature headers an agent sends.
// https://developers.cloudflare.com/bots/reference/bot-verification/web-bot-auth/
//
// Keys are Ed25519 JWKs ({kty:'OKP', crv:'Ed25519', x, d}). Only the public part
// ({kty, crv, x}) is ever published.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const DIRECTORY_PATH = '/.well-known/http-message-signatures-directory';
export const DIRECTORY_TYPE = 'application/http-message-signatures-directory+json';

export function generateKey() {
  const {privateKey} = crypto.generateKeyPairSync('ed25519');
  const {kty, crv, x, d} = privateKey.export({format: 'jwk'});
  return {kty, crv, x, d};
}

export function publicJwk(jwk) {
  if (jwk?.kty !== 'OKP' || jwk?.crv !== 'Ed25519' || typeof jwk?.x !== 'string') throw new Error('Not an Ed25519 JWK');
  return {kty: 'OKP', crv: 'Ed25519', x: jwk.x};
}

// RFC 7638 thumbprint: SHA-256 of the required members in lexicographic order, base64url.
export function thumbprint(jwk) {
  const {crv, kty, x} = publicJwk(jwk);
  return crypto.createHash('sha256').update(JSON.stringify({crv, kty, x})).digest('base64url');
}

// RFC 8941 sf-string: only printable ASCII; quote and backslash escaped.
function sfString(value) {
  const s = String(value);
  if (!/^[\x20-\x7e]*$/.test(s)) throw new Error('Structured-field strings must be printable ASCII');
  return '"' + s.replace(/[\\"]/g, m => '\\' + m) + '"';
}

// components: [{name, value, req?}] in order. params: [[name, value], ...] in order
// (numbers stay bare, strings are quoted). Returns the Signature-Input member value
// and the signature over the RFC 9421 signature base.
function signComponents(jwk, components, params) {
  if (typeof jwk?.d !== 'string') throw new Error('Signing needs the private key (d)');
  const list = '(' + components.map(c => sfString(c.name) + (c.req ? ';req' : '')).join(' ') + ')';
  const input = list + params.map(([k, v]) => `;${k}=${typeof v === 'number' ? v : sfString(v)}`).join('');
  const base = components.map(c => `${sfString(c.name)}${c.req ? ';req' : ''}: ${c.value}`).concat(`"@signature-params": ${input}`).join('\n');
  const key = crypto.createPrivateKey({key: {kty: 'OKP', crv: 'Ed25519', x: jwk.x, d: jwk.d}, format: 'jwk'});
  return {input, signature: crypto.sign(null, Buffer.from(base, 'ascii'), key).toString('base64'), base};
}

// Headers for one request to `url`, declaring the agent whose directory is at `agent`
// (an https URL). Lifetime is kept short, as Cloudflare recommends.
export function signRequest({jwk, url, agent, now = Date.now(), lifetimeSeconds = 60, nonce = crypto.randomBytes(48).toString('base64'), label = 'sig1'}) {
  if (!/^https:\/\//.test(String(agent))) throw new Error('Signature-Agent must be an https URL');
  const authority = new URL(url).host.toLowerCase();
  const created = Math.floor(now / 1000);
  const agentHeader = sfString(agent);
  const {input, signature} = signComponents(jwk, [{name: '@authority', value: authority}, {name: 'signature-agent', value: agentHeader}],
    [['created', created], ['keyid', thumbprint(jwk)], ['alg', 'ed25519'], ['expires', created + lifetimeSeconds], ['nonce', nonce], ['tag', 'web-bot-auth']]);
  return {'Signature-Agent': agentHeader, 'Signature-Input': `${label}=${input}`, 'Signature': `${label}=:${signature}:`};
}

// Checks a signed request as a receiving site would: the Signature-Input/Signature
// pair labelled `label` (default: the first) with tag "web-bot-auth", not expired,
// signed by one of `jwks` over @authority and signature-agent. Returns {ok, reason,
// keyid}. Used by Nimbus's own /agent/check page so Lumos can confirm its signature
// reaches a site intact through Cloudflare.
export function verifyRequest({headers, authority, jwks, now = Date.now()}) {
  const get = name => {const v = headers[name] ?? headers[name.toLowerCase()]; return Array.isArray(v) ? v.join(', ') : v;};
  const inputHeader = get('Signature-Input'), sigHeader = get('Signature'), agent = get('Signature-Agent');
  if (!inputHeader || !sigHeader) return {ok: false, reason: 'unsigned'};
  const m = /^\s*([\w-]+)=\(([^)]*)\)((?:;[\w-]+=(?:"(?:[^"\\]|\\.)*"|-?\d+))*)\s*(?:,|$)/.exec(inputHeader);
  if (!m) return {ok: false, reason: 'malformed Signature-Input'};
  const [, label, list, paramText] = m;
  const params = {};
  for (const [, k, v] of paramText.matchAll(/;([\w-]+)=("(?:[^"\\]|\\.)*"|-?\d+)/g)) params[k] = v.startsWith('"') ? v.slice(1, -1).replace(/\\(.)/g, '$1') : Number(v);
  const sm = new RegExp(`(?:^|,)\\s*${label}=:([A-Za-z0-9+/=]+):`).exec(sigHeader);
  if (!sm) return {ok: false, reason: 'no matching Signature'};
  if (params.tag !== 'web-bot-auth') return {ok: false, reason: 'wrong tag'};
  const t = Math.floor(now / 1000);
  if (typeof params.expires !== 'number' || params.expires < t) return {ok: false, reason: 'expired', keyid: params.keyid};
  if (typeof params.created === 'number' && params.created > t + 60) return {ok: false, reason: 'created in the future', keyid: params.keyid};
  const jwk = jwks.find(k => thumbprint(k) === params.keyid);
  if (!jwk) return {ok: false, reason: 'unknown key', keyid: params.keyid};
  const values = {'@authority': String(authority).toLowerCase(), 'signature-agent': agent};
  const lines = [];
  for (const item of list.trim().split(/\s+/).filter(Boolean)) {
    const name = /^"([^"]+)"/.exec(item)?.[1];
    if (!name || values[name] === undefined) return {ok: false, reason: 'unsupported component ' + item, keyid: params.keyid};
    lines.push(`${item}: ${values[name]}`);
  }
  lines.push(`"@signature-params": (${list})${paramText}`);
  const key = crypto.createPublicKey({key: publicJwk(jwk), format: 'jwk'});
  const ok = crypto.verify(null, Buffer.from(lines.join('\n'), 'ascii'), key, Buffer.from(sm[1], 'base64'));
  return {ok, reason: ok ? 'valid' : 'bad signature', keyid: params.keyid};
}

// The key directory response for a request whose Host is `authority`: the public
// keys, signed by each key (tag "http-message-signatures-directory") over the
// request's @authority and the body's Content-Digest (RFC 9530 sha-256). Cloudflare's
// http-signature-directory validator (0.8.0) refuses a directory without a signed
// Content-Digest. Each key carries kid = its RFC 7638 thumbprint (the validator
// checks they match). Caches may keep the response for at most half the signature's
// lifetime, so a cached copy never carries an expired signature.
export function directoryResponse({jwks, authority, now = Date.now(), lifetimeSeconds = 3600}) {
  const created = Math.floor(now / 1000);
  const body = JSON.stringify({keys: jwks.map(jwk => ({...publicJwk(jwk), kid: thumbprint(jwk)}))});
  const digest = `sha-256=:${crypto.createHash('sha256').update(body).digest('base64')}:`;
  const inputs = [], signatures = [];
  jwks.forEach((jwk, i) => {
    const {input, signature} = signComponents(jwk, [{name: '@authority', value: String(authority).toLowerCase(), req: true}, {name: 'content-digest', value: digest}],
      [['alg', 'ed25519'], ['keyid', thumbprint(jwk)], ['nonce', crypto.randomBytes(48).toString('base64')],
        ['tag', 'http-message-signatures-directory'], ['created', created], ['expires', created + lifetimeSeconds]]);
    inputs.push(`sig${i + 1}=${input}`);
    signatures.push(`sig${i + 1}=:${signature}:`);
  });
  return {
    body,
    headers: {'Content-Type': DIRECTORY_TYPE, 'Cache-Control': `max-age=${Math.floor(lifetimeSeconds / 2)}`, 'Content-Digest': digest, 'Signature-Input': inputs.join(', '), 'Signature': signatures.join(', ')},
  };
}

// ---- Nimbus's identity on the web --------------------------------------------
// One switch for every part of Nimbus that reaches third-party sites:
// <dataDir>/webbotauth/config.json = {"agent": "https://...", "enabled": true|false}
// with the private keys in <dataDir>/webbotauth/keys.json ({"keys": [jwk]}).
// agent alone adds "(+<agent>/agent)" to Nimbus's own User-Agent strings;
// enabled: true also signs every HTTPS request. Missing or invalid files mean no
// identity (nothing added), so a fresh install sends exactly what it did before.
export function loadIdentity(dataDir) {
  try {
    const dir = path.join(dataDir, 'webbotauth');
    const c = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'));
    if (typeof c.agent !== 'string' || !/^https:\/\/[^/\s]+\/?$/.test(c.agent)) return null;
    let jwk = null;
    if (c.enabled === true) {
      // A missing or unreadable key file only turns signing off.
      try { jwk = JSON.parse(fs.readFileSync(path.join(dir, 'keys.json'), 'utf8')).keys?.[0] || null; } catch { jwk = null; }
      // Only an Ed25519 private key signs; anything else turns signing off.
      if (jwk?.kty !== 'OKP' || jwk.crv !== 'Ed25519' || typeof jwk.d !== 'string' || typeof jwk.x !== 'string') jwk = null;
    }
    return {agent: c.agent.replace(/\/$/, ''), jwk};
  } catch { return null; }
}

const SIGNATURE_HEADER = /^signature(-input|-agent)?$/i;

// Headers that identify Nimbus on a request to `url`: an optional User-Agent with
// the documentation link, and (when signing is on and the URL is https) the Web
// Bot Auth signature headers. Header names are lower-case.
export function identityHeaders(identity, url, {userAgent} = {}) {
  const headers = {};
  if (userAgent) headers['user-agent'] = identity ? `${userAgent} (+${identity.agent}/agent)` : userAgent;
  if (identity?.jwk) {
    const target = new URL(url);
    if (target.protocol === 'https:') {
      for (const [name, value] of Object.entries(signRequest({jwk: identity.jwk, url: target.href, agent: identity.agent}))) headers[name.toLowerCase()] = value;
    }
  }
  return headers;
}

// Signs every https request a Chrome DevTools page makes, for hosts matching
// `hosts` (a RegExp). `page` is a CDP connection with .send(method, params) and
// either .on(event, listener) (a Playwright CDPSession) or .ws (a raw WebSocket).
// Each request, including every redirect hop, is paused at the Request stage and
// signed for its own host, replacing any signature headers the page set itself;
// overrides made here do not carry over to redirect hops. Returns false (and
// changes nothing) when signing is off.
export async function signCdpPage(page, identity, hosts) {
  if (!identity?.jwk) return false;
  const onPaused = params => {
    const {requestId, request} = params;
    let headers;
    try {
      const target = new URL(request.url);
      if (target.protocol === 'https:' && hosts.test(target.hostname)) {
        const signed = signRequest({jwk: identity.jwk, url: target.href, agent: identity.agent});
        const kept = Object.entries(request.headers || {}).filter(([name]) => !SIGNATURE_HEADER.test(name));
        headers = [...kept, ...Object.entries(signed)].map(([name, value]) => ({name, value: String(value)}));
      }
    } catch {}
    page.send('Fetch.continueRequest', headers ? {requestId, headers} : {requestId}).catch(() => {});
  };
  if (typeof page.on === 'function') page.on('Fetch.requestPaused', onPaused);
  else page.ws.addEventListener('message', event => {
    let msg;
    try { msg = JSON.parse(event.data); } catch { return; }
    if (msg.method === 'Fetch.requestPaused') onPaused(msg.params);
  });
  await page.send('Fetch.enable', {patterns: [{urlPattern: 'https://*', requestStage: 'Request'}]});
  return true;
}
