// Stand-in for the Claude Code CLI in tests: reads the --mcp-config Nimbus passes,
// starts the real Nimbus bridge through an MCP client, lists and calls one tool,
// and prints Claude Code's stream-json events.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const args = process.argv.slice(2), flag = name => args[args.indexOf(name) + 1];
let prompt = ''; for await (const chunk of process.stdin) prompt += chunk;
const out = value => process.stdout.write(JSON.stringify(value) + '\n');
const mode = process.env.FAKE_CLAUDE_MODE || 'tool';
const fs = await import('node:fs');
const rawConfig = flag('--mcp-config');
// Nimbus passes the MCP config and system prompt as files (command-line length).
const server = JSON.parse(rawConfig.trim().startsWith('{') ? rawConfig : fs.readFileSync(rawConfig, 'utf8')).mcpServers.nimbus;
const systemPrompt = fs.readFileSync(flag('--system-prompt-file'), 'utf8');
if (!systemPrompt.includes('Execution boundary')) throw new Error('system prompt file missing the execution boundary');
out({ type: 'system', subtype: 'init', session_id: 'fake-session', model: flag('--model'), apiKeySource: mode === 'apikey' ? 'ANTHROPIC_API_KEY' : 'none',
  tools: [], mcp_servers: [{ name: 'nimbus', status: 'pending' }], argv: { tools: flag('--tools'), permission: flag('--permission-mode'), allowed: flag('--allowedTools'), env: Object.keys(process.env).filter(k => /^(ANTHROPIC|CLAUDE)/.test(k)) } });
// Real capture for a model the plan lacks (original nomodel fixture, 7786592).
if (mode === 'nomodel') { out({ type: 'result', is_error: true, result: "You're out of usage credits. Switch to another model, or manage usage credits to continue." }); process.exit(1); }
// Transient failures that are not a spent subscription.
if (mode === 'reset') { out({ type: 'result', is_error: true, result: 'API Error: Connection reset by peer' }); process.exit(1); }
if (mode === 'ratelimit429') { out({ type: 'result', is_error: true, result: 'API Error: 429 {"type":"error","error":{"type":"rate_limit_error","message":"This request would exceed your organization\'s rate limit of 50 requests per minute."}}' }); process.exit(1); }
if (mode === 'spendlimit') { out({ type: 'result', is_error: true, result: 'You’ve hit your monthly spend limit · raise it at https://claude.ai/settings/usage?from=cc_cli_limit_message · your 5-hour limit resets 2:10am (America/New_York)' }); process.exit(1); }
// Claude Code moves into paid extra usage when the subscription window is spent; the event shape is a real capture.
if (mode === 'overage' || mode === 'overage-rejected') {
  const info = mode === 'overage' ? { status: 'allowed', resetsAt: Math.floor(Date.now() / 1000) + 7200, rateLimitType: 'five_hour', overageStatus: 'allowed', isUsingOverage: true }
    : { status: 'rejected', resetsAt: Math.floor(Date.now() / 1000) + 7200, rateLimitType: 'five_hour', overageStatus: 'allowed', isUsingOverage: false };
  out({ type: 'rate_limit_event', rate_limit_info: info, uuid: 'u', session_id: 'fake-session' });
  await new Promise(resolve => setTimeout(resolve, 4000));
}
if (mode === 'limit') { out({ type: 'result', is_error: true, result: 'Claude usage limit reached. Resets at 5pm.' }); process.exit(1); }
// The model asks for a built-in tool. Claude Code started with --tools '' has none,
// so it answers with an error result (native-refused); native-ran is the unsafe
// case where a built-in tool really produced output; native-unanswered never answers.
const nativeCalls = { 'native-refused': 1, 'native-refused-many': 4, 'native-ran': 1, 'native-unanswered': 1 }[mode] || 0;
for (let i = 0; i < nativeCalls; i++) {
  out({ type: 'assistant', message: { model: flag('--model'), content: [{ type: 'tool_use', id: 'native-' + i, name: 'Read', input: { file_path: 'notes.txt' } }] } });
  if (mode === 'native-unanswered') break;
  out({ type: 'user', message: { content: [mode === 'native-ran'
    ? { type: 'tool_result', tool_use_id: 'native-' + i, content: 'file contents' }
    : { type: 'tool_result', tool_use_id: 'native-' + i, is_error: true, content: '<tool_use_error>Error: No such tool available: Read</tool_use_error>' }] } });
}
// A model that produces nothing for a while (outside any tool call).
if (mode === 'silent') await new Promise(resolve => setTimeout(resolve, 3000));
const client = new Client({ name: 'fake-claude', version: '1' });
await client.connect(new StdioClientTransport({ command: server.command, args: server.args, env: { ...process.env, ...server.env } }));
const { tools } = await client.listTools();
const call = await client.callTool({ name: tools[0].name, arguments: { text: 'ping' } });
await client.close();
const text = call.content.find(c => c.type === 'text').text;
out({ type: 'assistant', message: { model: flag('--model'), content: [{ type: 'tool_use', name: 'mcp__nimbus__' + tools[0].name, input: { text: 'ping' } }] } });
out({ type: 'assistant', message: { model: flag('--model'), content: [{ type: 'text', text: 'echoed ' + text }] } });
out({ type: 'result', is_error: false, result: 'echoed ' + text + ' tools=' + tools.map(t => t.name).join(',') + ' promptHasTask=' + prompt.includes('Say hello'),
  usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 2 }, modelUsage: { [flag('--model')]: { outputTokens: 5 } } });
