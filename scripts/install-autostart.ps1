<#
.SYNOPSIS
    Make Church Bible Control start automatically on this computer.

.DESCRIPTION
    Registers a per-user scheduled task that starts the scripture service when
    you log in, with no console window, and restarts it if it ever stops.

    No administrator rights are needed - the task runs as the current user.

    Why a scheduled task rather than a Startup-folder shortcut: the Startup
    folder can launch the service but cannot bring it back if it stops. A media
    PC that loses the service silently, mid-sermon, is the failure this is
    written to avoid.

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File scripts\install-autostart.ps1

.NOTES
    Remove it again with scripts\uninstall-autostart.ps1
#>

[CmdletBinding()]
param(
    [string] $TaskName = 'Church Bible Control'
)

$ErrorActionPreference = 'Stop'

$projectDir = Split-Path -Parent $PSScriptRoot
$launcher   = Join-Path $PSScriptRoot 'start-hidden.vbs'
$entryPoint = Join-Path $projectDir 'server\index.js'

Write-Host ''
Write-Host 'Church Bible Control - automatic start-up' -ForegroundColor Cyan
Write-Host ('=' * 42)

# ---- checks ---------------------------------------------------------------

if (-not (Test-Path $entryPoint)) {
    Write-Host "  FAIL  server\index.js not found in $projectDir" -ForegroundColor Red
    exit 1
}
Write-Host "  ok    project     $projectDir"

$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) {
    Write-Host '  FAIL  Node.js is not on PATH. Install it from nodejs.org, then re-run this.' -ForegroundColor Red
    exit 1
}
Write-Host "  ok    node        $node"

if (-not (Test-Path $launcher)) {
    Write-Host "  FAIL  launcher missing: $launcher" -ForegroundColor Red
    exit 1
}

# ---- replace any previous task -------------------------------------------

$existing = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($existing) {
    Write-Host '  ..    removing the previous task'
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
}

# ---- register -------------------------------------------------------------

# wscript runs the VBS with no window; the VBS waits on node so the scheduler
# can see the service exit and restart it.
$action = New-ScheduledTaskAction `
    -Execute 'wscript.exe' `
    -Argument ('"{0}"' -f $launcher) `
    -WorkingDirectory $projectDir

$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME

$settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -RestartCount 5 `
    -RestartInterval (New-TimeSpan -Minutes 1) `
    -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -MultipleInstances IgnoreNew

# Interactive, non-elevated: the service only ever binds loopback and writes to
# the user's own AppData, so it has no business running with more rights.
$principal = New-ScheduledTaskPrincipal `
    -UserId "$env:USERDOMAIN\$env:USERNAME" `
    -LogonType Interactive `
    -RunLevel Limited

Register-ScheduledTask `
    -TaskName $TaskName `
    -Action $action `
    -Trigger $trigger `
    -Settings $settings `
    -Principal $principal `
    -Description 'Runs the Church Bible Control scripture service for OBS Studio.' | Out-Null

Write-Host "  ok    scheduled task registered as `"$TaskName`""

# ---- start it now ---------------------------------------------------------

Start-ScheduledTask -TaskName $TaskName
Write-Host '  ..    starting the service'

$port = 4316
$ready = $false
foreach ($attempt in 1..20) {
    Start-Sleep -Milliseconds 500
    try {
        $health = Invoke-RestMethod -Uri "http://127.0.0.1:$port/api/health" -TimeoutSec 2
        if ($health.ok) { $ready = $true; break }
    } catch { }
}

Write-Host ''
if ($ready) {
    Write-Host '  ok    service is running' -ForegroundColor Green
    Write-Host ''
    Write-Host '        Display  http://127.0.0.1:4316/display/'
    Write-Host '        Dock     http://127.0.0.1:4316/dock/'
    Write-Host ''
    Write-Host '  It will now start by itself every time you log in.' -ForegroundColor Green
    Write-Host '  You never need to run npm start again.'
} else {
    Write-Host '  warn  the task was registered but the service did not answer yet.' -ForegroundColor Yellow
    Write-Host '        Check it with:  npm run doctor'
    Write-Host '        Or see the task in Task Scheduler under "' + $TaskName + '".'
}

Write-Host ''
Write-Host '  To undo:  powershell -ExecutionPolicy Bypass -File scripts\uninstall-autostart.ps1'
Write-Host ''
