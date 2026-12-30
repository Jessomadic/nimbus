# Restores Nimbus one to one on a new PC. Uses only what Windows has, restic.exe beside this file, the backup, the recovery key and the internet for the programs.
param(
  [string]$Backup,                              # name of a backup; without it the newest one that can be restored
  [string]$KeyFile,                             # file with the recovery key; without it the key is asked for
  [switch]$OldPcIsOff,                          # answers the question about the old PC
  [string]$DriveFolder = 'C:\NimbusDrives',     # holds drives that this PC does not have
  [string]$Store,                               # folder that holds "repo"; without it the folder above this one
  [switch]$NoStart                              # restore and check, but start nothing
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
if (-not $Store) { $Store = Split-Path -Parent $PSScriptRoot }
$log = Join-Path $env:SystemDrive 'Nimbus-Restore.log'
function Say([string]$text, [string]$color = 'Gray') { Write-Host $text -ForegroundColor $color; try { Add-Content -LiteralPath $log -Encoding UTF8 -Value ('{0:HH:mm:ss} {1}' -f (Get-Date), $text) } catch { } }
function Step([string]$text) { Say ''; Say ('== ' + $text) 'Cyan' }

# --- Administrator rights: programs, services and tasks need them. The kit is copied first, because an elevated window may not see a network folder yet.
$me = [Security.Principal.WindowsIdentity]::GetCurrent()
if (-not (New-Object Security.Principal.WindowsPrincipal $me).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  $kit = Join-Path $env:TEMP 'nimbus-restore-kit'; if (Test-Path -LiteralPath $kit) { Remove-Item -LiteralPath $kit -Recurse -Force }
  Copy-Item -LiteralPath $PSScriptRoot -Destination $kit -Recurse
  $list = @('-NoProfile','-ExecutionPolicy','Bypass','-NoExit','-File',('"' + (Join-Path $kit 'Restore-Nimbus.ps1') + '"'),'-Store',('"' + $Store + '"'),'-DriveFolder',('"' + $DriveFolder + '"'))
  if ($Backup) { $list += @('-Backup',$Backup) }; if ($KeyFile) { $list += @('-KeyFile',('"' + $KeyFile + '"')) }; if ($OldPcIsOff) { $list += '-OldPcIsOff' }; if ($NoStart) { $list += '-NoStart' }
  Start-Process powershell.exe -Verb RunAs -ArgumentList $list | Out-Null; exit 0
}
$problems = New-Object Collections.Generic.List[string]
# Only for a PC without Nimbus: nothing is installed and nothing is replaced where Nimbus already is, whatever that PC is called.
# A restore that was interrupted may go on: it left a mark, and Windows does not know Nimbus yet.
function Test-NotFresh([string]$Database, [string]$Begun, [bool]$Installed) {
  if ($Installed) { return 'Nimbus is already on this PC. Use Restore in its own Backup page. Nothing was changed.' }
  if ((Test-Path -LiteralPath $Database) -and -not (Test-Path -LiteralPath $Begun)) { return "There is already a Nimbus with its own data in $(Split-Path -Parent (Split-Path -Parent $Database)). Rename that folder if you want to restore a backup instead. Nothing was changed." }
  return ''
}
# Which backup, when none is named: always the newest usable one. A complete but older one would lose everything since then without a word,
# and what a newer one misses is mostly missing in the older one too. Only when the newest one misses databases, sign-ins or files that could
# not be read, and there is a complete older one, it has to be decided: Ask is true then.
function Select-Run($Usable, $States, [string[]]$Problems) {
  $newest = @($Usable)[0]; $good = @($Usable | Where-Object { $States[$_] -eq 'good' })[0]
  $serious = @($Problems | Where-Object { $_ -and $_ -notlike 'Not in the backup:*' -and $_ -notlike 'The folder for restoring*' })
  return @{ Run = $newest; Good = $good; Complete = ($newest -and $newest -eq $good); Ask = [bool]($newest -and $good -and $newest -ne $good -and $serious.Count) }
}
function Attempt([string]$what, [scriptblock]$work) { try { & $work } catch { $problems.Add("${what}: $($_.Exception.Message)"); Say "   ! ${what}: $($_.Exception.Message)" 'Yellow' } }

try {
  Say 'Nimbus restore' 'White'
  $repo = Join-Path $Store 'repo'
  if (-not (Test-Path -LiteralPath $repo) -and $Store -match '^(\\\\[^\\]+\\[^\\]+)') {
    $share = $Matches[1]; $login = Get-Credential -Message "User name and password for $share"
    # Saved for this user, because Nimbus needs the same folder every night.
    New-SmbMapping -RemotePath $share -UserName $login.UserName -Password $login.GetNetworkCredential().Password -Persistent $true -SaveCredentials | Out-Null
  }
  if (-not (Test-Path -LiteralPath (Join-Path $repo 'config'))) { throw "No backup was found in $Store" }

  # --- The recovery key. It is only kept in this window's memory.
  if ($KeyFile) { $key = (Get-Content -LiteralPath $KeyFile -Raw).Trim() }
  else { $secret = Read-Host 'Recovery key' -AsSecureString; $key = (New-Object Net.NetworkCredential('', $secret)).Password.Trim() }
  $size = 0; try { $size = [Convert]::FromBase64String($key).Length } catch { }
  if ($size -ne 32) { throw 'This is not a Nimbus recovery key.' }
  $restic = Join-Path $PSScriptRoot 'restic.exe'
  $env:RESTIC_PASSWORD = $key; $env:RESTIC_REPOSITORY = $repo; $env:RESTIC_CACHE_DIR = Join-Path $env:TEMP 'nimbus-restore-cache'; $env:RESTIC_PROGRESS_FPS = '0.2'
  $utf8 = New-Object Text.UTF8Encoding $false; [Console]::OutputEncoding = $utf8
  function Read-Restic([string[]]$list) { $old = $ErrorActionPreference; $ErrorActionPreference = 'Continue'; $out = & $restic @list 2>$null; $code = $LASTEXITCODE; $ErrorActionPreference = $old
    if ($code -eq 12) { throw 'The recovery key does not fit this backup.' }; if ($code -ne 0) { throw "The backup could not be read (restic code $code)." }; return ($out -join "`n") }

  Step 'Choosing the backup'
  $all = (Read-Restic @('snapshots','--json','--no-lock')) | ConvertFrom-Json
  $runs = @{}
  foreach ($s in $all) { $run = @($s.tags | Where-Object { $_ -like 'run-*' })[0]; if (-not $run) { continue }; $run = $run.Substring(4); if (-not $runs[$run]) { $runs[$run] = @{ state = 'unfinished' } }
    foreach ($p in 'files','databases','sign-ins','info','result') { if ($s.tags -contains $p) { $runs[$run][$p] = $s.id; if ($p -eq 'files') { $runs[$run].bytes = $s.summary.total_bytes_processed }; if ($p -eq 'result') { $runs[$run].state = $(if ($s.tags -contains 'good') { 'good' } else { 'incomplete' }) } } } }
  $usable = $runs.Keys | Where-Object { $r = $runs[$_]; $r.files -and $r.databases -and $r.info -and $r.'sign-ins' -and $r.state -ne 'unfinished' } | Sort-Object -Descending
  if (-not $Backup -and @($usable).Count) {
    $newest = @($usable)[0]; $why = @(); $states = @{}; foreach ($x in $runs.Keys) { $states[$x] = $runs[$x].state }
    if ($states[$newest] -ne 'good' -and $runs[$newest].result) { try { $why = @(((Read-Restic @('dump','--no-lock',$runs[$newest].result,'/result.json')) | ConvertFrom-Json).problems) } catch { $why = @('What is missing could not be read') } }
    $choice = Select-Run -Usable $usable -States $states -Problems $why; $Backup = $choice.Run
    if (-not $choice.Complete) {
      Say "   The newest backup, $newest, is not complete:" 'Yellow'; foreach ($x in $why) { Say "   - $x" 'Yellow' }
      if ($choice.Good) { Say "   The newest complete one is $($choice.Good). Everything that is newer is only in $newest." 'Yellow' }
      # Nobody is there to answer when everything is given on the command line: then the newest one, and it is told at the end.
      if ($choice.Ask -and -not ($KeyFile -and $OldPcIsOff)) { if ((Read-Host "Press Enter for the newest one, or type OLD for $($choice.Good)") -ceq 'OLD') { $Backup = $choice.Good } }
      if ($Backup -eq $newest) { foreach ($x in $why) { $problems.Add("The backup itself: $x") } }
    }
  }
  if (-not $Backup -or $usable -notcontains $Backup) { throw 'There is no usable backup with this name.' }
  $run = $runs[$Backup]; $info = (Read-Restic @('dump','--no-lock',$run.info,'/info.json')) | ConvertFrom-Json
  if ($info.version -ne 1) { throw 'This backup has an unknown format.' }
  Say "   Backup $Backup ($($run.state)), $([math]::Round($run.bytes / 1GB)) GB, made on $($info.computer)"
  $begun = Join-Path $env:SystemDrive 'Nimbus-Restore.unfinished'
  $notFresh = Test-NotFresh -Database (Join-Path $info.setup.nimbus 'data\nimbus.db') -Begun $begun -Installed ([bool](Get-ScheduledTask -TaskName 'Nimbus' -ErrorAction SilentlyContinue))
  if ($notFresh) { throw $notFresh }
  if (-not $OldPcIsOff) { Say ''; Say "Two copies of Nimbus would both answer your messages and disturb each other's sign-ins." 'Yellow'
    if ((Read-Host "Type YES when $($info.computer) is switched off") -cne 'YES') { throw 'Stopped. Nothing was changed.' } }

  Set-Content -LiteralPath $begun -Value $Backup
  Step 'Preparing drives and folders'
  foreach ($letter in ($info.paths | ForEach-Object { $_.Substring(0,1).ToUpper() } | Sort-Object -Unique)) {
    if (Test-Path -LiteralPath "${letter}:\") { continue }
    $place = Join-Path $DriveFolder $letter; New-Item -ItemType Directory -Force -Path $place | Out-Null
    # Only this user, administrators and Windows itself may open it: it will hold sign-ins.
    & icacls.exe $DriveFolder /inheritance:r /grant '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' "*$($me.User.Value):(OI)(CI)F" /Q | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "The rights of $DriveFolder could not be set." }
    # A mapping for the whole computer, so that services see the drive too. It is there again after every start.
    New-ItemProperty -Path 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\DOS Devices' -Name "${letter}:" -Value "\??\$place" -PropertyType String -Force | Out-Null
    # Made by the SYSTEM account now, because only then do services and normal programs see the drive before the next start.
    $job = "NimbusRestoreDrive$letter"
    Register-ScheduledTask -TaskName $job -User 'SYSTEM' -RunLevel Highest -Force -Action (New-ScheduledTaskAction -Execute 'subst.exe' -Argument "${letter}: `"$place`"") | Out-Null
    try { Start-ScheduledTask -TaskName $job; for ($i = 0; $i -lt 40 -and -not (Test-Path -LiteralPath "${letter}:\"); $i++) { Start-Sleep -Milliseconds 500 } } finally { Unregister-ScheduledTask -TaskName $job -Confirm:$false }
    if (-not (Test-Path -LiteralPath "${letter}:\")) { throw "Drive ${letter}: could not be made." }
    Say "   Drive ${letter}: is kept in $place"
  }
  $disks = $info.paths | ForEach-Object { $l = $_.Substring(0,1).ToUpper(); if (Test-Path -LiteralPath (Join-Path $DriveFolder $l)) { $DriveFolder.Substring(0,1).ToUpper() } else { $l } } | Sort-Object -Unique
  $later = [double](($info.programs | Where-Object { $_.stage -eq 'last' } | ForEach-Object { $_.bytes } | Measure-Object -Sum).Sum)
  $free = ($disks | ForEach-Object { (New-Object IO.DriveInfo $_).AvailableFreeSpace } | Measure-Object -Sum).Sum
  if ($free -lt $run.bytes + $later + 20GB) { throw "Not enough free space: $([math]::Round(($run.bytes + $later) / 1GB) + 20) GB are needed." }
  if ($info.setup.home -ne $env:USERPROFILE -and -not (Test-Path -LiteralPath $info.setup.home)) {
    New-Item -ItemType Junction -Path $info.setup.home -Target $env:USERPROFILE | Out-Null; Say "   $($info.setup.home) leads to $env:USERPROFILE" }

  # Before anything else: programs started from now on can then handle very long paths.
  if ($info.windows.longPaths) { Attempt 'Long file paths' { Set-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\FileSystem' -Name LongPathsEnabled -Value 1 -Type DWord } }

  # The real place of a path: restic would replace a link that it is told to restore into.
  function Get-Place([string]$p) { $h = $info.setup.home; if ($h -ne $env:USERPROFILE -and ($p -eq $h -or $p.StartsWith($h + '\', [StringComparison]::OrdinalIgnoreCase))) { return $env:USERPROFILE + $p.Substring($h.Length) }; return $p }
  # Windows does not take over folders through a substitute drive, so the rights are set at the real place.
  function Get-RealPlace([string]$p) { $q = Get-Place $p; $own = Join-Path $DriveFolder $q.Substring(0,1).ToUpper(); if (Test-Path -LiteralPath $own) { return Join-Path $own $q.Substring(3) }; return $q }
  if ($info.programs) {
    Step 'Installing programs'
    # First, because a missing internet connection then shows before anything large is copied.
    . (Join-Path $PSScriptRoot 'Install-Programs.ps1')
    foreach ($x in @(Install-Programs @($info.programs | Where-Object { $_.stage -eq 'before' }))) { $problems.Add($x) }
    if (-not (Test-Path -LiteralPath (Join-Path $env:ProgramFiles 'nodejs\node.exe'))) { throw 'Node could not be installed, and nothing works without it. Connect this PC to the internet and start again.' }
  }

  Step 'Restoring files (this is the long part)'
  function ConvertTo-StorePath([string]$p) { return '/' + $p.Substring(0,1).ToUpper() + '/' + $p.Substring(3).Replace('\','/') }
  # Brings back all files of the backup. Returns the parts that had to go the slow way.
  function Restore-Files {
  # The plain way of restic. It also puts back the old rights of every folder, and Windows then hands those down to everything inside, each time:
  # with 1.4 million files that took hours (2026-12-28). So it is only used for single files, and where the way below fails.
  function Restore-Plain([string]$from, [string]$target, [string[]]$more = @()) {
    New-Item -ItemType Directory -Force -Path $target | Out-Null
    $old = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    & $restic restore --no-lock "$($run.files):$from" --target $target --exclude-xattr '*' @more 2>&1 | ForEach-Object { $l = "$_"; if ($l -match '^\[') { Write-Host "`r      $l   " -NoNewline } elseif ($l -match 'error|fatal|ignoring') { Add-Content -LiteralPath $log -Encoding UTF8 -Value $l } }
    $code = $LASTEXITCODE; $ErrorActionPreference = $old; Write-Host ''; return $code
  }
  function Get-Children([string]$from, [bool]$all) {
    $old = $ErrorActionPreference; $ErrorActionPreference = 'Continue'; $more = @(); if ($all) { $more = @('--recursive') }; $out = & $restic ls --no-lock --json @more "$($run.files):$from" / 2>$null; $code = $LASTEXITCODE; $ErrorActionPreference = $old
    if ($code -ne 0) { throw "The list of $from could not be read (restic code $code)." }
    return @($out | ForEach-Object { $_ | ConvertFrom-Json } | Where-Object { $_.path -and $_.path -ne '/' })
  }
  # Folders come as an archive that goes straight into Windows' own tar: names, contents and times, and the rights of the place they come to.
  # The large ones are split, and several parts run at the same time.
  $parts = New-Object Collections.Generic.List[object]; $loose = New-Object Collections.Generic.List[object]; $slow = New-Object Collections.Generic.List[object]
  function Add-Folder([string]$from, [string]$target, [int]$split) {
    if ($split -le 0) { $parts.Add([pscustomobject]@{ from = $from; target = $target }); return }
    $inside = @(Get-Children $from); $files = @($inside | Where-Object { $_.type -ne 'dir' })
    New-Item -ItemType Directory -Force -Path $target | Out-Null
    if ($files.Count) { $loose.Add([pscustomobject]@{ from = $from; target = $target; files = @($files.name); not = @($inside | Where-Object { $_.type -eq 'dir' } | ForEach-Object { '--exclude'; '/' + $_.name.Replace('[', '[[]') }) }) }
    # Split further only where most of the files are: the data folder, the large folders in it, and the home of Lumos (330,000 files, which ran alone at the end).
    foreach ($d in $inside) { if ($d.type -eq 'dir') { $deeper = $(if ($split -eq 3) { if ($d.name -eq 'data') { 2 } else { 0 } } elseif ($split -eq 2) { if ($d.name -in 'bots', 'hermes', 'projects') { 1 } else { 0 } } elseif ($d.name -in 'HermesPilot', 'home') { 1 } else { 0 }); Add-Folder "$($from.TrimEnd('/'))/$($d.name)" (Join-Path $target $d.name) $deeper } }
  }
  function Start-Part($part, [int]$number) {
    New-Item -ItemType Directory -Force -Path $part.target | Out-Null
    $note = Join-Path $work "part$number"; $part | Add-Member -Force note $note
    # The mark "failed" is needed because cmd only tells how tar ended, and an archive that breaks off between two files looks complete.
    $line = "(`"$restic`" dump --no-lock --archive tar `"$($run.files):$($part.from)`" / 2>`"$note.restic`" || echo x>`"$note.failed`") | `"$env:SystemRoot\System32\tar.exe`" -xf - -C `"$($part.target)`" 2>`"$note.tar`""
    $part | Add-Member -Force process (Start-Process cmd.exe -ArgumentList "/d /s /c `"$line`"" -WindowStyle Hidden -PassThru); $null = $part.process.Handle
  }
  $work = Join-Path $env:TEMP ('nimbus-parts-' + [Guid]::NewGuid().ToString('N').Substring(0, 8)); New-Item -ItemType Directory -Path $work | Out-Null
  Say '   Reading the list of folders'
  foreach ($p in $info.paths) {
    if ($info.singleFiles -contains $p) { $loose.Add([pscustomobject]@{ from = (ConvertTo-StorePath (Split-Path -Parent $p)); target = (Get-Place (Split-Path -Parent $p)); files = @(Split-Path -Leaf $p); not = @('--include', ('/' + (Split-Path -Leaf $p))) }) }
    else { Add-Folder (ConvertTo-StorePath $p) (Get-Place $p) $(if ($p -eq $info.setup.nimbus) { 3 } else { 0 }) }
  }
  foreach ($l in $loose) { if ((Restore-Plain $l.from $l.target $l.not) -ne 0) { $problems.Add("Some files in $($l.target) could not be restored (see $log)") }
    $old = $ErrorActionPreference; $ErrorActionPreference = 'Continue'; foreach ($f in $l.files) { & icacls.exe (Join-Path $l.target $f) /reset /C /Q 2>&1 | Out-Null }; $ErrorActionPreference = $old }
  $wait = New-Object Collections.Generic.Queue[object]; foreach ($x in $parts) { if ("$($x.from)$($x.target)" -match '[%"]') { $slow.Add($x) } else { $wait.Enqueue($x) } }
  $atOnce = [math]::Max(2, [math]::Min(6, [int]([Environment]::ProcessorCount / 2))); $active = @(); $n = 0; $finished = 0; $said = Get-Date
  Say "   $($parts.Count) parts, $atOnce at the same time"
  while ($wait.Count -or $active.Count) {
    while ($wait.Count -and $active.Count -lt $atOnce) { $n++; $x = $wait.Dequeue(); Start-Part $x $n; $active += $x }
    Start-Sleep -Milliseconds 500
    foreach ($x in @($active | Where-Object { $_.process.HasExited })) {
      $active = @($active | Where-Object { $_ -ne $x }); $finished++
      if ($x.process.ExitCode -ne 0 -or (Test-Path -LiteralPath "$($x.note).failed")) {
        # Windows' tar leaves out names with letters that the language of this PC does not have, for example Chinese ones, and does the rest. Only those are missing then.
        $said1 = @(Get-Content -LiteralPath "$($x.note).tar" -ErrorAction SilentlyContinue | Where-Object { $_ -and $_ -notmatch 'empty or unreadable filename|Error exit delayed' })
        if (-not $said1.Count -and -not (Test-Path -LiteralPath "$($x.note).failed")) { $x | Add-Member -Force names @(Get-Children $x.from $true | Where-Object { $_.type -ne 'dir' -and $_.path -match '[^\x20-\x7e]' } | ForEach-Object { $_.path }) }
        if ($x.names) { $slow.Add($x); continue }
        foreach ($f in 'restic', 'tar') { Get-Content -LiteralPath "$($x.note).$f" -TotalCount 20 -ErrorAction SilentlyContinue | ForEach-Object { Add-Content -LiteralPath $log -Encoding UTF8 -Value "      $_" } }
        Say "   ! $($x.target) did not come back completely; it is done again the slow way" 'Yellow'; $slow.Add($x)
      }
    }
    if (((Get-Date) - $said).TotalSeconds -ge 60) { $said = Get-Date; Say "   $finished of $($parts.Count) parts are done; now: $((@($active | ForEach-Object { Split-Path -Leaf $_.target })) -join ', ')" }
  }
  foreach ($x in $slow) {
    $only = @(); if ($x.names) { Say "   $($x.names.Count) files with unusual names in $($x.target)"; foreach ($f in $x.names) { $only += @('--include', ($f -replace '([\[*?])', '[$1]')) } } else { Say "   $($x.target)" }
    $code = Restore-Plain $x.from $x.target $only; if ($code -ne 0) { $problems.Add("Some files in $($x.target) could not be restored (see $log)"); Say "      restic code $code" 'Yellow' } }
  Say "   All $($parts.Count) parts are done"
  return $slow.ToArray()
  }
  # Set while the folder is still empty, so everything that comes in has these rights from the start: only this user, administrators and
  # Windows itself may open it, because it holds sign-ins. On a drive of its own anybody with an account on this PC could read it otherwise.
  $own = Get-RealPlace $info.setup.nimbus; New-Item -ItemType Directory -Force -Path $own | Out-Null
  & icacls.exe $own /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' "*$($me.User.Value):(OI)(CI)F" /Q | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "The rights of $own could not be set." }
  $slow = @(Restore-Files)

  Step 'Rights, databases, links and sign-ins'
  # The old PC's accounts mean nothing here: files take the rights of the folder they are in.
  function Reset-Rights([string]$p, [bool]$folder) {
    $old = $ErrorActionPreference; $ErrorActionPreference = 'Continue'; $list = @($p); $other = ''
    # A list on purpose: a single text would be handed over letter by letter.
    [string[]]$more = @('/reset','/C','/Q'); if ($folder) { $more += '/T' }
    try {
      # Folders that only the old accounts could open are taken over first; each round goes one level deeper.
      for ($round = 0; $round -lt 12 -and $list.Count; $round++) {
        $closed = @{}
        foreach ($x in $list) {
          if ($round) { & takeown.exe /F $x /A 2>&1 | Out-Null; & icacls.exe $x /reset /C /Q 2>&1 | Out-Null }
          & icacls.exe $x @more 2>&1 | ForEach-Object { if ("$_" -match '^([A-Za-z]:\\.+?)(\\\*)?: [^:\\]+$') { $closed[$Matches[1]] = $true } elseif ("$_" -notmatch '\d+.*\d+' -and "$_".Trim()) { $other = "$_" } }
        }
        $list = @($closed.Keys)
      }
      if ($list.Count) { $problems.Add("The rights of $($list.Count) files or folders could not be set, for example $($list[0])") }
      if ($other) { $problems.Add("Setting the rights of ${p}: $other") }
    } finally { $ErrorActionPreference = $old }
  }
  # Restored with administrator rights, everything belongs to the administrators. Nimbus locks its folder to the owner of it,
  # and runs without those rights: so the folders must belong to this user.
  foreach ($p in $info.paths) { $q = Get-RealPlace $p; if ($p -notlike "$env:ProgramFiles*" -and $p -notlike "${env:ProgramFiles(x86)}*" -and $p -notlike "$env:ProgramData*") { $old = $ErrorActionPreference; $ErrorActionPreference = 'Continue'; & icacls.exe $q /setowner "*$($me.User.Value)" /C /Q 2>&1 | Out-Null; $ErrorActionPreference = $old }; }
  # Only what came the slow way brought rights of the old PC; everything else has those of its folder already.
  foreach ($x in $slow) { if ($x.names) { foreach ($f in $x.names) { $f = (Get-RealPlace $x.target) + $f.Replace('/', '\'); Reset-Rights $f $false; Reset-Rights (Split-Path -Parent $f) $false } } else { Reset-Rights (Get-RealPlace $x.target) $true } }
  $node = Join-Path $env:ProgramFiles 'nodejs\node.exe'
  $env:NIMBUS_RESTORE = (@{ backup = $Backup; repo = $repo; restic = $restic } | ConvertTo-Json -Compress)
  $old = $ErrorActionPreference; $ErrorActionPreference = 'Continue'; $done = ($key | & $node --no-warnings (Join-Path $PSScriptRoot 'finish.mjs') 2>> "$log.errors.txt") -join "`n"; $ErrorActionPreference = $old
  try { $done = $done | ConvertFrom-Json } catch { throw "Databases and sign-ins could not be restored. See $log" }
  if (-not $done.ok) { throw $done.error }
  Say "   $($done.databases) databases, $($done.links) links, $($done.signIns) sign-ins"; foreach ($x in $done.notes) { Say "   $x" 'Yellow' }

  if ($info.programs) { Step 'Installing packages and test browsers'; foreach ($x in @(Install-Packages @($info.programs | Where-Object { $_.stage -eq 'after' }))) { $problems.Add($x) } }

  Step 'Windows settings'
  foreach ($scope in 'Machine','User') { $saved = $(if ($scope -eq 'User') { $info.windows.userPath } else { $info.windows.machinePath }); $now = [Environment]::GetEnvironmentVariable('Path',$scope); $have = @($now -split ';' | ForEach-Object { $_.TrimEnd('\') })
    $add = @($saved -split ';' | Where-Object { $_ -and $have -notcontains $_.TrimEnd('\') -and (Test-Path -LiteralPath ([Environment]::ExpandEnvironmentVariables($_))) })
    if ($add) { [Environment]::SetEnvironmentVariable('Path', ((@($now.TrimEnd(';')) + $add) -join ';'), $scope) } }
  $env:Path = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')
  # A new Windows runs no PowerShell scripts, and Nimbus is started by one. The old PC's own setting comes back.
  foreach ($scope in @(@('machine','LocalMachine'), @('user','CurrentUser'))) { $want = $info.windows.scripts.($scope[0]); if ($want -and $want -ne 'Undefined' -and "$(Get-ExecutionPolicy -Scope $scope[1])" -ne $want) { Attempt 'Permission to run scripts' { try { Set-ExecutionPolicy -Scope $scope[1] -ExecutionPolicy $want -Force } catch { if ("$(Get-ExecutionPolicy -Scope $scope[1])" -ne $want) { throw } } } } }
  foreach ($r in $info.windows.startup) { Attempt "Start at sign-in $($r.name)" { $k = "$($r.hive):\Software\Microsoft\Windows\CurrentVersion\Run"; if (-not (Test-Path $k)) { New-Item $k -Force | Out-Null }; Set-ItemProperty $k -Name $r.name -Value $r.command } }
  foreach ($r in $info.windows.chromeHosts) { Attempt "Program for Chrome $($r.name)" { $k = "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$($r.name)"; New-Item $k -Force | Out-Null; Set-Item $k -Value $r.file } }
  foreach ($r in $info.windows.firewall) { Attempt "Firewall rule $($r.name)" { if ($r.enabled -and -not (Get-NetFirewallRule -DisplayName $r.name -ErrorAction SilentlyContinue | Where-Object { "$($_.Direction)" -eq $r.direction })) {
    $a = @{ DisplayName = $r.name; Direction = $r.direction; Action = $r.action; Profile = ($r.profile -split ',\s*') }; if ($r.protocol -and $r.protocol -ne 'Any') { $a.Protocol = $r.protocol; if ($r.ports -and "$($r.ports)" -ne 'Any') { $a.LocalPort = @($r.ports) } }
    if ($r.program -and $r.program -ne 'Any') { $a.Program = $r.program }; if ($r.remote -and "$($r.remote)" -ne 'Any') { $a.RemoteAddress = @($r.remote) }; New-NetFirewallRule @a | Out-Null } } }
  foreach ($s in $info.windows.services) { Attempt "Service $($s.name)" { if (-not (Get-Service -Name $s.name -ErrorAction SilentlyContinue)) {
    if ($s.account -notmatch 'LocalSystem|LocalService|NetworkService') { throw "it runs as $($s.account) and must be set up by hand" }
    New-Service -Name $s.name -DisplayName $s.display -BinaryPathName $s.command -StartupType $(if ($s.start -eq 'Auto') { 'Automatic' } elseif ($s.start -eq 'Disabled') { 'Disabled' } else { 'Manual' }) | Out-Null } } }
  foreach ($t in $info.windows.tasks) { Attempt "Task $($t.name)" {
    $xml = [regex]::Replace($t.xml, '<UserId>(?!S-1-5-(18|19|20)<)[^<]*</UserId>', "<UserId>$($me.User.Value)</UserId>"); $xml = [regex]::Replace($xml, '<Author>[^<]*</Author>', "<Author>$([Security.SecurityElement]::Escape($me.Name))</Author>")
    Register-ScheduledTask -TaskName $t.name -Xml $xml -Force | Out-Null; if (-not $t.enabled -or $NoStart) { Disable-ScheduledTask -TaskName $t.name | Out-Null } } }

  # Services of other projects (listed as optional in the backup) may need something that is not in it.
  function Test-Extra($s) { foreach ($o in @($info.optional)) { if ($o -and "$($s.command)" -like "*$o*") { return $true } }; return $false }
  if (-not $NoStart) {
    Step 'Starting'
    foreach ($s in $info.windows.services) { if ($s.start -eq 'Auto' -and (Test-Extra $s)) { try { Start-Service -Name $s.name -WarningAction SilentlyContinue } catch { Say "   $($s.name) does not run here yet; it belongs to another project" } } elseif ($s.start -eq 'Auto') { Attempt "Service $($s.name)" { Start-Service -Name $s.name -WarningAction SilentlyContinue } } }
    foreach ($t in ($info.windows.tasks | Sort-Object { $_.name -ne 'Nimbus' })) { if ($t.enabled) { Attempt "Task $($t.name)" { Start-ScheduledTask -TaskName $t.name } } }
    $port = 8787; $envFile = Join-Path $info.setup.nimbus '.env'; if ((Test-Path -LiteralPath $envFile) -and ((Get-Content -LiteralPath $envFile -Raw) -match '(?m)^PORT=(\d+)')) { $port = $Matches[1] }
    $up = $false; for ($i = 0; $i -lt 180 -and -not $up; $i++) { try { $health = Invoke-RestMethod -Uri "http://127.0.0.1:$port/health" -TimeoutSec 5; $up = [bool]$health.ok } catch { Start-Sleep 2 } }
    if ($up) { Say '   Nimbus is running' 'Green' } else { $problems.Add('Nimbus did not answer after its start') }
  }

  # After the start, because Nimbus works without them and they are large.
  if ($info.programs | Where-Object { $_.stage -eq 'last' }) { Step 'Fetching the model files'; foreach ($x in @(Install-Files @($info.programs | Where-Object { $_.stage -eq 'last' }))) { $problems.Add($x) } }

  Step 'Check of every part'
  $rows = @(); function Test-Part([string]$name, [scriptblock]$work) { $ok = $false; $text = ''; try { $text = "$(& $work)".Trim(); $ok = $true } catch { $text = $_.Exception.Message }; $script:rows += [pscustomobject]@{ Part = $name; OK = $ok; Result = $text }; Say ("   {0} {1}: {2}" -f $(if ($ok) { 'OK ' } else { 'NO ' }), $name, $text) $(if ($ok) { 'Green' } else { 'Yellow' }); if (-not $ok) { $problems.Add("${name}: $text") } }
  function Get-Version([string]$exe, [string[]]$list = @('--version')) { if (-not (Get-Command $exe -ErrorAction SilentlyContinue)) { throw 'not found' }; $old = $ErrorActionPreference; $ErrorActionPreference = 'Continue'; $o = & $exe @list 2>&1; $c = $LASTEXITCODE; $ErrorActionPreference = $old; if ($c -ne 0) { throw "code ${c}: $($o | Select-Object -First 1)" }; return ($o | Select-Object -First 1) }
  $h = $info.setup.home
  Test-Part 'Node' { Get-Version $node }; Test-Part 'Python' { Get-Version "$h\AppData\Local\Programs\Python\Python312\python.exe" }; Test-Part 'Git' { Get-Version 'C:\Program Files\Git\cmd\git.exe' }; Test-Part 'GitHub CLI' { Get-Version 'C:\Program Files\GitHub CLI\gh.exe' }
  Test-Part 'FFmpeg' { Get-Version 'C:\FFMPEG\bin\ffmpeg.exe' @('-version') }; Test-Part 'ChatGPT program' { Get-Version "$h\AppData\Local\Programs\OpenAI\Codex\bin\codex.exe" }; Test-Part 'Claude program' { Get-Version "$h\.local\bin\claude.exe" }
  Test-Part 'Lumos Python' { Get-Version "$h\Documents\HermesPilot\integrations\.venv\Scripts\python.exe" }
  Test-Part 'Rights of the Nimbus folder' { $a = Get-Acl -LiteralPath $info.setup.nimbus; if (-not ($a.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]) | Where-Object { $_.IdentityReference.Value -eq $me.User.Value -and "$($_.FileSystemRights)" -match 'FullControl' })) { throw 'this user may not open it' }; 'open for this user' }
  Test-Part 'Nimbus database' { "$($done.agents) agents, $($done.messages) messages, $($done.check)" }
  foreach ($s in $info.windows.services) { Test-Part "Service $($s.name)" { $x = Get-Service -Name $s.name; if ((Test-Extra $s) -and $x.Status -ne 'Running') { return 'other project, not running here yet' }; if (-not $NoStart -and $s.start -eq 'Auto' -and $x.Status -ne 'Running') { throw "$($x.Status)" }; $x.Status } }
  foreach ($t in $info.windows.tasks) { Test-Part "Task $($t.name)" { (Get-ScheduledTask -TaskName $t.name).State } }
  if (-not $NoStart) { Test-Part 'Nimbus' { if (-not $up) { throw 'does not answer' }; "answers on port $port" }; Test-Part 'Lumos' { if (-not $health.lumosConnected) { throw 'not connected yet' }; 'connected' } }
  Remove-Item -LiteralPath $begun -Force -ErrorAction SilentlyContinue
  Say ''
  if ($problems.Count) { Say "Finished, with $($problems.Count) points to look at:" 'Yellow'; $problems | Select-Object -Unique | ForEach-Object { Say "   - $_" 'Yellow' } } else { Say 'Finished. Everything was restored.' 'Green' }
  Say "Details: $log"; exit 0
} catch { Say ''; Say "Stopped: $($_.Exception.Message)" 'Red'; Say "Details: $log"; exit 1 }
finally { $env:RESTIC_PASSWORD = $null; $key = $null }
