// Programs that a restore installs again from their makers instead of taking them out of the backup.
// A program is only left out of the backup when exactly this version can be downloaded. Everything else is saved
// as before, and so is every file beside a program that does not belong to it.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';

const has = (p) => { try { fs.statSync(p); return true; } catch { return false; } };
const names = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; } };
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const run = (exe, args) => new Promise((resolve, reject) => execFile(exe, args, { windowsHide: true, maxBuffer: 64 << 20, timeout: 180_000 }, (error, out, err) => error ? reject(new Error(String(err || error.message).trim().split('\n').at(-1))) : resolve(out)));
async function sha256(file) { const h = createHash('sha256'); for await (const part of fs.createReadStream(file)) h.update(part); return h.digest('hex'); }

class Gone extends Error {}
function web(ask) {
  const get = async (url, options = {}) => {
    const r = await ask(url, { redirect: 'follow', signal: AbortSignal.timeout(30_000), ...options });
    if (r.status === 404 || r.status === 410) throw new Gone('it is not offered any more');
    if (!r.ok) throw new Error(`${new URL(url).host} answered ${r.status}`);
    return r;
  };
  return {
    json: async (url) => (await get(url)).json(), text: async (url) => (await get(url)).text(),
    size: async (url) => Number((await get(url, { method: 'HEAD' })).headers.get('content-length')) || 0,
    // GitHub publishes the checksum of every newer file.
    async github(repo, tag, name) {
      const found = (await (await get(`https://api.github.com/repos/${repo}/releases/tags/${tag}`)).json()).assets?.find((a) => a.name === name);
      if (!found) throw new Gone('it is not offered any more');
      return { url: found.browser_download_url, bytes: found.size, sha256: String(found.digest ?? '').replace(/^sha256:/, '') };
    },
  };
}

