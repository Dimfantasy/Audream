; Hooks the NSIS installer runs around its own work.
;
; One job: keep a full copy of the previous program folder, so Settings →
; Updates can offer "restore the previous version" after an update. The app
; itself cannot do this — the installer is the thing that replaces `app\`, and
; the app may not even be running (a user who downloads the installer and
; double-clicks it never starts it).
;
; Everything lands in `data\versions\<stamp>\app`, next to the data the
; uninstaller deliberately keeps. Two copies are kept; older ones are removed
; so a long-lived install does not accumulate 80 MB per update.
;
; `$INSTDIR\data` is not touched by the uninstaller, which is why the backup
; survives the very uninstall that precedes an in-place upgrade.

!macro NSIS_HOOK_PREINSTALL
  ${If} ${FileExists} "$INSTDIR\app\server\package.json"
    DetailPrint "Keeping a copy of the current version..."
    nsExec::ExecToLog `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -Command "$$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'; $$root = Join-Path '$INSTDIR\data\versions' $$stamp; New-Item -ItemType Directory -Force -Path $$root | Out-Null; robocopy '$INSTDIR\app' (Join-Path $$root 'app') /E /NFL /NDL /NJH /NJS /NP /R:1 /W:1 | Out-Null; Copy-Item '$INSTDIR\Audream.exe' (Join-Path $$root 'Audream.exe') -Force -ErrorAction SilentlyContinue; Get-ChildItem '$INSTDIR\data\versions' -Directory -ErrorAction SilentlyContinue | Sort-Object Name -Descending | Select-Object -Skip 2 | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue"`
  ${EndIf}
  ; Every build names the page's chunks by content hash, so an in-place upgrade
  ; leaves the previous build's files beside the new ones - nothing references
  ; them, and they pile up a few MB per update. The copy above already holds
  ; them, so the folder can go; the installer writes the new set right after.
  ${If} ${FileExists} "$INSTDIR\app\server\web\index.html"
    DetailPrint "Removing the previous page assets..."
    RMDir /r "$INSTDIR\app\server\web\assets"
  ${EndIf}
!macroend
