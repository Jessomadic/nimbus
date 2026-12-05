<#
.SYNOPSIS
  Per-user install of Nimbus Desktop. No administrator rights are used.
.DESCRIPTION
  Copies desktop\dist\Nimbus to %LOCALAPPDATA%\Programs\Nimbus, creates a Start-menu shortcut and, with
  -StartAtSignIn, registers the app under HKCU\...\Run with --background (starts in the tray and ensures the server).
  It does not touch the existing "Nimbus" scheduled task; manage that in Desktop settings.
#>
param([string]$Source = (Join-Path $PSScriptRoot 'dist\Nimbus'), [switch]$StartAtSignIn, [switch]$NoShortcut, [switch]$Launch)
$ErrorActionPreference = 'Stop'
$exeName = 'Nimbus.exe'
if (-not (Test-Path -LiteralPath (Join-Path $Source $exeName))) { throw "No build found in $Source. Run desktop\build.ps1 first." }
$dest = Join-Path $env:LOCALAPPDATA 'Programs\Nimbus'
$target = Join-Path $dest $exeName

# Ask a running copy to exit (the app only; Nimbus keeps running), then wait for it.
if (Test-Path -LiteralPath $target) {
    & $target --exit 2>$null
    $deadline = (Get-Date).AddSeconds(10)
    while ((Get-Date) -lt $deadline -and (Get-Process -Name 'Nimbus' -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $target })) { Start-Sleep -Milliseconds 300 }
    if (Get-Process -Name 'Nimbus' -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $target }) { throw 'Nimbus Desktop is still running. Use "Exit app only" in the tray menu and run this again.' }
}
New-Item -ItemType Directory -Path $dest -Force | Out-Null
robocopy $Source $dest /MIR /NFL /NDL /NJH /NJS /NP | Out-Null
if ($LASTEXITCODE -ge 8) { throw "Copy failed (robocopy exit $LASTEXITCODE)." }
"Installed to $dest"

if (-not $NoShortcut) {
    $programs = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
    $lnk = Join-Path $programs 'Nimbus.lnk'
    $sh = New-Object -ComObject WScript.Shell
    $s = $sh.CreateShortcut($lnk)
    $s.TargetPath = $target; $s.WorkingDirectory = $dest; $s.Description = 'Nimbus'; $s.IconLocation = $target
    $s.Save()
    "Start-menu shortcut: $lnk"
}
if ($StartAtSignIn) {
    $key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
    Set-ItemProperty -Path $key -Name 'Nimbus Desktop' -Value ('"' + $target + '" --background')
    'Start at sign-in: enabled (HKCU Run, --background)'
}
if ($Launch) { Start-Process -FilePath $target }
