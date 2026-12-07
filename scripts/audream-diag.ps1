# Audream: collect everything needed to tell why the desktop app shows a black
# window on a machine. Run it on that machine (scripts\audream-diag.cmd is the
# double-click wrapper) and send the audream-diag.txt it writes.
#
# Read-only: it inspects files and the registry, and starts the server once on
# port 17497 for a few seconds. It never changes the installed app or its data.
# Labels are ASCII on purpose — Windows PowerShell 5.1 renders a UTF-8 file
# without a BOM as mojibake, and a garbled report is worse than an English one.
# Close Audream before running it: the smoke test starts the server itself.

$ErrorActionPreference = "SilentlyContinue"
$ProgressPreference = "SilentlyContinue"
$out = Join-Path $PSScriptRoot "audream-diag.txt"
$lines = New-Object System.Collections.Generic.List[string]

function Say($text) {
  $lines.Add([string]$text) | Out-Null
  Write-Host $text
}
function Head($text) {
  Say ""
  Say ("=== " + $text + " ===")
}
function Prop($label, $value) {
  if ($null -eq $value -or "$value" -eq "") { $value = "(none)" }
  Say ("{0,-24} {1}" -f $label, $value)
}

Head "report"
Prop "generated" (Get-Date -Format "yyyy-MM-dd HH:mm:ss")
Prop "computer" $env:COMPUTERNAME
Prop "user" $env:USERNAME
Prop "process arch" $env:PROCESSOR_ARCHITECTURE
# Console, RDP-Tcp#N, or Services: a window seen through a remote session can be
# black for reasons that have nothing to do with the app.
Prop "session name" $env:SESSIONNAME
Prop "session id" (Get-Process -Id $PID).SessionId

Head "windows"
$os = Get-CimInstance Win32_OperatingSystem
Prop "caption" $os.Caption
Prop "version" $os.Version
Prop "build" $os.BuildNumber
Prop "display version" (Get-ItemProperty "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion").DisplayVersion
Prop "install type" (Get-CimInstance Win32_ComputerSystem).SystemType

Head "graphics"
Get-CimInstance Win32_VideoController | ForEach-Object {
  Say ("  " + $_.Name + "  driver " + $_.DriverVersion + "  " + $_.VideoModeDescription)
}
# A display driver that keeps resetting turns every hardware-accelerated window
# black a second after it paints. Event 4101 is the classic "stopped responding
# and has recovered".
try {
  $since = (Get-Date).AddDays(-2)
  $events = Get-WinEvent -FilterHashtable @{ LogName = "System"; StartTime = $since } -MaxEvents 4000 -ErrorAction Stop |
    Where-Object { $_.Message -match "display driver|显示驱动|nvlddmkm|amdkmdag|igfx" -and $_.Id -in @(4101, 4103, 13, 14, 153, 1) }
  if (-not $events) { Say "  no display driver reset in the last 2 days" }
  foreach ($e in ($events | Select-Object -First 8)) {
    Say ("  " + $e.TimeCreated + "  id " + $e.Id + "  " + (($e.Message -split "`n")[0]))
  }
} catch {
  Say ("  could not read the System log: " + $_.Exception.Message)
}