// One entry per program. exe: the file that proves the version and is compared after the installation.
// parts: what belongs to the program and nothing else; only these are left out.
function recipes({ home, programFiles, programFilesX86, systemDrive }) {
  const local = path.join(home, 'AppData', 'Local'), codex = path.join(home, '.codex'), releases = path.join(codex, 'packages', 'standalone', 'releases');
  const under = (dir, list) => list.map((n) => path.join(dir, n));
  const node = path.join(programFiles, 'nodejs'), git = path.join(programFiles, 'Git'), gh = path.join(programFiles, 'GitHub CLI');
  const ffmpeg = path.join(systemDrive + '\\', 'FFMPEG'), cloud = path.join(programFilesX86, 'cloudflared'), python = path.join(local, 'Programs', 'Python', 'Python312');
  const codexDir = names(releases).filter((e) => e.isDirectory() && /^\d+\.\d+\.\d+-x86_64-pc-windows-msvc$/.test(e.name)).map((e) => e.name);
  const claude = path.join(home, '.local', 'bin', 'claude.exe');
  return [
    { name: 'Node', exe: path.join(node, 'node.exe'), version: /v(\d+\.\d+\.\d+)/, kind: 'msi', target: node,
      parts: under(node, ['node.exe', 'node_modules', 'install_tools.bat', 'nodevars.bat', 'npm', 'npm.cmd', 'npm.ps1', 'npx', 'npx.cmd', 'npx.ps1', 'corepack', 'corepack.cmd', 'corepack.ps1']),
      async find(v, w) { const file = `node-v${v}-x64.msi`, base = `https://nodejs.org/dist/v${v}/`, line = (await w.text(base + 'SHASUMS256.txt')).split('\n').find((l) => l.trim().endsWith('  ' + file)); if (!line) throw new Gone('it is not offered any more'); return { url: base + file, sha256: line.trim().split(/\s+/)[0], bytes: await w.size(base + file) }; } },
    { name: 'Git', exe: path.join(git, 'cmd', 'git.exe'), version: /version (\d+\.\d+\.\d+)\.windows\.(\d+)/, kind: 'exe', target: git, args: ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/NOCANCEL', '/SP-'],
      // etc holds the settings of Git and stays in the backup.
      parts: under(git, ['bin', 'cmd', 'dev', 'ucrt64', 'mingw64', 'usr', 'git-bash.exe', 'git-cmd.exe', 'LICENSE.txt', 'ReleaseNotes.html']),
      find: (v, w, m) => w.github('git-for-windows/git', `v${m[1]}.windows.${m[2]}`, `Git-${m[1]}${m[2] === '1' ? '' : '.' + m[2]}-64-bit.exe`) },
    { name: 'GitHub CLI', exe: path.join(gh, 'gh.exe'), version: /version (\d+\.\d+\.\d+)/, kind: 'msi', target: gh, parts: [path.join(gh, 'gh.exe')],
      find: (v, w) => w.github('cli/cli', 'v' + v, `gh_${v}_windows_amd64.msi`) },
    { name: 'FFmpeg', exe: path.join(ffmpeg, 'bin', 'ffmpeg.exe'), ask: ['-version'], version: /version (\d+(?:\.\d+)+)-full_build-www\.gyan\.dev/, kind: 'zip', target: ffmpeg, parts: under(path.join(ffmpeg, 'bin'), ['ffmpeg.exe', 'ffplay.exe', 'ffprobe.exe']),
      find: (v, w) => w.github('GyanD/codexffmpeg', v, `ffmpeg-${v}-full_build.zip`) },
    { name: 'cloudflared', exe: path.join(cloud, 'cloudflared.exe'), version: /version (\d+\.\d+\.\d+)/, kind: 'file', target: cloud, copies: [path.join(cloud, 'cloudflared.exe')], parts: [path.join(cloud, 'cloudflared.exe')],
      find: (v, w) => w.github('cloudflare/cloudflared', v, 'cloudflared-windows-amd64.exe') },
    { name: 'Python', exe: path.join(python, 'python.exe'), version: /Python (3\.12\.\d+)$/m, kind: 'exe', target: python, signer: 'Python Software Foundation',
      args: ['/quiet', 'InstallAllUsers=0', 'PrependPath=0', 'Include_launcher=1', 'InstallLauncherAllUsers=0', 'TargetDir={target}'],
      parts: under(python, ['DLLs', 'Doc', 'include', 'Lib', 'libs', 'Scripts', 'tcl', 'share', 'python.exe', 'pythonw.exe', 'python3.dll', 'python312.dll', 'vcruntime140.dll', 'vcruntime140_1.dll', 'LICENSE.txt', 'NEWS.txt']),
      async find(v, w) { const url = `https://www.python.org/ftp/python/${v}/python-${v}-amd64.exe`; return { url, sha256: '', bytes: await w.size(url) }; } },
    { name: 'Claude', exe: claude, version: /^(\d+\.\d+\.\d+)/, kind: 'file', target: path.dirname(claude), copies: (v) => [path.join(home, '.local', 'share', 'claude', 'versions', v), claude], parts: [claude, path.join(home, '.local', 'share', 'claude', 'versions')],
      async find(v, w) { const base = `https://downloads.claude.ai/claude-code-releases/${v}/`, file = (await w.json(base + 'manifest.json')).platforms?.['win32-x64']; if (!file?.checksum) throw new Gone('it is not offered any more'); return { url: base + 'win32-x64/claude.exe', sha256: file.checksum, bytes: file.size }; } },
    // One version only: which of several is in use could not be told apart by a restore.
    ...(codexDir.length === 1 ? [{ name: 'ChatGPT program (Codex)', exe: path.join(releases, codexDir[0], 'bin', 'codex.exe'), version: /(\d+\.\d+\.\d+)$/m, kind: 'tar', target: path.join(releases, codexDir[0]),
      // The other two are copies that Codex and the ChatGPT app make again by themselves.
      parts: [releases, path.join(codex, '.sandbox-bin'), path.join(codex, 'plugins', '.plugin-appserver')],
      find: (v, w) => w.github('openai/codex', 'rust-v' + v, 'codex-package-x86_64-pc-windows-msvc.tar.gz') }] : []),
  ];
}

