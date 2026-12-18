// Stdio MCP server launched by Claude Code for one Nimbus turn. It owns no tools:
// every list and call is forwarded to the Nimbus host over a per-turn loopback
// endpoint guarded by a random bearer token, so Nimbus keeps tool policy,
// approvals and the journal exactly as it does for Codex dynamic tools.
import http from 'node:http';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const url = process.env.NIMBUS_BRIDGE_URL, token = process.env.NIMBUS_BRIDGE_TOKEN;
if (!url || !token || !/^http:\/\/127\.0\.0\.1:\d+$/.test(url)) {
  process.stderr.write('Nimbus bridge requires a loopback NIMBUS_BRIDGE_URL and NIMBUS_BRIDGE_TOKEN\n');
  process.exit(2);
}
// Plain node:http on purpose, not fetch: fetch gives up when a response has
// not started within 5 minutes, but a Nimbus tool call (validation, a question
// waiting on the owner) may legitimately run far longer. There is no time
// limit here: Nimbus owns cancellation and ends this process with the turn.
function host(path, body) {
  const payload = JSON.stringify(body || {});
  return new Promise((resolve, reject) => {
    const request = http.request(url + path, { method: 'POST', agent: false,
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } }, response => {
      let raw = ''; response.setEncoding('utf8');
      response.on('data', chunk => { raw += chunk; });
      response.on('error', reject);
      response.on('end', () => {
        let data = {}; try { data = JSON.parse(raw || '{}'); } catch {}
        if (response.statusCode < 200 || response.statusCode > 299) return reject(new Error(data.error || `Nimbus host returned ${response.statusCode}`));
        resolve(data);
      });
    });
    request.on('error', reject);
    request.end(payload);
  });
}
const server = new Server({ name: 'nimbus', version: '0.2.0' }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: (await host('/list')).tools }));
server.setRequestHandler(CallToolRequestSchema, async request => {
  try {
    const result = await host('/call', { name: request.params.name, arguments: request.params.arguments || {} });
    return { content: result.content, isError: result.isError === true };
  } catch (error) {
    return { content: [{ type: 'text', text: 'Nimbus host error: ' + error.message }], isError: true };
  }
});
await server.connect(new StdioServerTransport());
