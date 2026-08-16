<#
.SYNOPSIS
    Stop Church Bible Control from starting automatically.

.DESCRIPTION
    Removes the scheduled task created by install-autostart.ps1 and stops the
    running service. Nothing else is touched - your settings, history, sermon
    lists and installed Bibles all stay where they are, and `npm start` still
    works by hand.

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File scripts\uninstall-autostart.ps1
#>

[CmdletBinding()]
param(
    [string] $TaskName = 'Church Bible Control'
)

$ErrorActionPreference = 'Stop'

Write-Host ''
Write-Host 'Church Bible Control - removing automatic start-up' -ForegroundColor Cyan
Write-Host ('=' * 50)

$task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($task) {
    try { Stop-ScheduledTask -TaskName $TaskName } catch { }
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    Write-Host "  ok    scheduled task `"$TaskName`" removed"
} else {
    Write-Host "  ..    no scheduled task named `"$TaskName`" was found"
}

# Stop the supervisor FIRST. It restarts the service on a non-zero exit, so
# killing node while the supervisor is alive just brings the service straight
# back.
$stopped = 0

Get-CimInstance Win32_Process -Filter "Name='wscript.exe'" |
    Where-Object { $_.CommandLine -like '*start-hidden.vbs*' } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force; $stopped++ }

Start-Sleep -Milliseconds 300

Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
    Where-Object { $_.CommandLine -like '*server\index.js*' -or $_.CommandLine -like '*server/index.js*' } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force; $stopped++ }

if ($stopped) { Write-Host "  ok    stopped $stopped process(es)" }
else          { Write-Host '  ..    the service was not running' }

Write-Host ''
Write-Host '  Your Bibles, settings and history are untouched.'
Write-Host '  Start it by hand any time with:  npm start'
Write-Host ''
