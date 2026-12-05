<#
.SYNOPSIS
  Restores and publishes Nimbus Desktop (WinUI 3, unpackaged, self-contained Windows App SDK) to desktop\dist\Nimbus.
.PARAMETER Configuration
  Release (default) disables the context menu and DevTools in the WebView; Debug keeps them.
.PARAMETER SkipTests
  Do not run the unit tests first.
#>
param([ValidateSet('Release','Debug')][string]$Configuration = 'Release', [switch]$SkipTests)
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
$dotnet = (Get-Command dotnet -ErrorAction SilentlyContinue).Source
if (-not $dotnet) { $dotnet = Join-Path $env:ProgramFiles 'dotnet\dotnet.exe' }
if (-not (Test-Path -LiteralPath $dotnet)) { throw '.NET SDK 8 was not found. Install it from https://dotnet.microsoft.com/download' }
$out = Join-Path $here 'dist\Nimbus'

if (-not $SkipTests) {
    & $dotnet test (Join-Path $here 'Nimbus.Desktop.Tests') -nologo -v q
    if ($LASTEXITCODE -ne 0) { throw 'Unit tests failed.' }
}
if (Test-Path -LiteralPath $out) { Remove-Item -LiteralPath $out -Recurse -Force }
& $dotnet restore (Join-Path $here 'Nimbus.Desktop') -r win-x64 -nologo
if ($LASTEXITCODE -ne 0) { throw 'Restore failed.' }
& $dotnet publish (Join-Path $here 'Nimbus.Desktop') -c $Configuration -r win-x64 --self-contained true --no-restore -o $out -nologo
if ($LASTEXITCODE -ne 0) { throw 'Publish failed.' }

$files = Get-ChildItem -LiteralPath $out -Recurse -File
$mb = [math]::Round((($files | Measure-Object Length -Sum).Sum) / 1MB, 1)
"Published $($files.Count) files, $mb MB to $out"
"Run: $out\Nimbus.exe"
