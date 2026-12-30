// Backup inventory: which folders belong to Nimbus, what Windows holds, and
// what Nimbus uses that lies outside those folders. Read-only; never prints secrets.
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';

const w32 = path.win32;
const norm = p => {
  let s = String(p).replace(/\\/g,'/').replace(/\/+/g,'/');
  if (s.length>1) s = s.replace(/\/+$/,'');
  return s.replace(/\//g,'\\');
};
const key = p => norm(p).toLowerCase();
const inside = (p, base) => { const a=key(p), b=key(base); return a===b || a.startsWith(b+'\\'); };

// Step 1: pathsIn(text)
const STOP = new Set(['"','\'','<','>','|','*','?',';',',','`','$','%','{','}','[',']']);
const TRIM_END = new Set([' ','.',' ',',',';',':','/','\\']);
function pathsIn(text){
  const t = String(text).replace(/\\\\/g,'\\').replace(/&quot;/g,'"').replace(/&amp;/g,'&');
  const out = [], seen = new Set();
  const push = raw => {
    let s = raw;
    while (s.length && TRIM_END.has(s[s.length-1])) s = s.slice(0,-1);
    const k0 = key(s);
    if (seen.has(k0)) return;
    if (s.length < 4) return;
    seen.add(k0); out.push(norm(s));
  };
  const isPathStart = (str, k) => /^[A-Za-z]:[\\/]/.test(str.slice(k)) && (k===0 || !/[A-Za-z0-9]/.test(str[k-1]));
  let i = 0;
  while (i < t.length) {
    if (t[i] === '"') {
      const j = t.indexOf('"', i+1);
      const q = j < 0 ? '' : t.slice(i+1, j);
      // One path and nothing else: take it whole. Anything else is searched below, for example "--folder=C:\\x".
      if (/^[A-Za-z]:[\\/][^\r\n]*$/.test(q) && !/[^A-Za-z0-9][A-Za-z]:[\\/]/.test(q)) { push(q); i = j + 1; continue; }
      i++;
      continue;
    }
    if (/^[A-Za-z]:[\\/]/.test(t.slice(i)) && (i===0 || !/[A-Za-z0-9]/.test(t[i-1]))) {
      let j = i + 2;
      while (j < t.length && !STOP.has(t[j]) && t[j] !== '\n' && !(t[j]==='/' && t[j+1]==='/') && !(t[j]===' ' && (t[j+1]==='-' || t[j+1]==='/')) && !isPathStart(t, j)) j++;
      push(t.slice(i, j));
      i = j;
      continue;
    }
    i++;
  }
  return out;
}

// Step 2: defaultFolders / defaultLeftOut
function defaultFolders({home, nimbus, lumos, systemDrive = 'C:'}) {
  const S = systemDrive.replace(/\\+$/,'');
  const L = [
    ['nimbus', nimbus, true], ['lumos', lumos, true],
    ['node', S+'\\Program Files\\nodejs', true],
    ['python', home+'\\AppData\\Local\\Programs\\Python\\Python312', true],
    ['codex', home+'\\.codex', true], ['claude', home+'\\.claude', true],
    ['git', S+'\\Program Files\\Git', false],
    ['github-cli', S+'\\Program Files\\GitHub CLI', false],
    ['ffmpeg', S+'\\FFMPEG', false],
    ['cloudflared', S+'\\Program Files (x86)\\cloudflared', false],
    ['cloudflared-data', S+'\\ProgramData\\cloudflared', false],
    ['hermes-backend', S+'\\Program Files\\Lumos Hermes Backend', false],
    ['openai-app', home+'\\AppData\\Local\\Programs\\OpenAI', false],
    ['nimbus-desktop', home+'\\AppData\\Local\\Programs\\Nimbus', false],
    ['claude-json', home+'\\.claude.json', false],
    ['dot-local', home+'\\.local', false],
    ['ssh', home+'\\.ssh', false],
    ['gitconfig', home+'\\.gitconfig', false],
    ['github-cli-roaming', home+'\\AppData\\Roaming\\GitHub CLI', false],
    ['npm-roaming', home+'\\AppData\\Roaming\\npm', false],
    ['python-roaming', home+'\\AppData\\Roaming\\Python', false],
    ['ms-playwright', home+'\\AppData\\Local\\ms-playwright', false],
    ['hermes', home+'\\AppData\\Local\\hermes', false],
    ['unsloth', home+'\\.unsloth', false],
    ['nimbus-local', home+'\\AppData\\Local\\Nimbus', false],
    ['openhumanpilot', home+'\\AppData\\Local\\OpenHumanPilot', false],
    ['affirm-bridge', home+'\\AppData\\Local\\NimbusAffirmBridge', false],
  ];
  return L.map(([name,p,required]) => ({name, path: norm(p), required}));
}
function defaultLeftOut({home, nimbus}) {
  // The chats of ChatGPT/Codex with their pictures and lists. Nimbus does not use them; its sign-in and settings are saved.
  const codex = home+'\\.codex';
  let lists = [];
  try { lists = fs.readdirSync(codex).filter(n => /^(thread_history|state|logs)_\d+\.sqlite(-wal|-shm|-journal)?$/i.test(n)); } catch { /* no Codex on this PC */ }
  const chats = ['sessions','archived_sessions','history.jsonl','generated_images','codex-remote-attachments','attachments','visualizations','dictation-history'];
  return [
    ...[...chats, ...lists].map(n => codex+'\\'+n),
    nimbus+'\\data\\backups', nimbus+'\\data\\backup-stage', nimbus+'\\data\\backup-cache', nimbus+'\\data\\leftovers',
    home+'\\.unsloth\\cache', home+'\\.codex\\.tmp', home+'\\.codex\\tmp',
  ].map(norm);
}

// Step 3: collectReferences
const SEARCH_EXT = new Set(['.json','.ps1','.vbs','.cmd','.bat','.cfg','.yaml','.yml','.toml','.ini']);
const MAX_FILE = 1024*1024;
function exists(p){ try { fs.statSync(p); return true; } catch { return false; } }
function readText(p){
  try {
    const st = fs.statSync(p);
    if (!st.isFile() || st.size >= MAX_FILE) return null;
    return fs.readFileSync(p,'utf8');
  } catch { return null; }
}
function collectReferences({configFile, dbFile, windows = {}, depth = 3}) {
  const refs = [], seen = new Set();
  const add = (p, from, mustExist) => {
    if (!p || typeof p !== 'string') return;
    let s = p.trim();
    if (!/^[A-Za-z]:[\\/]/.test(s)) return;
    if (mustExist && !exists(s)) return;
    const k = key(s);
    const hit = refs.find(r => key(r.path) === k);
    if (hit) { if (!hit.from.includes(from)) hit.from.push(from); return; }
    seen.add(k);
    refs.push({path: norm(s), from: [from]});
  };
  let cfg = readFileOrNull(configFile);
  // The backup's own settings name folders to leave out; those are not something Nimbus uses.
  try { const { backup, ...used } = JSON.parse(cfg); cfg = JSON.stringify(used); } catch { /* no JSON: search all of it */ }
  if (cfg !== null) for (const p of pathsIn(cfg)) add(p, 'settings file', false);
  for (const task of windows.tasks || []) {
    const xml = String(task.xml || '');
    const execs = xml.match(/<Exec[^>]*>[\s\S]*?<\/Exec>/g) || [];
    for (const block of execs) {
      const inner = block.replace(/<\/?Exec[^>]*>/g, '\n');
      for (const p of pathsIn(inner)) add(p, 'task ' + (task.name || '?'), false);
    }
  }
  for (const svc of windows.services || [])
    for (const p of pathsIn(String(svc.command || ''))) add(p, 'service ' + (svc.name || '?'), false);
  for (const run of windows.startup || [])
    for (const p of pathsIn(String(run.command || ''))) add(p, 'start at sign-in ' + (run.name || '?'), false);
  if (dbFile && exists(dbFile)) {
    let db;
    try {
      db = new DatabaseSync(dbFile, {readOnly: true, timeout: 5000});
      try {
        const keys = db.prepare("SELECT key FROM settings").all().map(r => r.key);
        for (const k of keys) {
          if (String(k).startsWith('backup_')) continue;
          const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(k);
          for (const p of pathsIn(String(row?.value ?? ''))) add(p, 'setting ' + k, true);
        }
        const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='plugins'").all();
        if (tables.length) {
          const rows = db.prepare('SELECT * FROM plugins').all();
          for (const row of rows) {
            const name = String(row.name ?? row.id ?? '?');
            for (const [col, val] of Object.entries(row)) {
              if (col === 'secrets') continue;
              for (const p of pathsIn(String(val ?? ''))) add(p, 'connector ' + name, true);
            }
          }
        }
      } finally { db.close(); }
    } catch (error) { throw new Error('The connectors and settings in the database could not be read: ' + error.message); }
  }
  // Follow each found path, at most depth levels.
  const queue = refs.map(r => ({path: r.path, level: 0}));
  while (queue.length) {
    const {path: fp, level} = queue.shift();
    let st;
    try { st = fs.statSync(fp); } catch { continue; }
    if (st.isDirectory()) continue;
    if (/python(?:w)?\.exe$/i.test(fp)) {
      const cfgPath = norm(w32.resolve(norm(fp), '..', '..', 'pyvenv.cfg'));
      const text = readText(cfgPath);
      if (text !== null) {
        for (const line of text.split(/\r?\n/)) {
          const mm = /^\s*home\s*=\s*(.+?)\s*$/.exec(line);
          if (mm) add(mm[1], 'pyvenv.cfg ' + cfgPath, true);
        }
        for (const p of pathsIn(text)) add(p, 'pyvenv.cfg ' + cfgPath, true);
      }
      continue;
    }
    if (level >= depth) continue;
    if (!SEARCH_EXT.has(w32.extname(fp).toLowerCase())) continue;
    const text = readText(fp);
    if (text === null) continue;
    for (const p of pathsIn(text)) {
      const before = refs.length;
      add(p, fp, true);
      if (refs.length > before) queue.push({path: norm(p), level: level + 1});
    }
  }
  return refs;
}
function readFileOrNull(p){ try { return exists(p) ? fs.readFileSync(p,'utf8') : null; } catch { return null; } }

// Step 4: findUncovered
function realPlace(p){
  try { return norm(fs.realpathSync.native(p)); } catch {
    try {
      if (exists(p)) return norm(w32.join(w32.dirname(norm(p)), w32.basename(norm(p))));
    } catch {}
    return null;
  }
}
function readable(p){
  try { const fd = fs.openSync(p, 'r'); fs.closeSync(fd); return true; }
  catch (e) { return e && (e.code === 'EACCES' || e.code === 'EPERM') ? false : true; }
}
function findUncovered({references, folders, leftOut = [], optional = [], windowsDir = 'C:\\Windows'}) {
  const uncovered = [], notNeeded = [], missing = [];
  const folderPlaces = folders.map(f => ({f, place: realPlace(f.path)})).filter(x => x.place);
  const requiredMissing = folders.filter(f => f.required && !exists(f.path)).map(f => norm(f.path));
  for (const ref of references) {
    const place = realPlace(ref.path);
    if (!place) { missing.push(ref); continue; }
    if (inside(place, windowsDir)) continue;
    if (leftOut.some(l => inside(place, l))) {
      uncovered.push({path: ref.path, from: ref.from, reason: 'left out on purpose'});
      continue;
    }
    const covered = folderPlaces.some(({place: fp}) => inside(place, fp) || inside(fp, place));
    if (covered) {
      let st = null;
      try { st = fs.statSync(ref.path); } catch {}
      if (st && st.isFile() && !readable(ref.path)) {
        uncovered.push({path: ref.path, from: ref.from, reason: 'may not be read by Nimbus'});
        continue;
      }
      continue;
    }
    uncovered.push({path: ref.path, from: ref.from, reason: 'not in the backup'});
  }
  const needed = [];
  for (const u of uncovered) {
    if (optional.some(o => inside(u.path, o))) notNeeded.push(u);
    else needed.push(u);
  }
  return {uncovered: needed, notNeeded, missing, requiredMissing};
}

// Step 5: findLinks and wholeSetup
function findLinks(paths){
  const found = [], seen = new Set();
  for (const start of paths) {
    let p;
    try { p = norm(start); } catch { continue; }
    if (!exists(p)) continue;
    const parts = [];
    let cur = p;
    while (cur && cur !== w32.dirname(cur)) { parts.unshift(cur); cur = w32.dirname(cur); }
    let target = null;
    for (const part of parts) {
      let st;
      try { st = fs.lstatSync(part); } catch { break; }
      if (st.isSymbolicLink()) { target = part; break; }
    }
    if (!target) continue;
    let real;
    try { real = norm(fs.realpathSync.native(target)); } catch { real = null; }
    const k = key(target);
    if (!seen.has(k)) { seen.add(k); found.push({path: target, target: real}); }
    // Look at the rest of the path below the target too.
    if (real) {
      const rest = p.slice(target.length);
      let below = real + rest;
      while (below && below !== w32.dirname(below)) {
        let st;
        try { st = fs.lstatSync(below); } catch { break; }
        if (st.isSymbolicLink()) {
          let r2;
          try { r2 = norm(fs.realpathSync.native(below)); } catch { r2 = null; }
          const k2 = key(below);
          if (!seen.has(k2)) { seen.add(k2); found.push({path: below, target: r2}); }
          break;
        }
        below = w32.dirname(below);
      }
    }
  }
  return found;
}
function wholeSetup({folders, leftOut, references}) {
  const places = [];
  const seen = new Set();
  // A whole folder of the list can be left out too; then it is not a starting point either.
  const kept = folders.filter(f => !(leftOut || []).some(l => inside(f.path, l)));
  for (const f of kept) {
    const rp = realPlace(f.path);
    if (!rp || !seen.has(key(rp))) { if (rp) { seen.add(key(rp)); places.push(rp); } }
  }
  const paths = places.filter(p => !places.some(q => q !== p && inside(p, q)));
  const links = findLinks([...kept.map(f => norm(f.path)), ...references.map(r => r.path)]);
  return {paths, exclude: (leftOut || []).map(norm), links};
}

// Step 6: readWindows
const FW_SCRIPT = `
$ErrorActionPreference='Stop'
$tasks = Get-ScheduledTask | Where-Object { $_.TaskPath -notlike '\\Microsoft\\*' } | ForEach-Object {
  @{ name=$_.TaskName; enabled=($_.State -ne 'Disabled'); xml=(Export-ScheduledTask -TaskName $_.TaskName -TaskPath $_.TaskPath) }
}
$svcs = Get-CimInstance Win32_Service | ForEach-Object {
  @{ name=$_.Name; display=$_.DisplayName; command=$_.PathName; account=$_.StartName; start=$_.StartMode }
}
$ports=@{}; Get-NetFirewallPortFilter -PolicyStore PersistentStore | ForEach-Object { $ports[$_.InstanceID]=$_ }
$programs=@{}; Get-NetFirewallApplicationFilter -PolicyStore PersistentStore | ForEach-Object { $programs[$_.InstanceID]=$_.Program }
$remotes=@{}; Get-NetFirewallAddressFilter -PolicyStore PersistentStore | ForEach-Object { $remotes[$_.InstanceID]=@($_.RemoteAddress) }
# Everything as text: without that, Inbound and Allow come out as numbers.
$rules = Get-NetFirewallRule -PolicyStore PersistentStore | ForEach-Object {
  $p=$ports[$_.InstanceID]
  @{ name=$_.DisplayName; enabled=("$($_.Enabled)" -eq 'True'); direction="$($_.Direction)"; action="$($_.Action)"; profile="$($_.Profile)"; protocol="$($p.Protocol)"; ports=@($p.LocalPort); program="$($programs[$_.InstanceID])"; remote=@($remotes[$_.InstanceID]) }
}
$startup = foreach ($k in 'HKCU','HKLM') {
  $run = Get-ItemProperty ($k + ':\\Software\\Microsoft\\Windows\\CurrentVersion\\Run') -ErrorAction SilentlyContinue
  if ($run) { $run.PSObject.Properties | Where-Object { $_.Name -notlike 'PS*' } | ForEach-Object { @{ hive=$k; name=$_.Name; command="$($_.Value)" } } }
}
$chromeHosts = Get-ChildItem 'HKCU:\\Software\\Google\\Chrome\\NativeMessagingHosts' -ErrorAction SilentlyContinue | ForEach-Object { @{ name=$_.PSChildName; file="$($_.GetValue(''))" } }
[pscustomobject]@{
  chromeHosts=@($chromeHosts)
  tasks=@($tasks); services=@($svcs); firewall=@($rules); startup=@($startup)
  scripts=@{ machine="$(Get-ExecutionPolicy -Scope LocalMachine)"; user="$(Get-ExecutionPolicy -Scope CurrentUser)" }
  longPaths=((Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\FileSystem').LongPathsEnabled -eq 1)
  userPath=[Environment]::GetEnvironmentVariable('Path','User')
  machinePath=[Environment]::GetEnvironmentVariable('Path','Machine')
} | ConvertTo-Json -Depth 6 -Compress
`;

function defaultRead(){
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile','-NonInteractive','-Command','-'], {windowsHide: true});
    let out = '', err = '';
    child.stdout.setEncoding('utf8'); child.stdout.on('data', c => { out += c; });
    child.stderr.setEncoding('utf8'); child.stderr.on('data', c => { err += c; });
    child.on('error', reject);
    child.on('close', code => {
      if (code !== 0 || !out.trim()) reject(new Error('Windows settings could not be read: ' + (err.trim() || 'empty output')));
      else resolve(out);
    });
    child.stdin.end('[Console]::OutputEncoding=[Text.Encoding]::UTF8;& {' + FW_SCRIPT + '}\n\n');
  });
}
function readWindows({match = /nimbus|hermes|lumos|openbubbles|cloudflared|cua-driver/i, read = defaultRead} = {}) {
  return Promise.resolve().then(read).then(text => {
    const raw = JSON.parse(text);
    const hit = s => match.test(String(s ?? ''));
    const tasks = (raw.tasks || []).filter(t => hit(t.name) || hit(t.xml));
    const services = (raw.services || []).filter(s => hit(s.name) || hit(s.display) || hit(s.command));
    const firewall = (raw.firewall || []).filter(r => hit(r.name) || hit(r.program) || /^Node\.js/i.test(String(r.name ?? '')));
    const startup = (raw.startup || []).filter(r => hit(r.name) || hit(r.command));
    // Programs that Chrome may talk to, for example the bridge for paying by text.
    const chromeHosts = (raw.chromeHosts || []).filter(r => hit(r.name));
    // scripts: a new Windows refuses to run PowerShell scripts, and Nimbus is started by one.
    return {tasks, services, firewall, startup, chromeHosts, scripts: raw.scripts ?? {}, longPaths: raw.longPaths === true, userPath: raw.userPath ?? '', machinePath: raw.machinePath ?? ''};
  });
}

export {pathsIn, defaultFolders, defaultLeftOut, collectReferences, findUncovered, findLinks, wholeSetup, readWindows};
