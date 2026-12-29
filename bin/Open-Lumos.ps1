# Opens Lumos in a window of his own on this PC (runtime/lumos-monitor). Nimbus has to run. The folder of the window only holds what the
# browser remembers (that he may use the microphone and make sounds); it can be thrown away and is made again.
$data = if ($env:NIMBUS_DATA) { $env:NIMBUS_DATA } else { Join-Path (Split-Path $PSScriptRoot) 'data' }
$edge = @("${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe", "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $edge) { Start-Process 'http://127.0.0.1:8799/'; return }
$window = Join-Path $data 'lumos-monitor\window'
New-Item -ItemType Directory -Force $window | Out-Null
Start-Process $edge -ArgumentList '--app=http://127.0.0.1:8799/', "--user-data-dir=`"$window`"", '--no-first-run', '--no-default-browser-check', '--autoplay-policy=no-user-gesture-required', '--window-size=520,590'
