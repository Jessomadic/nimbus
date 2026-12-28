# Installs the programs that a backup names instead of holding them: exactly the versions of the old PC, from their makers.
# What is already there in the right version is left alone. Used by Restore-Nimbus.ps1; alone, for example for a test:
#   powershell -ExecutionPolicy Bypass -File Install-Programs.ps1 -ProgramList programs.json
param([string]$ProgramList, [string]$ProgramStage = 'before,after')
if (-not (Get-Command Say -ErrorAction SilentlyContinue)) {
  $ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'; $log = Join-Path $env:SystemDrive 'Nimbus-Restore.log'
  function Say([string]$text, [string]$color = 'Gray') { Write-Host $text -ForegroundColor $color; try { Add-Content -LiteralPath $log -Encoding UTF8 -Value ('{0:HH:mm:ss} {1}' -f (Get-Date), $text) } catch { } }
}
if (-not (Get-Command Get-Place -ErrorAction SilentlyContinue)) { function Get-Place([string]$p) { return $p } }
# A new folder every time, so nothing has to be cleared away first. No folder is ever deleted here, only single downloads.
$programFolder = Join-Path $env:TEMP ('nimbus-programs-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))

# Runs a program, keeps what it says in the log and returns its exit code. Its messages are no errors by themselves.
function Invoke-Logged([string]$exe, [string[]]$list) {
  $old = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  try { & $exe @list 2>&1 | ForEach-Object { try { Add-Content -LiteralPath $log -Encoding UTF8 -Value "      $_" } catch { } }; return $LASTEXITCODE } finally { $ErrorActionPreference = $old }
}
function Get-ProgramVersion($p) {
  $exe = Get-Place $p.exe; if (-not (Test-Path -LiteralPath $exe)) { return '' }
  $old = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  try { $ask = @($p.ask); return ((& $exe @ask 2>&1 | Select-Object -First 1) | Out-String).Trim() } catch { return '' } finally { $ErrorActionPreference = $old }
}
function Get-RuntimeVersion { return "$((Get-ItemProperty -Path 'HKLM:\SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64' -ErrorAction SilentlyContinue).Version)".TrimStart('v') }
function Test-ProgramThere($p) {
  if ($p.kind -eq 'files') { return -not @($p.files | Where-Object { $f = Get-Place $_.to; -not (Test-Path -LiteralPath $f) -or (Get-Item -LiteralPath $f).Length -ne $_.bytes }).Count }
  # Its maker offers only the newest one, and that fits as well.
  if ($p.newer) { $exe = Get-Place $p.exe; if (-not (Test-Path -LiteralPath $exe)) { return $false }; return [version](Get-Item -LiteralPath $exe).VersionInfo.ProductVersion -ge [version]"$(([version]$p.version).Major).0" }
  # A part of Windows that Python packages need. A newer one fits as well (learn.microsoft.com: latest-supported-vc-redist).
  # Microsoft offers only its current one, and the last part of the number can be a little lower than on the old PC.
  if ($p.kind -eq 'runtime') { $have = Get-RuntimeVersion; $want = [version]$p.version; return [bool]($have -and ([version]$have -ge [version]"$($want.Major).$($want.Minor)")) }
  return (Get-ProgramVersion $p) -match ('(^|[^\d.])' + [regex]::Escape($p.version) + '($|[^\d])')
}
function Get-Sum([string]$file) { return (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLower() }

function Save-Program($p) {
  $dir = Join-Path $programFolder ($p.name -replace '[^\w]', ''); New-Item -ItemType Directory -Force -Path $dir | Out-Null
  $file = Join-Path $dir ([IO.Path]::GetFileName(([Uri]$p.url).LocalPath))
  for ($try = 1; $true; $try++) {
    # Stops only when nothing arrives any more, never because it takes long.
    $code = Invoke-Logged (Join-Path $env:SystemRoot 'System32\curl.exe') @('--fail','--location','--silent','--show-error','--proto','=https','--proto-redir','=https','--connect-timeout','30','--speed-limit','1000','--speed-time','60','--output',$file,$p.url)
    # Code 1: not an address that may be used at all, so trying again is no help.
    if ($code -eq 0) { break }; if ($try -ge 4 -or $code -eq 1) { throw "it could not be downloaded from $(([Uri]$p.url).Host) (code $code)" }; Start-Sleep (5 * $try)
  }
  # Nothing is started before it is known to come from its maker.
  if ($p.sha256) { if ((Get-Sum $file) -ne $p.sha256) { throw 'the download does not have the expected checksum' } }
  elseif ($p.signer) { $sign = Get-AuthenticodeSignature -LiteralPath $file; if ($sign.Status -ne 'Valid' -or $sign.SignerCertificate.Subject -notlike "*O=$($p.signer)*") { throw "the download is not signed by $($p.signer)" } }
  elseif ($p.kind -ne 'zip') { throw 'the download cannot be checked' }
  return $file
}
function Install-Download($p, [string]$file) {
  $target = Get-Place $p.target; $code = 0
  if ($p.kind -eq 'msi') { $code = (Start-Process msiexec.exe -ArgumentList @('/i', "`"$file`"", '/qn', '/norestart') -Wait -PassThru).ExitCode }
  elseif ($p.kind -in 'exe', 'runtime') { $code = (Start-Process $file -ArgumentList @($p.args | ForEach-Object { $a = $_.Replace('{target}', $target); if ($a -match '^(\w+=)(.* .*)$') { $Matches[1] + '"' + $Matches[2] + '"' } else { $a } }) -Wait -PassThru).ExitCode }
  elseif ($p.kind -eq 'file') { foreach ($to in $p.copies) { $to = Get-Place $to; New-Item -ItemType Directory -Force -Path (Split-Path -Parent $to) | Out-Null; Copy-Item -LiteralPath $file -Destination $to -Force } }
  else {
    $open = Join-Path (Split-Path -Parent $file) 'open'; New-Item -ItemType Directory -Path $open | Out-Null
    $code = Invoke-Logged (Join-Path $env:SystemRoot 'System32\tar.exe') @('-xf', $file, '-C', $open); if ($code -ne 0) { throw "it could not be unpacked (code $code)" }
    # The archive may put everything into a folder of its own.
    $rest = $p.exe.Substring($p.target.Length).TrimStart('\'); $exe = Get-ChildItem -LiteralPath $open -Recurse -File -Filter (Split-Path -Leaf $rest) | Where-Object { $_.FullName.EndsWith('\' + $rest, [StringComparison]::OrdinalIgnoreCase) } | Select-Object -First 1
    if (-not $exe) { throw 'the download does not hold the program' }
    if (-not $p.sha256 -and (Get-Sum $exe.FullName) -ne $p.exeSha256) { throw 'the download is not the program of the old PC' }
    # Moved, not copied: the files leave the temporary folder on their own. Up to 7 means success for robocopy.
    $code = Invoke-Logged (Join-Path $env:SystemRoot 'System32\robocopy.exe') @($exe.FullName.Substring(0, $exe.FullName.Length - $rest.Length - 1), $target, '/E', '/MOVE', '/R:5', '/W:2', '/NFL', '/NDL', '/NP', '/NJH')
    if ($code -ge 8) { throw "its files could not be put in place (code $code)" }; $code = 0
  }
  # 3010: done, a restart is due later. 1638: a newer one is there already.
  if ($code -notin 0, 3010, 1638) { throw "its installer ended with code $code" }
}
# Everything is downloaded and checked before the first program is installed. Returns what went wrong.
function Install-Programs($list) {
  $wrong = @(); $ready = @()
  foreach ($p in $list) {
    try {
      if (Test-ProgramThere $p) { Say "   $($p.name) $($p.version) is already there"; continue }
      Say "   Downloading $($p.name) $($p.version) ($([math]::Round($p.bytes / 1MB)) MB)"; $ready += [pscustomobject]@{ program = $p; file = (Save-Program $p) }
    } catch { $wrong += "$($p.name): $($_.Exception.Message)"; Say "   ! $($p.name): $($_.Exception.Message)" 'Yellow' }
  }
  foreach ($r in $ready) {
    $p = $r.program
    try {
      Say "   Installing $($p.name) $($p.version)"; Install-Download $p $r.file
      if ($p.kind -eq 'runtime') { if (-not (Get-RuntimeVersion)) { throw 'it is not there after its installation' } } elseif (-not (Test-ProgramThere $p)) { throw "after the installation it reports '$(Get-ProgramVersion $p)' instead of $($p.version)" }
    } catch { $wrong += "$($p.name): $($_.Exception.Message)"; Say "   ! $($p.name): $($_.Exception.Message)" 'Yellow' }
    Remove-Item -LiteralPath $r.file -Force -ErrorAction SilentlyContinue
  }
  return $wrong
}
# Large files that belong to no program, for example the model of this PC. A download that broke off goes on where it stopped.
function Install-Files($list) {
  $wrong = @()
  foreach ($p in $list) {
    try {
      if (Test-ProgramThere $p) { Say "   $($p.name) is already there"; continue }
      foreach ($f in $p.files) {
        $to = Get-Place $f.to; if ((Test-Path -LiteralPath $to) -and (Get-Item -LiteralPath $to).Length -eq $f.bytes) { continue }
        Say "   Downloading $(Split-Path -Leaf $to) ($([math]::Round($f.bytes / 1GB, 1)) GB)"; New-Item -ItemType Directory -Force -Path (Split-Path -Parent $to) | Out-Null
        for ($try = 1; $true; $try++) {
          $code = Invoke-Logged (Join-Path $env:SystemRoot 'System32\curl.exe') @('--fail','--location','--silent','--show-error','--proto','=https','--proto-redir','=https','--connect-timeout','30','--speed-limit','1000','--speed-time','60','--continue-at','-','--output',"$to.part",$f.url)
          if ($code -eq 0) { break }; if ($try -ge 8) { throw "it could not be downloaded from $(([Uri]$f.url).Host) (code $code)" }; Start-Sleep (5 * $try)
        }
        # Small files have no published checksum; their size has to fit.
        if ($(if ($f.sha256) { (Get-Sum "$to.part") -ne $f.sha256 } else { (Get-Item -LiteralPath "$to.part").Length -ne $f.bytes })) { Remove-Item -LiteralPath "$to.part" -Force; throw 'the download does not have the expected checksum' }
        Move-Item -LiteralPath "$to.part" -Destination $to -Force
      }
    } catch { $wrong += "$($p.name): $($_.Exception.Message)"; Say "   ! $($p.name): $($_.Exception.Message)" 'Yellow' }
  }
  return $wrong
}
# Like Invoke-Logged, for steps that can take long. It stops one only when it is stuck: no output and no work done for 20 minutes.
function Invoke-Watched([string]$exe, [string[]]$list, [double]$QuietMinutes = 20) {
  $out = Join-Path $env:TEMP ('nimbus-step-' + [Guid]::NewGuid().ToString('N').Substring(0, 8)); $line = ($list | ForEach-Object { if ($_ -match '[\s"]') { '"' + $_.Replace('"', '\"') + '"' } else { $_ } }) -join ' '
  $run = Start-Process -FilePath $exe -ArgumentList $line -NoNewWindow -PassThru -RedirectStandardOutput "$out.txt" -RedirectStandardError "$out.err"; $null = $run.Handle
  $seen = ''; $since = Get-Date; $stuck = $false
  while (-not $run.WaitForExit(5000)) {
    $all = @(Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, KernelModeTime, UserModeTime); $ids = @($run.Id)
    do { $n = $ids.Count; $ids = @($ids + @($all | Where-Object { $ids -contains $_.ParentProcessId } | ForEach-Object { [int]$_.ProcessId }) | Select-Object -Unique) } while ($ids.Count -gt $n)
    # A program that only waits still uses a little time, so only every full 5 seconds of work count.
    $work = [math]::Floor((($all | Where-Object { $ids -contains $_.ProcessId } | ForEach-Object { $_.KernelModeTime + $_.UserModeTime } | Measure-Object -Sum).Sum) / 5e7)
    $now = "$work $((Get-Item -LiteralPath "$out.txt").Length) $((Get-Item -LiteralPath "$out.err").Length)"; if ($now -ne $seen) { $seen = $now; $since = Get-Date }
    if (((Get-Date) - $since).TotalMinutes -ge $QuietMinutes) { $stuck = $true; $null = Invoke-Logged (Join-Path $env:SystemRoot 'System32\taskkill.exe') @('/PID', "$($run.Id)", '/T', '/F'); break }
  }
  foreach ($x in "$out.txt", "$out.err") { try { Get-Content -LiteralPath $x -Encoding UTF8 | Where-Object { $_ -notmatch '% of [\d.]+ MiB' } | ForEach-Object { Add-Content -LiteralPath $log -Encoding UTF8 -Value "      $_" } } catch { } }
  if ($stuck) { throw "it did nothing for $QuietMinutes minutes and was stopped" }; return $run.ExitCode
}
# Packages and browsers come last: they need Python, Node and the restored folders.
function Install-Packages($list) {
  $wrong = @(); $node = Join-Path $env:ProgramFiles 'nodejs'
  # What was installed a moment ago, Git above all, is only in Windows' own search path and not yet in the one of this window.
  $env:Path = (@([Environment]::GetEnvironmentVariable('Path', 'Machine'), [Environment]::GetEnvironmentVariable('Path', 'User'), $env:Path, $node) | Where-Object { $_ } | ForEach-Object { $_.Trim(';') }) -join ';'
  foreach ($p in $list) {
    try {
      $target = Get-Place $p.target
      if ($p.kind -eq 'pip') {
        Say "   $($p.name): $($p.version)"; $file = Join-Path $env:TEMP 'nimbus-python-packages.txt'; [IO.File]::WriteAllLines($file, [string[]]$p.packages)
        # Exactly the old list, so nothing else may be chosen in its place.
        $code = Invoke-Watched (Get-Place $p.exe) @('-m','pip','install','--no-deps','--disable-pip-version-check','--no-warn-script-location','--progress-bar','off','--retries','10','-r',$file)
        Remove-Item -LiteralPath $file -Force; if ($code -ne 0) { throw "pip ended with code $code" }
      } elseif ($p.kind -eq 'npm') {
        Say "   $($p.name): $($p.packages -join ', ')"; New-Item -ItemType Directory -Force -Path $target | Out-Null
        $code = Invoke-Watched (Join-Path $node 'node.exe') (@((Join-Path $node 'node_modules\npm\bin\npm-cli.js'),'install','--global','--prefix',$target,'--no-audit','--no-fund','--loglevel','error') + @($p.packages))
        if ($code -ne 0) { throw "npm ended with code $code" }
      } elseif ($p.kind -eq 'playwright') {
        Say "   $($p.name): $($p.folders -join ', ')"; $cli = Get-Place $p.cli; if (-not (Test-Path -LiteralPath $cli)) { throw "$cli is missing" }
        # An older Playwright gets stuck with a newer Node. The one for Python brings the Node that fits it.
        $own = Join-Path (Split-Path -Parent (Split-Path -Parent $cli)) 'node.exe'; if (-not (Test-Path -LiteralPath $own)) { $own = Join-Path $node 'node.exe' }
        $env:PLAYWRIGHT_BROWSERS_PATH = $target; try { $code = Invoke-Watched $own (@($cli,'install') + @($p.browsers)) } finally { $env:PLAYWRIGHT_BROWSERS_PATH = $null }
        $miss = @($p.folders | Where-Object { -not (Test-Path -LiteralPath (Join-Path $target $_)) }); if ($code -ne 0 -or $miss) { throw "code $code, missing: $($miss -join ', ')" }
      } else { throw "unknown kind $($p.kind)" }
    } catch { $wrong += "$($p.name): $($_.Exception.Message)"; Say "   ! $($p.name): $($_.Exception.Message)" 'Yellow' }
  }
  return $wrong
}
if ($ProgramList) {
  $all = @((Get-Content -LiteralPath $ProgramList -Raw -Encoding UTF8 | ConvertFrom-Json).programs); $failed = @()
  if ($ProgramStage -match 'before') { $failed += @(Install-Programs @($all | Where-Object { $_.stage -eq 'before' })) }
  if ($ProgramStage -match 'after') { $failed += @(Install-Packages @($all | Where-Object { $_.stage -eq 'after' })) }
  if ($failed) { Say "Not installed: $($failed -join '; ')" 'Yellow'; exit 1 } else { Say 'All programs are there.' 'Green'; exit 0 }
}
