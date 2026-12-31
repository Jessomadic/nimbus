// Stands in for "codex app-server" in tests: loaded with NODE_OPTIONS=--import into node itself, which the test sets as
// cloud.codexBin. It paints a small picture and notes every order in FAKE_CODEX_LOG. Every other node process is left alone.
import fs from 'node:fs';
import {createInterface} from 'node:readline';
if (/app-server$/.test(process.argv[1] || '') || process.argv[2] === 'app-server') {
  const say = m => process.stdout.write(JSON.stringify(m) + '\n'), png = fs.readFileSync(process.env.FAKE_CODEX_PICTURE).toString('base64');
  const answers = {initialize: {}, 'account/read': {account: {type: 'chatgpt', planType: 'plus'}}, 'model/list': {data: [{id: 'gpt-9-luna', model: 'gpt-9-luna', displayName: 'Luna'}]}, 'account/rateLimits/read': {rateLimits: {primary: {usedPercent: 10}}}, 'thread/start': {thread: {id: 'thread-1', ephemeral: true}}, 'turn/start': {turn: {id: 'turn-1'}}};
  for await (const line of createInterface({input: process.stdin})) {
    const m = JSON.parse(line); if (m.id == null) continue; say({id: m.id, result: answers[m.method] || {}}); if (m.method !== 'turn/start') continue;
    fs.appendFileSync(process.env.FAKE_CODEX_LOG, JSON.stringify(m.params) + '\n');
    say({method: 'item/completed', params: {item: {type: 'imageGeneration', id: 'i', status: 'completed', result: png}}}); say({method: 'item/completed', params: {item: {type: 'agentMessage', text: 'A small square.'}}}); say({method: 'turn/completed', params: {turn: {id: 'turn-1', status: 'completed'}}});
  }
  process.exit(0);
}
