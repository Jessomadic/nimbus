// The free search of Lumos: links that can not be opened do not count, a second round, then the encyclopedia.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'integration', 'lumos-web-search');
const py = process.env.LUMOS_PYTHON || path.join(process.env.LOCALAPPDATA ?? '', 'Programs/Python/Python312/python.exe');
const run = code => { const r = spawnSync(py, ['-B', '-c', `import sys, json; sys.path.insert(0, sys.argv[1]); import server\n${code}`, dir], {encoding: 'utf8', windowsHide: true}); if (r.error?.code === 'ENOENT') return null; assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout); };
test('hidden links, a second round and the encyclopedia', t => {
  const r = run(`
GOOD = {"title": "a", "href": "https://a.example/", "body": "b"}; HIDDEN = {"title": "h", "href": "/go/v1/x", "body": "b"}; out = {}; asked = []
def engine(q, n, backend):
    asked.append(backend); return [HIDDEN, GOOD] if len(asked) == 3 else [HIDDEN]
out["third"] = server.search("q", 5, engine, 0, lambda q, n: 1 / 0); out["asked"] = len(asked)
asked.clear(); late = lambda q, n, b: (asked.append(b), [GOOD] if len(asked) > len(server.BACKENDS) else [])[1]; out["second"] = len(server.search("q", 5, late, 0, lambda q, n: 1 / 0))
def broken(q, n, b): raise Exception("No results found.")
out["last"] = server.search("q", 5, broken, 0, lambda q, n: [{"title": "w", "url": "https://en.wikipedia.org/wiki/W", "snippet": ""}])[0]["title"]
try: server.search("q", 5, broken, 0, lambda q, n: [])
except RuntimeError as e: out["none"] = str(e)
print(json.dumps(out))`); if (!r) return t.skip('no Python here');
  assert.deepEqual(r.third.map(x => x.url), ['https://a.example/']); assert.equal(r.asked, 3); assert.equal(r.second, 1); assert.equal(r.last, 'w'); assert.match(r.none, /No results from any engine/);
});
