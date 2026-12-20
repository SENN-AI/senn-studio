param([string]$Title = '', [int]$WatchPid)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
if (!$IsWindows -or ![Environment]::Is64BitProcess -or [Environment]::UserName -ne 'runneradmin') {
  throw 'Expected the Windows x64 hosted runner account'
}
if ([Environment]::GetFolderPath('LocalApplicationData') -ne $env:LOCALAPPDATA -or
    [Environment]::GetFolderPath('ApplicationData') -ne $env:APPDATA) { throw 'Unexpected profile' }
if ($PSBoundParameters.ContainsKey('WatchPid')) {
  if ($Title -or $WatchPid -le 0) { throw 'Invalid process watch' }
  $main = [Diagnostics.Process]::GetProcessById($WatchPid)
  # Keep this process handle across quit, even if Windows reuses the PID.
  $null = $main.Handle
  [Console]::WriteLine($main.MainModule.FileName)
  if (!$main.WaitForExit(30000)) { throw "Electron PID $WatchPid did not exit" }
  exit $main.ExitCode
}
if ([Diagnostics.Process]::GetProcessesByName('CSPL-Director').Length) { throw 'Director is running' }

Add-Type -Name Desktop -Namespace Acceptance -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll", CharSet=System.Runtime.InteropServices.CharSet.Unicode)]
public static extern System.IntPtr FindWindow(System.IntPtr kind, string title);
'@
$names = 'CSPL 导播台', 'SENN Studio', 'CSPL-Director'
foreach ($caption in $names + @('CSPL · 迷你台', 'SENN Studio · 迷你台')) {
  if ([Acceptance.Desktop]::FindWindow([IntPtr]::Zero, $caption) -ne [IntPtr]::Zero) { throw "Existing window $caption" }
}

# HKCU\Software can be shared by both registry views. Check each visible record.
$guid = 'cf418146-869f-508c-b5c1-ea21733a34d6'
$uninstall = 'Software\Microsoft\Windows\CurrentVersion\Uninstall'
$records = @(
  foreach ($hive in 'CurrentUser', 'LocalMachine') {
    foreach ($view in 'Registry64', 'Registry32') {
      $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey($hive, $view)
      $install = $base.OpenSubKey("Software\$guid")
      $entry = $base.OpenSubKey("$uninstall\$guid")
      $apps = $base.OpenSubKey($uninstall)
      if ($apps) {
        foreach ($id in $apps.GetSubKeyNames()) {
          if ($id -eq $guid) { continue }
          $other = $apps.OpenSubKey($id)
          if ($other -and $other.GetValue('DisplayName') -match '^(SENN Studio|CSPL 导播台|CSPL-Director)( |$)') {
            throw "Existing registration $hive $view $id"
          }
        }
      }
      if (!$install -and !$entry) { continue }
      if ($hive -ne 'CurrentUser' -or !$install -or !$entry -or $install.GetValue('MenuDirectory')) {
        throw "Unexpected registration $hive $view"
      }
      @{
        view = $view
        dir = $install.GetValue('InstallLocation')
        name = $install.GetValue('ShortcutName')
        display = $entry.GetValue('DisplayName')
        version = $entry.GetValue('DisplayVersion')
        icon = $entry.GetValue('DisplayIcon')
        remove = $entry.GetValue('UninstallString')
        quiet = $entry.GetValue('QuietUninstallString')
      }
    }
  }
)
$shell = New-Object -ComObject WScript.Shell
$folders = New-Object -ComObject Shell.Application
$links = @(
  foreach ($kind in 'DesktopDirectory', 'Programs', 'CommonDesktopDirectory', 'CommonPrograms') {
    $dir = [Environment]::GetFolderPath($kind, 'DoNotVerify')
    if (!$dir -or $dir -notmatch '^C:\\(Users\\(runneradmin|Public)|ProgramData)\\') { throw "Unexpected shell folder $kind" }
    for ($parent = [IO.DirectoryInfo]::new($dir); $parent; $parent = $parent.Parent) {
      if ($parent.Exists -and ($parent.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw "Redirected $kind" }
    }
    foreach ($name in $names) {
      $path = Join-Path $dir "$name.lnk"
      if (!(Test-Path -LiteralPath $path)) { continue }
      $item = Get-Item -LiteralPath $path -Force
      if ($item.PSIsContainer -or $item.LinkType) { throw "Invalid shortcut $path" }
      $shortcut = $folders.NameSpace($dir).ParseName("$name.lnk")
      if (!$shortcut.IsLink -or $shortcut.Path -cne $path) { throw "Unexpected shortcut item $kind $name" }
      if ($shortcut.ExtendedProperty('System.AppUserModel.ID') -ne 'org.cspl.director') { throw "Unexpected App ID $path" }
      # Read the Shell item that supplied the App ID. Compare WScript on the same file without logging paths or arguments.
      $link = $shortcut.GetLink
      $target = $link.Path
      $arguments = $link.Arguments
      $wsh = $shell.CreateShortcut($path)
      $wshTarget = $wsh.TargetPath
      $sameTarget = $target -ceq $wshTarget
      $noArgs = $arguments -ceq ''
      $wshNoArgs = $wsh.Arguments -ceq ''
      [Console]::Error.WriteLine("Shortcut $kind $name GetLinkEmpty=$($target -ceq '') WScriptEmpty=$($wshTarget -ceq '') " +
        "SameTarget=$sameTarget GetLinkNoArgs=$noArgs WScriptNoArgs=$wshNoArgs")
      if (!$noArgs -or !$wshNoArgs) { throw "Unexpected shortcut arguments $kind $name" }
      if ($wshTarget -cne '' -and !$sameTarget) { throw "Conflicting shortcut targets $kind $name" }
      @{ kind = $kind; name = $name; target = $target; arguments = $arguments }
    }
  }
)

# Hold one real HWND without starting a director process. NSIS can terminate apps before customUnInit.
if ($Title) {
  Add-Type -AssemblyName System.Windows.Forms
  $form = [System.Windows.Forms.Form]::new()
  $form.Text = $Title
  if ($form.Handle -ne [Acceptance.Desktop]::FindWindow([IntPtr]::Zero, $Title)) { throw "No HWND for $Title" }
}
$state = @{ records = $records; links = $links; title = $Title } | ConvertTo-Json -Compress
[Console]::WriteLine($state)
if ($Title) {
  $null = [Console]::ReadLine()
  if ($form.Handle -ne [Acceptance.Desktop]::FindWindow([IntPtr]::Zero, $Title)) { throw "Lost HWND for $Title" }
  $form.Dispose()
}
