# Sets up on a new model server what Nimbus had on Jesse-server: start scripts, keys, Windows tasks, Lumos's voice, Python environments, models and Unsloth.
# Run it on the new server as administrator, signed in as the user who will run the models. It needs this folder, the backup beside it, the recovery key and the internet.
param(
  [string]$KeyFile,        # file with the recovery key; without it the key is asked for
  [string]$Store,          # folder that holds "repo"; without it the folder above this one
  [string]$Backup,         # name of a backup; without it the newest one that has a copy of the server
  [string]$Copy,           # a copy of the server that is already unpacked, instead of the backup
  [switch]$NoModels, [switch]$NoUnsloth, [switch]$NoStart
)
$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'; [Net.ServicePointManager]::SecurityProtocol = 'Tls12'
$log = Join-Path $env:SystemDrive 'Nimbus-Restore-Server.log'
function Say([string]$text, [string]$color = 'Gray') { Write-Host $text -ForegroundColor $color; try { Add-Content -LiteralPath $log -Encoding UTF8 -Value ('{0:HH:mm:ss} {1}' -f (Get-Date), $text) } catch { } }
function Step([string]$text) { Say ''; Say ('== ' + $text) 'Cyan' }
$problems = New-Object Collections.Generic.List[string]
function Attempt([string]$what, [scriptblock]$work) { try { & $work } catch { $problems.Add("${what}: $($_.Exception.Message)"); Say "   ! ${what}: $($_.Exception.Message)" 'Yellow' } }
. (Join-Path $PSScriptRoot 'Install-Programs.ps1')
try {
  $me = [Security.Principal.WindowsIdentity]::GetCurrent()
  if (-not (New-Object Security.Principal.WindowsPrincipal $me).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Start this as administrator: the Windows tasks need it.' }
  $base = Join-Path $env:LOCALAPPDATA 'Nimbus'
  if (Get-ScheduledTask -TaskName 'Nimbus - *' -ErrorAction SilentlyContinue) { throw 'This computer already has tasks of Nimbus. Nothing was changed.' }
  $work = Join-Path $env:TEMP ('nimbus-server-' + [Guid]::NewGuid().ToString('N').Substring(0, 8)); New-Item -ItemType Directory -Path $work | Out-Null

  if (-not $Copy) {
    Step 'Taking the copy of the server out of the backup'
    if (-not $Store) { $Store = Split-Path -Parent $PSScriptRoot }; $repo = Join-Path $Store 'repo'; if (-not (Test-Path -LiteralPath (Join-Path $repo 'config'))) { throw "No backup was found in $Store" }
    if ($KeyFile) { $key = (Get-Content -LiteralPath $KeyFile -Raw).Trim() } else { $key = (New-Object Net.NetworkCredential('', (Read-Host 'Recovery key' -AsSecureString))).Password.Trim() }
    $env:RESTIC_PASSWORD = $key; $env:RESTIC_REPOSITORY = $repo; $env:RESTIC_CACHE_DIR = Join-Path $work 'cache'; $restic = Join-Path $PSScriptRoot 'restic.exe'
    $old = $ErrorActionPreference; $ErrorActionPreference = 'Continue'; $all = (& $restic snapshots --json --no-lock --tag files 2>$null) -join "`n"; $code = $LASTEXITCODE; $ErrorActionPreference = $old
    if ($code -eq 12) { throw 'The recovery key does not fit this backup.' }; if ($code -ne 0) { throw "The backup could not be read (restic code $code)." }
    foreach ($s in ($all | ConvertFrom-Json | Sort-Object time -Descending)) {
      $run = "$(@($s.tags | Where-Object { $_ -like 'run-*' })[0])".Substring(4); if ($Backup -and $run -ne $Backup) { continue }
      $from = @($s.paths | ForEach-Object { '/' + $_.Substring(0, 1).ToUpper() + '/' + $_.Substring(3).Replace('\', '/') + '/data/server-copy' })
      foreach ($f in $from) { $to = Join-Path $work 'copy'; $ErrorActionPreference = 'Continue'; & $restic restore --no-lock "$($s.id):$f" --target $to --exclude-xattr '*' 2>&1 | Out-Null; $ErrorActionPreference = 'Stop'; if (Test-Path -LiteralPath (Join-Path $to 'server.json')) { $Copy = $to; Say "   From the backup $run"; break } }
      if ($Copy) { break }
    }
    $env:RESTIC_PASSWORD = $null; $key = $null; if (-not $Copy) { throw 'No backup holds a copy of the server.' }
  }
  $info = Get-Content -LiteralPath (Join-Path $Copy 'server.json') -Raw -Encoding UTF8 | ConvertFrom-Json; Say "   Copy of $($info.computer) from $($info.at)"

  Step 'Own files'
  New-Item -ItemType Directory -Force -Path $base | Out-Null
  & icacls.exe $base /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' "*$($me.User.Value):(OI)(CI)F" /Q | Out-Null
  $null = Invoke-Logged (Join-Path $env:SystemRoot 'System32\robocopy.exe') @((Join-Path $Copy 'files'), $base, '/E', '/NFL', '/NDL', '/NP', '/NJH'); if ($LASTEXITCODE -ge 8) { throw 'The files could not be copied.' }
  Say "   $(@(Get-ChildItem -LiteralPath $base -Recurse -File).Count) files"

  Step 'Python environments'
  $uv = Join-Path $HOME '.local\bin\uv.exe'
  Attempt 'uv' { $want = ("$($info.tools.uv)" -replace '^uv (\d+\.\d+\.\d+).*', '$1'); if (-not (Test-Path -LiteralPath $uv)) {
    $a = (Invoke-RestMethod "https://api.github.com/repos/astral-sh/uv/releases/tags/$want" -UseBasicParsing).assets | Where-Object name -eq 'uv-x86_64-pc-windows-msvc.zip'
    $file = Save-Program ([pscustomobject]@{ name = 'uv'; url = $a.browser_download_url; sha256 = "$($a.digest)" -replace '^sha256:', ''; kind = 'zip' }); New-Item -ItemType Directory -Force -Path (Split-Path -Parent $uv) | Out-Null; Expand-Archive -LiteralPath $file -DestinationPath (Split-Path -Parent $uv) -Force }; Say "   uv $want" }
  # Some packages come straight from a commit on GitHub.
  if ((Get-Content -Path (Join-Path $Copy 'python\*.txt')) -match 'git\+' -and -not (Get-Command git.exe -ErrorAction SilentlyContinue)) { Attempt 'Git' {
    $a = (Invoke-RestMethod 'https://api.github.com/repos/git-for-windows/git/releases/latest' -UseBasicParsing).assets | Where-Object name -match '^Git-[\d.]+-64-bit\.exe$' | Select-Object -First 1
    $file = Save-Program ([pscustomobject]@{ name = 'Git'; url = $a.browser_download_url; sha256 = "$($a.digest)" -replace '^sha256:', ''; kind = 'exe' }); Say '   Installing Git'; $c = (Start-Process $file -ArgumentList '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/NOCANCEL', '/SP-' -Wait -PassThru).ExitCode; if ($c -ne 0) { throw "its installer ended with code $c" }; $env:Path += ";$env:ProgramFiles\Git\cmd" } }
  $env:UV_NO_PROGRESS = '1'
  foreach ($e in $info.pythonEnvironments) { Attempt "Python environment $($e.folder)" {
    $dir = Join-Path $base $e.folder; $py = Join-Path $dir 'Scripts\python.exe'; $list = Join-Path $Copy $e.list; $version = "$($e.config | Where-Object { $_ -match '^version_info' })" -replace '.*=\s*', ''
    Say "   $($e.folder): Python $version, $($e.count) packages"; if (-not (Test-Path -LiteralPath $py)) { if ((Invoke-Logged $uv @('venv', '--python', $version, $dir)) -ne 0) { throw 'it could not be made' } }
    # The build of PyTorch for the graphics card has an address of its own.
    $more = @('--find-links', 'https://k2-fsa.github.io/icefall/piper_phonemize.html'); $cuda = [regex]::Match((Get-Content -LiteralPath $list -Raw), '\+(cu\d+)').Groups[1].Value; if ($cuda) { $more += @('--extra-index-url', "https://download.pytorch.org/whl/$cuda", '--index-strategy', 'unsafe-best-match') }
    if ((Invoke-Watched $uv (@('pip', 'install', '--python', $py, '--no-deps') + $more + @('-r', $list))) -ne 0) { throw 'its packages could not be installed' }
    $have = @(& $uv pip freeze --python $py 2>$null).Count; if ($have -lt $e.count) { throw "it has $have of $($e.count) packages" } } }

  if (-not $NoModels) {
    Step 'Models'
    $hub = Join-Path $HOME '.cache\huggingface\hub'; $lists = @()
    foreach ($m in $info.huggingFace) { Attempt "Model $($m.repo)" {
      $dir = Join-Path $hub ('models--' + $m.repo.Replace('/', '--')); $all = Invoke-RestMethod "https://huggingface.co/api/models/$($m.repo)/tree/$($m.revision)?recursive=true" -UseBasicParsing
      $files = @(foreach ($n in $m.files) { $n = $n.Replace('\', '/'); $f = $all | Where-Object path -eq $n; if (-not $f) { throw "$n is not offered any more" }; [pscustomobject]@{ url = "https://huggingface.co/$($m.repo)/resolve/$($m.revision)/$n"; sha256 = "$($f.lfs.oid)"; bytes = $f.size; to = (Join-Path $dir "snapshots\$($m.revision)\$n") } })
      New-Item -ItemType Directory -Force -Path (Join-Path $dir 'refs') | Out-Null; [IO.File]::WriteAllText((Join-Path $dir 'refs\main'), $m.revision); $script:lists += [pscustomobject]@{ name = $m.repo; kind = 'files'; files = $files } } }
    $sources = Get-Content -LiteralPath (Join-Path $Copy 'model-sources.json') -Raw | ConvertFrom-Json
    foreach ($f in $info.modelFiles) { if ($f.file -notmatch '\.gguf$') { continue }; $s = $sources | Where-Object file -eq $f.file; if (-not $s) { $problems.Add("Nobody noted where $($f.file) came from"); continue }; $lists += [pscustomobject]@{ name = (Split-Path -Leaf $f.file); kind = 'files'; files = @([pscustomobject]@{ url = $s.url; sha256 = $s.sha256; bytes = $f.bytes; to = (Join-Path $HOME $f.file) }) } }
    foreach ($x in @(Install-Files $lists)) { $problems.Add($x) }
  }
  if (-not $NoUnsloth) { Step 'Unsloth'; Attempt 'Unsloth' { $env:UNSLOTH_SKIP_AUTOSTART = '1'; if ((Invoke-Watched 'powershell.exe' @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $base 'UnslothSetup\install.ps1'))) -ne 0) { throw 'its installer failed' }; Say '   Installed, in the version that its maker offers now' } }

  Step 'Windows tasks and the way in for Nimbus'
  foreach ($t in Get-ChildItem -LiteralPath (Join-Path $Copy 'tasks') -Filter *.xml) { Attempt "Task $($t.BaseName)" {
    $xml = [regex]::Replace((Get-Content -LiteralPath $t.FullName -Raw -Encoding UTF8), '<UserId>(?!S-1-5-(18|19|20)<)[^<]*</UserId>', "<UserId>$($me.User.Value)</UserId>").Replace([string]$info.home, $HOME); Register-ScheduledTask -TaskName $t.BaseName -Xml $xml -Force | Out-Null; Say "   $($t.BaseName)" } }
  $pub = Join-Path $Copy 'nimbus-pc.pub'
  if (Test-Path -LiteralPath $pub) { Attempt 'Remote access (OpenSSH)' {
    if (-not (Get-Service sshd -ErrorAction SilentlyContinue)) { Add-WindowsCapability -Online -Name 'OpenSSH.Server~~~~0.0.1.0' | Out-Null }; Set-Service sshd -StartupType Automatic; Start-Service sshd
    $keys = Join-Path $env:ProgramData 'ssh\administrators_authorized_keys'; $line = (Get-Content -LiteralPath $pub -Raw).Trim(); if (-not ((Test-Path -LiteralPath $keys) -and (Get-Content -LiteralPath $keys) -contains $line)) { Add-Content -LiteralPath $keys -Value $line -Encoding ascii }
    & icacls.exe $keys /inheritance:r /grant '*S-1-5-18:F' '*S-1-5-32-544:F' /Q | Out-Null
    Say "   This server's fingerprint: $((& ssh-keygen.exe -lf (Join-Path $env:ProgramData 'ssh\ssh_host_ed25519_key.pub')) -split ' ' | Select-Object -Index 1)"; Say '   Nimbus only trusts the old server. The new fingerprint has to be entered in data\host-tools (three scripts) and in .ssh\known_hosts_jesse_server.' 'Yellow' } }
  if (-not $NoStart) { foreach ($n in 'Nimbus - Fast Coder', 'Nimbus - Speech') { Attempt "Start $n" { Start-ScheduledTask -TaskName $n } } }
  Say ''; if ($problems.Count) { Say "Finished, with $($problems.Count) points to look at:" 'Yellow'; $problems | ForEach-Object { Say "   - $_" 'Yellow' } } else { Say 'Finished. The server was set up again.' 'Green' }
  Say "Details: $log"; exit 0
} catch { Say ''; Say "Stopped: $($_.Exception.Message)" 'Red'; Say "Details: $log"; exit 1 } finally { $env:RESTIC_PASSWORD = $null }
