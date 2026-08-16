' Church Bible Control - hidden launcher and supervisor (Windows)
'
' Starts the scripture service with no console window and keeps it running.
'
' Why supervision lives here rather than in Task Scheduler: the scheduler's
' "restart if the task fails" rule does not reliably fire when a launched
' process exits non-zero - it simply records the failure and returns the task
' to Ready. Verified, not assumed. A loop in the launcher is a few lines and
' actually works.
'
' Exit-code contract with the service:
'     0        deliberate shutdown (SIGINT/SIGTERM, or the uninstall script).
'              Stop supervising and exit too.
'     non-zero crashed or was killed. Restart it.
'
' Crash-loop protection: if the service dies repeatedly within a short window -
' a missing Bible file, a corrupt database - stop trying. Spinning forever on a
' broken install would burn CPU during a service and hide the real fault.
'
' Start the service by hand with no window:
'     wscript scripts\start-hidden.vbs

Option Explicit

Const RESTART_DELAY_MS      = 3000   ' pause before bringing it back
Const HEALTHY_RUN_SECONDS   = 60     ' a run this long counts as "it was fine"
Const MAX_RAPID_FAILURES    = 5      ' consecutive quick deaths before giving up

Dim shell, fso, scriptDir, projectDir, command
Dim exitCode, startedAt, ranFor, rapidFailures

Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

' The project root is the parent of this script's folder.
scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
projectDir = fso.GetParentFolderName(scriptDir)

If Not fso.FileExists(projectDir & "\server\index.js") Then
    MsgBox "Church Bible Control could not find server\index.js." & vbCrLf & vbCrLf & _
           "Expected it in:" & vbCrLf & projectDir, vbCritical, "Church Bible Control"
    WScript.Quit 1
End If

shell.CurrentDirectory = projectDir

' Quote the path: church folders routinely contain spaces.
command = "node """ & projectDir & "\server\index.js"""

rapidFailures = 0

Do
    startedAt = Now

    ' 0 = hidden window, True = wait for the process to exit.
    exitCode = shell.Run(command, 0, True)

    If exitCode = 0 Then
        ' Deliberate shutdown. Do not fight the operator.
        WScript.Quit 0
    End If

    ranFor = DateDiff("s", startedAt, Now)

    If ranFor >= HEALTHY_RUN_SECONDS Then
        ' It had been running happily, so this is a one-off. Reset the counter.
        rapidFailures = 0
    Else
        rapidFailures = rapidFailures + 1
    End If

    If rapidFailures >= MAX_RAPID_FAILURES Then
        LogGiveUp projectDir, rapidFailures, exitCode
        WScript.Quit exitCode
    End If

    WScript.Sleep RESTART_DELAY_MS
Loop

' ---------------------------------------------------------------------------

' Leave a note where the operator (or whoever is helping them) will find it.
Sub LogGiveUp(baseDir, failures, code)
    Dim logDir, logFile, stream, appData
    On Error Resume Next

    appData = shell.ExpandEnvironmentStrings("%APPDATA%")
    logDir = appData & "\ChurchBibleControl\logs"
    If Not fso.FolderExists(logDir) Then
        fso.CreateFolder appData & "\ChurchBibleControl"
        fso.CreateFolder logDir
    End If

    logFile = logDir & "\supervisor.log"
    Set stream = fso.OpenTextFile(logFile, 8, True)  ' 8 = append, True = create
    stream.WriteLine Now & "  gave up after " & failures & _
                     " rapid failures (last exit code " & code & "). " & _
                     "Run 'npm run doctor' in " & baseDir
    stream.Close

    On Error GoTo 0
End Sub
