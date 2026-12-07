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
!macroend

; Page files from a build that is no longer here.
;
; Every build names its chunks by content hash, so an in-place upgrade leaves
; the previous build's files beside the new ones - nothing references them, and
; they pile up a few MB per update. The build writes `assets-manifest.json`
; listing exactly what its own page needs, so the clean-up is a set difference
; and it runs *after* the new files are in place. Deleting first (what this
; used to do) meant an installer that died half-way left a page with no assets;
; now the worst case is a working page with some extra files.
;
; No manifest (an older install's first run, or a build that predates this):
; nothing is deleted. Stale files are cheaper than a broken page.
!macro NSIS_HOOK_POSTINSTALL
  ${If} ${FileExists} "$INSTDIR\app\server\web\assets-manifest.json"
    DetailPrint "Removing page files from the previous version..."
    nsExec::ExecToLog `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -Command "$$keep = Get-Content '$INSTDIR\app\server\web\assets-manifest.json' -Raw | ConvertFrom-Json; Get-ChildItem '$INSTDIR\app\server\web\assets' -File -ErrorAction SilentlyContinue | Where-Object { $$keep -notcontains $$_.Name } | Remove-Item -Force -ErrorAction SilentlyContinue"`
  ${EndIf}
!macroend