Head "webview2"
# Without this runtime the shell's window has nothing to draw in: that is the
# classic reason a Tauri app is a black rectangle on a fresh machine.
$wvGuid = "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
$wvFound = $false
foreach ($sub in @("SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\$wvGuid", "SOFTWARE\Microsoft\EdgeUpdate\Clients\$wvGuid")) {
  foreach ($hive in @("HKLM:", "HKCU:")) {
    $pv = (Get-ItemProperty ($hive + "\" + $sub)).pv
    if ($pv) { $wvFound = $true; Say ("  runtime " + $hive + " " + $pv) }
  }
}
foreach ($dir in @("C:\Program Files (x86)\Microsoft\EdgeWebView\Application", "$env:LOCALAPPDATA\Microsoft\EdgeWebView\Application")) {
  if (Test-Path $dir) {
    Get-ChildItem $dir -Directory | ForEach-Object { $wvFound = $true; Say ("  folder " + $_.FullName) }
  } else {
    Say ("  no folder " + $dir)
  }
}
if (-not $wvFound) { Say "  NOT INSTALLED — download: https://go.microsoft.com/fwlink/p/?LinkId=2124703" }

Head "vc++ runtime"
foreach ($dll in @("msvcp140.dll", "vcruntime140.dll", "vcruntime140_1.dll", "vcomp140.dll")) {
  $path = Join-Path $env:SystemRoot ("System32\" + $dll)
  if (Test-Path $path) {
    Say ("  " + $dll + "  " + (Get-Item $path).VersionInfo.FileVersion)
  } else {
    Say ("  " + $dll + "  MISSING")
  }
}

Head "install"
# Several entries can be left behind by older installs, and Tauri's NSIS writes
# InstallLocation quoted, so every candidate is unquoted and then checked for an
# exe rather than trusted as written.
$candidates = @()
foreach ($root in @("HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall", "HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall", "HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall")) {
  Get-ChildItem $root -ErrorAction SilentlyContinue | ForEach-Object {
    $item = Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue
    if ($item.DisplayName -like "*Audream*") {
      Say ("  uninstall entry: " + $item.DisplayName + " " + $item.DisplayVersion + "  ->  " + $item.InstallLocation + "  /  " + $item.UninstallString)
      $loc = ("$($item.InstallLocation)" -replace '"', "").Trim()
      if ($loc) { $candidates += $loc }
      # Older builds wrote only UninstallString: "...\uninstall.exe".
      $un = ("$($item.UninstallString)" -replace '"', "").Trim()
      if ($un) { $candidates += (Split-Path -Parent $un) }
    }
  }
}
# The shell's own log names the exact exe it launched, which is the surest way
# to find an install the registry lost track of.
$shellLogForInstall = Join-Path $env:TEMP "audream-desktop.log"
if (Test-Path $shellLogForInstall) {
  Get-Content $shellLogForInstall -Encoding UTF8 | Select-String -Pattern 'starting server: (.+?)node\.exe' -AllMatches | ForEach-Object {
    foreach ($match in $_.Matches) { $candidates += $match.Groups[1].Value.Trim().TrimEnd("\") }
  }
}
foreach ($guess in @((Join-Path $env:LOCALAPPDATA "Audream"), "C:\Program Files\Audream", "C:\Program Files (x86)\Audream")) { $candidates += $guess }
$installs = @()
foreach ($dir in ($candidates | Select-Object -Unique)) {
  $exe = Join-Path $dir "Audream.exe"
  if (Test-Path $exe) { $installs += (Get-Item $exe) }
}
$install = $null
if ($installs.Count -eq 0) {
  Say "  no Audream.exe found in any registered install or the usual places"
} else {
  if ($installs.Count -gt 1) { Say ("  " + $installs.Count + " installs found; reporting the newest") }
  foreach ($exe in $installs) {
    Say ("  install: " + $exe.DirectoryName + "  exe written " + $exe.LastWriteTime + "  version " + $exe.VersionInfo.FileVersion)
  }
  $install = ($installs | Sort-Object LastWriteTime -Descending | Select-Object -First 1).DirectoryName
  Prop "install dir" $install
  foreach ($rel in @("Audream.exe", "node.exe", "app\server\dist\cli.js", "app\server\web\index.html", "app\server\node_modules\better-sqlite3\build\Release\better_sqlite3.node", "uninstall.exe")) {
    $path = Join-Path $install $rel
    if (Test-Path $path) {
      $file = Get-Item $path
      Say ("  {0,-70} {1,12:N0} bytes  {2}" -f $rel, $file.Length, $file.VersionInfo.FileVersion)
    } else {
      Say ("  {0,-70} MISSING" -f $rel)
    }
  }
  Say ("  files under app\: " + (Get-ChildItem (Join-Path $install "app") -Recurse -File -ErrorAction SilentlyContinue | Measure-Object).Count)
}

Head "processes"
$procs = Get-Process -Name "Audream", "node" -ErrorAction SilentlyContinue
if (-not $procs) { Say "  none running" } else { $procs | ForEach-Object { Say ("  " + $_.ProcessName + " pid " + $_.Id + "  started " + $_.StartTime) } }
$app = Get-Process -Name "Audream" -ErrorAction SilentlyContinue | Select-Object -First 1
if ($app) {
  # A window that answers while painting nothing is a paint/compositor fault; one
  # that does not answer at all is a hung main thread (a different problem).
  Say ("  Audream window responding: " + $app.Responding + "   cpu " + $app.CPU + "s   memory " + [math]::Round($app.WorkingSet64 / 1MB) + " MB")
  Say ("  working set peak: " + [math]::Round($app.PeakWorkingSet64 / 1MB) + " MB")
}
# The webview's own processes: if Chromium's GPU process died, it is missing here
# while the window stays black.
$wvProcs = Get-Process -Name "msedgewebview2" -ErrorAction SilentlyContinue
if (-not $wvProcs) {
  Say "  msedgewebview2: none running"
} else {
  Say ("  msedgewebview2: " + $wvProcs.Count + " processes")
  foreach ($p in $wvProcs) { Say ("    pid " + $p.Id + "  cpu " + [math]::Round($p.CPU, 1) + "s  " + [math]::Round($p.WorkingSet64 / 1MB) + " MB") }
}

Head "port"
$netstat = (netstat -ano | Select-String ":1749[0-9]")
if (-not $netstat) { Say "  nothing on 1749x" } else { $netstat | ForEach-Object { Say ("  " + $_.Line.Trim()) } }

Head "shell log"
$shellLog = Join-Path $env:TEMP "audream-desktop.log"
if (Test-Path $shellLog) {
  $file = Get-Item $shellLog
  Say ("  " + $shellLog + "  " + $file.Length + " bytes  modified " + $file.LastWriteTime)
  Get-Content $shellLog -Tail 60 -Encoding UTF8 | ForEach-Object { Say ("  | " + $_) }
} else {
  Say ("  MISSING (the shell never got far enough to log, or was never launched): " + $shellLog)
}

Head "data dir"
# The shell reads ~/.audream/desktop.env before spawning the server (see
# backend.rs), so where the data actually lives depends on that one file.
$homeDir = Join-Path $env:USERPROFILE ".audream"
$deskEnv = @{}
$envFile = Join-Path $homeDir "desktop.env"
if (Test-Path $envFile) {
  Say ("  desktop.env: " + $envFile)
  Get-Content $envFile -Encoding UTF8 | ForEach-Object {
    Say ("  | " + $_)
    $line = $_.Trim()
    if ($line -and -not $line.StartsWith("#") -and $line.Contains("=")) {
      $k, $v = $line.Split("=", 2)
      $deskEnv[$k.Trim()] = $v.Trim().Trim('"')
    }
  }
} else {
  Say ("  no desktop.env (defaults apply): " + $envFile)
}
$dataDir = $homeDir
if ($deskEnv.ContainsKey("AUDREAM_DATA_DIR")) { $dataDir = $deskEnv["AUDREAM_DATA_DIR"] }
Prop "data dir" $dataDir
if (Test-Path $dataDir) {
  Get-ChildItem $dataDir | ForEach-Object { Say ("  " + $_.Name + $(if ($_.PSIsContainer) { "\" } else { "  " + $_.Length + " bytes" })) }
  $logs = Get-ChildItem $dataDir -Filter "*.log" -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending
  if (-not $logs) { Say "  no server log yet" }
  foreach ($log in ($logs | Select-Object -First 2)) {
    Say ("  --- " + $log.FullName + "  " + $log.Length + " bytes  modified " + $log.LastWriteTime)
    Get-Content $log.FullName -Tail 40 -Encoding UTF8 | ForEach-Object { Say ("  | " + $_) }
  }
} else {
  Say ("  MISSING: " + $dataDir)
}

Head "node"
if ($install -and (Test-Path (Join-Path $install "node.exe"))) {
  try {
    $node = Join-Path $install "node.exe"
    $srv = Join-Path $install "app\server"
    Say ("  version: " + (& $node -v 2>&1))
    Push-Location $srv
    $native = "const D=require('better-sqlite3');const d=new D(':memory:');d.exec('create table t(x)');console.log('native module OK')"
    Say ("  better-sqlite3: " + (& $node -e $native 2>&1))
    Say ("  exit code: " + $LASTEXITCODE)
    Pop-Location

    Head "server smoke test (port 17497, ~12s)"
    $stdout = Join-Path $env:TEMP "audream-diag-server.out"
    $stderr = Join-Path $env:TEMP "audream-diag-server.err"
    Remove-Item $stdout, $stderr -ErrorAction SilentlyContinue
    $entry = Join-Path $srv "dist\cli.js"
    if (Test-Path $entry) {
      # Inherit exactly what the shell passes, so this boot is the same boot.
      foreach ($key in $deskEnv.Keys) { Set-Item -Path ("env:" + $key) -Value $deskEnv[$key] }
      $proc = Start-Process -FilePath $node -ArgumentList @($entry, "--port", "17497") -WorkingDirectory $srv -RedirectStandardOutput $stdout -RedirectStandardError $stderr -PassThru -NoNewWindow
      Start-Sleep -Seconds 12
      $alive = -not $proc.HasExited
      Say ("  still running after 12s: " + $alive)
      if ($alive) { Stop-Process -Id $proc.Id -Force }
      Start-Sleep -Milliseconds 800
      foreach ($pair in @(@("stdout", $stdout), @("stderr", $stderr))) {
        $path = $pair[1]
        if (Test-Path $path) {
          Say ("  --- " + $pair[0])
          Get-Content $path -Tail 40 -Encoding UTF8 | ForEach-Object { Say ("  | " + $_) }
        }
      }
    } else {
      Say ("  no server entry to test: " + $entry)
    }
  } catch {
    Say ("  ERROR while testing node: " + $_.Exception.Message)
  }
} else {
  Say "  no bundled node.exe found next to Audream.exe"
}

Say ""
Say "done"
$text = $lines -join "`r`n"
[System.IO.File]::WriteAllText($out, $text, (New-Object System.Text.UTF8Encoding($true)))
Write-Host ""
Write-Host ("Report written to " + $out)
