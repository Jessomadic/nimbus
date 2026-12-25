@echo off
rem Restores Nimbus and everything it needs on this PC. Needs only this folder's backup and the recovery key.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Restore-Nimbus.ps1" %*
if errorlevel 1 pause
