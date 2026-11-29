# Puts the Edge-style tabs loader back into Zen's install folder, e.g. if a
# Zen update or reinstall removed it (tab dragging goes back to up/down
# when that happens). Right-click > Run with PowerShell; Windows asks for
# admin rights because the files go into Program Files. Then restart Zen.
#   -Uninstall  removes the loader instead.
param([switch]$Uninstall)
$zen = 'C:\Program Files\Zen Browser'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
  $argList = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$($MyInvocation.MyCommand.Path)`"")
  if ($Uninstall) { $argList += '-Uninstall' }
  Start-Process powershell -Verb RunAs -Wait -ArgumentList $argList
  exit
}
if ($Uninstall) {
  Remove-Item "$zen\config.js", "$zen\defaults\pref\config-prefs.js" -ErrorAction SilentlyContinue
  'Loader removed. Restart Zen.'
} else {
  Copy-Item "$here\config.js" "$zen\config.js" -Force
  Copy-Item "$here\defaults\pref\config-prefs.js" "$zen\defaults\pref\config-prefs.js" -Force
  'Loader installed. Restart Zen.'
}