// Lists every Python package, and every file that no package owns.
const PY = `import importlib.metadata as m,os,json,sysconfig
sp=sysconfig.get_paths()['purelib'];sc=sysconfig.get_paths()['scripts'];lib=os.path.dirname(sp);n=lambda p:os.path.normcase(os.path.normpath(str(p)));own=set();out=[]
for d in m.distributions(path=[sp]):
    u=json.loads(d.read_text('direct_url.json') or '{}');files=list(d.files or [])
    out.append({'name':d.metadata['Name'],'version':d.version,'from':u.get('url','')})
    for f in files: own.add(n(d.locate_file(f)))
stray=[os.path.join(r,f) for r,_,fs in os.walk(sp) for f in fs if not f.endswith('.pyc') and '__pycache__' not in r and n(os.path.join(r,f)) not in own and os.path.relpath(os.path.join(r,f),sp)!='README.txt']
stray+=[os.path.join(sc,f) for f in os.listdir(sc) if os.path.isfile(os.path.join(sc,f)) and n(os.path.join(sc,f)) not in own]+[os.path.join(lib,f) for f in ('sitecustomize.py','usercustomize.py') if os.path.exists(os.path.join(lib,f))]
print(json.dumps({'packages':out,'stray':stray[:20]}))`;

async function pool(items, size, work) { const open = [...items]; await Promise.all(Array.from({ length: size }, async () => { while (open.length) await work(open.shift()); })); }

