// The owner's rule of 2026-12-28: whatever is new has to be in the backup, so that a restore from scratch brings it back.
// Nobody has to remember it: every backup reads our own programs and skills, and names the places on this PC that they use
// and that a restore would neither copy back nor install again.
import fs from 'node:fs';
import path from 'node:path';
import { pathsIn } from './backup-inventory.mjs';

const w32 = path.win32, low = (p) => w32.normalize(p).replace(/\\$/, '').toLowerCase();
const inside = (p, folder) => { const a = low(p), b = low(folder); return a === b || a.startsWith(b + '\\'); };
const READ = /\.(m?js|cjs|ps1|psm1|py|cmd|bat|json|ya?ml|toml|ini|cfg)$/i, MAX = 400_000;
// Results, tests, other people's packages and old states say nothing about what is in use now.
const SKIP = /^(node_modules|\.git|\.venv|venv|site-packages|__pycache__|build|out|dist|qa|managed_components|archives?|artifacts|receipts|backups?|notes|steps|tests?|dev|trials?|fixtures|logs?|output|updates|references?|runs|assessments|cache)$/i;
const PLACES = ['LOCALAPPDATA', 'APPDATA', 'USERPROFILE', 'ProgramFiles', 'ProgramData', 'HOME'];

// Paths written with a variable: %LOCALAPPDATA%\x, $env:LOCALAPPDATA\x, "$HOME\x", join(process.env.LOCALAPPDATA, 'x', 'y'), os.environ["LOCALAPPDATA"], "x".
export function variablePaths(text, env) {
  const out = [], value = (name) => { const k = PLACES.find((p) => p.toLowerCase() === name.toLowerCase()); return k ? env[k === 'HOME' ? 'USERPROFILE' : k] : null; };
  const add = (name, rest) => { const base = value(name); if (base && rest.length) out.push(w32.join(base, ...rest)); };
  for (const m of text.matchAll(/(?:%(\w+)%|\$env:(\w+)|\$\{env:(\w+)\}|\$(HOME)\b)[\\/]+([^"'`<>|*?;,\r\n%${}()[\]]+)/gi)) add(m[1] || m[2] || m[3] || m[4], [m[5].trim()]);
  for (const m of text.matchAll(/(?:process\.env\.(\w+)|environ(?:\.get\()?\[?["'](\w+)["']\]?\)?|\$env:(\w+)|\$(HOME)\b|(?:os\.)?(homedir)\(\))(?:\s*\|\|\s*(?:''|""))?\)?\s*[,+]?\s*((?:["'][^"'\r\n]+["']\s*,?\s*)+)/gi)) {
    add(m[5] ? 'HOME' : m[1] || m[2] || m[3] || m[4], [...m[6].matchAll(/["']([^"']+)["']/g)].map((x) => x[1].replace(/^[\\/]+/, '')).filter((x) => !/[*?<>|:%$]/.test(x)));
  }
  // Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'x', and environ.get("LOCALAPPDATA") or expanduser("~"), "x".
  const FOLDERS = { localapplicationdata: 'LOCALAPPDATA', applicationdata: 'APPDATA', userprofile: 'USERPROFILE', programfiles: 'ProgramFiles', commonapplicationdata: 'ProgramData' };
  for (const m of text.matchAll(/GetFolderPath\(["']?(\w+)["']?\)\)?\s*,?\s*["']([^"'*?<>|:%$]+)["']/gi)) if (FOLDERS[m[1].toLowerCase()]) add(FOLDERS[m[1].toLowerCase()], [m[2].replace(/^[\\/]+/, '')]);
  for (const m of text.matchAll(/environ\.get\(["'](\w+)["']\)\s*or\s*[\w.]+\([^()]*\)\s*,\s*["']([^"'*?<>|:%$]+)["']/gi)) add(m[1], [m[2]]);
  return out;
}
// Not "restore": it names places on the new computer.
export const ownRoots = (nimbus) => ['runtime', 'bin', 'scripts', 'data/skills', 'data/host-tools', 'data/tools', 'data/lumos/connectors', 'data/voice', 'data/projects'].map((n) => w32.join(nimbus, n));

// covered: folders of the backup and what a restore installs or fetches again. known: places the owner decided about.
export function findGaps({ roots, covered, leftOut = [], known = [], env = process.env, exists = (p) => { try { fs.lstatSync(p); return true; } catch { return false; } }, real = (p) => { try { return fs.realpathSync.native(p); } catch { return p; } } }) {
  const found = new Map(), windows = env.SystemRoot || 'C:\\Windows';
  const look = (text, file) => { for (const p of [...pathsIn(text), ...variablePaths(text, env)]) { const k = low(p); if (found.has(k)) { found.get(k).files.add(file); continue; } if (/^[a-z]:\\/.test(k)) found.set(k, { path: w32.normalize(p), files: new Set([file]) }); } };
  const walk = (dir) => {
    let list; try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of list) {
      const p = path.join(dir, e.name); if (e.isSymbolicLink()) continue;
      // A copy of a whole repository, for example a second checkout, is read where it is in use.
      if (e.isDirectory()) { if (!SKIP.test(e.name) && !leftOut.some((l) => inside(p, l)) && !(dir !== roots[0] && fs.existsSync(path.join(p, '.git')) && fs.existsSync(path.join(p, 'server.js')))) walk(p); continue; }
      // The start files of a Python environment keep the place where it was made first.
      if (!READ.test(e.name) || /^(activate|deactivate)\b/i.test(e.name)) continue;
      try { if (fs.statSync(p).size <= MAX) look(fs.readFileSync(p, 'utf8'), p); } catch { /* gone in the meantime */ }
    }
  };
  roots.forEach(walk);
  const gaps = [];
  for (const { path: p, files } of found.values()) {
    // The folder of all programs or of a whole account belongs to nobody.
    if (inside(p, windows) || [...PLACES.map((n) => env[n]).filter(Boolean), env['ProgramFiles(x86)'], w32.join(env.LOCALAPPDATA || 'C:\\', 'Programs'), env.TEMP].filter(Boolean).some((g) => inside(g, p)) || (env.TEMP && inside(p, env.TEMP)) || /^[a-z]:\\?$/i.test(p)) continue;
    // Covered, unless it lies in a part that is left out of the covered folder and is not covered by itself.
    const fine = (x) => known.some((k) => inside(x, k)) || covered.some((c) => (inside(x, c) || inside(c, x)) && !leftOut.some((l) => inside(x, l) && inside(l, c)));
    if (fine(p) || !exists(p) || fine(real(p))) continue;
    gaps.push({ path: p, from: [...files].sort()[0] });
  }
  // One entry per thing: a folder stands for what lies in it.
  return gaps.sort((a, b) => a.path.length - b.path.length).filter((g, i, all) => !all.slice(0, i).some((o) => inside(g.path, o.path))).sort((a, b) => a.path.localeCompare(b.path));
}
