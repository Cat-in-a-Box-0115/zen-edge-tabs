# Puts the Edge-style tabs loader into Zen's install folder, e.g. if a
# Zen update or reinstall removed it (tab dragging goes back to up/down
# when that happens). Right-click > Run with PowerShell; Windows asks for
# admin rights because the files go into Program Files. Then restart Zen.
#   -Uninstall     removes the loader instead.
#   -ZenDir <dir>  Zen's install folder, if it isn't found on its own.
param([switch]$Uninstall, [string]$ZenDir)

function Find-Zen {
  if ($ZenDir) { return $ZenDir }
  foreach ($key in 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\zen.exe',
                   'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\zen.exe') {
    $exe = (Get-ItemProperty $key -ErrorAction SilentlyContinue).'(default)'
    if ($exe -and (Test-Path $exe)) { return Split-Path -Parent $exe.Trim('"') }
  }
  return 'C:\Program Files\Zen Browser'
}

$zen = Find-Zen
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not (Test-Path (Join-Path $zen 'zen.exe'))) {
  Write-Host "Zen wasn't found in '$zen'. Run again with -ZenDir '<Zen's install folder>'."
  Read-Host 'Press Enter to close' | Out-Null
  exit 1
}

$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
  $argList = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$($MyInvocation.MyCommand.Path)`"", '-ZenDir', "`"$zen`"")
  if ($Uninstall) { $argList += '-Uninstall' }
  Start-Process powershell -Verb RunAs -Wait -ArgumentList $argList
  exit
}

try {
  if ($Uninstall) {
    foreach ($f in "$zen\config.js", "$zen\defaults\pref\config-prefs.js") {
      if (Test-Path $f) { Remove-Item $f -ErrorAction Stop }
    }
    Write-Host 'Loader removed. Restart Zen.'
  } else {
    New-Item -ItemType Directory -Force "$zen\defaults\pref" -ErrorAction Stop | Out-Null
    Copy-Item "$here\config.js" "$zen\config.js" -Force -ErrorAction Stop
    Copy-Item "$here\defaults\pref\config-prefs.js" "$zen\defaults\pref\config-prefs.js" -Force -ErrorAction Stop
    Write-Host "Loader installed in $zen. Restart Zen."
  }
} catch {
  Write-Host "Failed: $($_.Exception.Message)"
}
# this runs in its own admin window; keep it open so the result can be read
Read-Host 'Press Enter to close' | Out-Null
