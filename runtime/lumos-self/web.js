// The way out for looking things up: the search that Lumos has already (free, without a key) and a page as plain text. Read only, https only, and
// only the open internet: every address is tested, also where a page sends him on to, and a name that leads into the house is refused.
import dns from 'node:dns/promises';
import path from 'node:path';
import {BlockList, isIP} from 'node:net';
import {execute} from '../toolsets/research.js';
import {WorkerConnectors} from '../mcp.js';
import {createLimits} from './limits.js';

const SEARCH = 'lumos-web-search', inside = new BlockList();
for (const [a, n] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]]) inside.addSubnet(a, n, 'ipv4');
for (const [a, n] of [['::', 127], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]]) inside.addSubnet(a, n, 'ipv6');
export const inHouse = ip => { const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip); return m ? inside.check(m[1], 'ipv4') : isIP(ip) === 0 || inside.check(ip, isIP(ip) === 6 ? 'ipv6' : 'ipv4'); };

export function createWeb({getConfig, dataDir, botId = 45, lookup = h => dns.lookup(h, {all: true}), fetcher = fetch, connect = () => new WorkerConnectors(), robots}) {
  const limits = createLimits({root: path.dirname(dataDir), dataDir});
  async function guarded(url, options = {}) {
    const ok = limits.check({kind: 'read_web', url: String(url), method: options.method === 'HEAD' ? 'GET' : options.method, body: options.body}); if (!ok.ok) throw new Error(ok.why);
    const at = await lookup(new URL(url).hostname); if (!at.length || at.some(a => inHouse(a.address))) throw new Error('only the open internet, not the house'); return fetcher(url, options);
  }
  return {
    // Words that never leave the house: the place from the settings, when it is written there as a name.
    secret: () => { const p = getConfig().voice?.place; return (typeof p === 'string' ? [p] : Object.values(p ?? {})).filter(v => typeof v === 'string'); },
    async search(query, signal) {
      const c = getConfig(), definition = c.mcpServers?.[SEARCH]; if (!definition || definition.enabled === false) throw new Error('there is no search'); const all = connect();
      try { const client = await all.connect(botId, SEARCH, definition, {signal, mcpScopeGroups: c.mcpScopeGroups ?? {}}), r = await client.callTool({name: 'web_search', arguments: {query, limit: 8}}, undefined, {signal, timeout: 90000}); if (r.isError) throw new Error('the search does not work right now'); return (r.structuredContent?.results ?? []).map(({title, url, snippet}) => ({title, url, snippet})); } finally { await all.close(); }
    },
    async read(url, signal) { const r = await execute('research_fetch', {url, maxBytes: 1048576, maxChars: 80000, timeoutMs: 20000}, {dataDir, signal, fetchImpl: guarded, ...(robots ? {robots} : {})}); return r.ok && r.supportedText ? r.content.text : ''; },
  };
}