// Returns the programs a restore installs, and what the backup may therefore leave out.
export async function findPrograms({ home, nimbus, cacheFile, programFiles = process.env.ProgramFiles || 'C:\\Program Files', programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', systemDrive = process.env.SystemDrive || 'C:', ask = fetch, list = recipes }) {
  const w = web(ask), known = readJson(cacheFile) ?? {}, cache = {}, programs = [], leftOut = [], notes = [];
  // What was found once is asked for again only to see that it is still there. Without internet the last answer counts.
  const confirm = async (key, search, still) => {
    const old = known[key];
    if (old) { try { await still(old); } catch (e) { if (e instanceof Gone) throw e; } return (cache[key] = old); }
    return (cache[key] = await search());
  };
  await Promise.all(list({ home, programFiles, programFilesX86, systemDrive }).filter((r) => has(r.exe)).map(async (r) => {
    try {
      const m = r.version.exec((await run(r.exe, r.ask ?? ['--version'])).trim()); if (!m) throw new Error('its version is not a released one');
      const version = m[1], exeSha256 = await sha256(r.exe);
      const file = await confirm(`${r.name} ${m[0]}`, () => r.find(version, w, m), (old) => w.size(old.url));
      if (!file.sha256 && !r.signer && r.kind !== 'zip') throw new Error('its maker gives no checksum');
      programs.push({ name: r.name, version, kind: r.kind, stage: 'before', target: r.target, exe: r.exe, ask: r.ask ?? ['--version'], exeSha256, ...file, ...(r.args ? { args: r.args } : {}), ...(r.signer ? { signer: r.signer } : {}), ...(r.copies ? { copies: typeof r.copies === 'function' ? r.copies(version) : r.copies } : {}) });
      leftOut.push(...r.parts.filter(has));
    } catch (e) { notes.push(`${r.name} is saved in the backup, because ${e.message}`); }
  }));

  // Packages for Python: all of them can be had again, or Python stays in the backup as a whole.
  const python = programs.find((p) => p.name === 'Python');
  if (python) try {
    const { packages, stray } = JSON.parse(await run(python.exe, ['-I', '-c', PY]));
    if (stray.length) throw new Error(`files in it belong to no package, for example ${stray[0]}`);
    const own = packages.filter((p) => p.from), wanted = packages.filter((p) => !p.from).sort((a, b) => a.name.localeCompare(b.name));
    await pool(wanted, 12, ({ name, version }) => confirm(`pypi ${name} ${version}`, async () => { const files = (await w.json(`https://pypi.org/pypi/${encodeURIComponent(name)}/${encodeURIComponent(version)}/json`)).urls; if (!files?.length) throw new Gone(`${name} ${version} is not offered any more`); return 1; }, () => {}));
    if (own.some((p) => !/^file:/.test(p.from))) throw new Error(`${own.find((p) => !/^file:/.test(p.from)).name} came from another place`);
    if (own.length) notes.push('Python packages that are only links to a project folder, not installed again: ' + own.map((p) => p.name).join(', '));
    programs.push({ name: 'Python packages', version: String(wanted.length), kind: 'pip', stage: 'after', target: python.target, exe: python.exe, packages: wanted.map((p) => `${p.name}==${p.version}`) });
  } catch (e) {
    programs.splice(programs.indexOf(python), 1); for (let i = leftOut.length; i--;) if (leftOut[i].toLowerCase().startsWith(python.target.toLowerCase() + '\\')) leftOut.splice(i, 1);
    notes.push(`Python is saved in the backup, because ${e.message}`);
  }

  // Programs installed with npm for the whole account.
  const npm = path.join(home, 'AppData', 'Roaming', 'npm'), modules = path.join(npm, 'node_modules');
  if (programs.some((p) => p.name === 'Node') && has(modules)) try {
    const found = names(modules).filter((e) => !e.name.startsWith('.')).flatMap((e) => e.name.startsWith('@') ? names(path.join(modules, e.name)).map((x) => [e.name + '/' + x.name, x]) : [[e.name, e]]);
    const wanted = [];
    for (const [name, entry] of found) { const j = entry.isDirectory() ? readJson(path.join(modules, name, 'package.json')) : null; if (!j?.version) throw new Error(`${name} is not a normal package`); wanted.push(`${name}@${j.version}`); }
    await pool(wanted, 6, (id) => confirm('npm ' + id, async () => { const at = id.lastIndexOf('@'); await w.json(`https://registry.npmjs.org/${id.slice(0, at).replace('/', '%2F')}/${id.slice(at + 1)}`); return 1; }, () => {}));
    if (wanted.length) { programs.push({ name: 'npm programs', version: String(wanted.length), kind: 'npm', stage: 'after', target: npm, packages: wanted.sort() }); leftOut.push(modules); }
  } catch (e) { notes.push(`The npm programs are saved in the backup, because ${e.message}`); }

  // Test browsers: each Playwright knows which ones belong to it and fetches exactly those.
  const store = path.join(home, 'AppData', 'Local', 'ms-playwright'), done = new Set();
  for (const pack of [path.join(nimbus, 'node_modules', 'playwright-core'), ...(python ? [path.join(python.target, 'Lib', 'site-packages', 'playwright', 'driver', 'package')] : [])]) {
    const wanted = (readJson(path.join(pack, 'browsers.json'))?.browsers ?? []).map((b) => ({ name: b.name, folder: `${b.name.replaceAll('-', '_')}-${b.revision}` })).filter((b) => has(path.join(store, b.folder)));
    if (!wanted.length || !programs.some((p) => p.name === 'Node') || (pack.includes('site-packages') && !programs.some((p) => p.kind === 'pip'))) continue;
    programs.push({ name: 'Test browsers of ' + (pack.includes('site-packages') ? 'Python' : 'Nimbus'), version: readJson(path.join(pack, 'package.json'))?.version ?? '', kind: 'playwright', stage: 'after', target: store, cli: path.join(pack, 'cli.js'), browsers: wanted.map((b) => b.name).filter((n) => !['ffmpeg', 'winldd'].includes(n)), folders: wanted.map((b) => b.folder) });
    for (const b of wanted) if (!done.has(b.folder)) { done.add(b.folder); leftOut.push(path.join(store, b.folder)); }
  }
  if (cacheFile) { await fsp.mkdir(path.dirname(cacheFile), { recursive: true }); await fsp.writeFile(cacheFile, JSON.stringify(cache)); }
  const order = ['Node', 'Git', 'GitHub CLI', 'Python', 'FFmpeg', 'cloudflared', 'Claude'], rank = (p) => (order.indexOf(p.name) + 1) || 99;
  return { programs: programs.sort((a, b) => rank(a) - rank(b)), leftOut, notes: notes.sort() };
}
