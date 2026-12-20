; Only an explicit, successful inspection may allow installation or removal.
!macro requireIdle
  Pop $0
  Pop $1
  ${If} $0 == "0"
  ${AndIf} $1 == "busy"
    MessageBox MB_ICONSTOP|MB_OK "导播台或原安装目录仍在使用。请在停播后从托盘退出导播台，检查运行中的程序，再重试。" /SD IDOK
    SetErrorLevel 2
    Quit
  ${EndIf}
  ${If} $0 != "0"
  ${OrIf} $1 != "idle"
    MessageBox MB_ICONSTOP|MB_OK "无法确认进程状态，已停止操作。请检查 Windows PowerShell 和系统权限。" /SD IDOK
    SetErrorLevel 43
    Quit
  ${EndIf}
!macroend

!macro checkDirector
  FindWindow $0 "" "CSPL 导播台"
  ${If} $0 == 0
    FindWindow $0 "" "SENN Studio"
  ${EndIf}
  ${If} $0 == 0
    FindWindow $0 "" "CSPL · 迷你台"
  ${EndIf}
  ${If} $0 == 0
    FindWindow $0 "" "SENN Studio · 迷你台"
  ${EndIf}
  ${If} $0 != 0
    MessageBox MB_ICONSTOP|MB_OK "请先从托盘退出 SENN Studio（旧版名为 CSPL 导播台），再继续。" /SD IDOK
    Abort
  ${EndIf}
  nsExec::ExecToStack /TIMEOUT=10000 `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command "$$ErrorActionPreference='Stop'; if ([Diagnostics.Process]::GetProcessesByName('CSPL-Director').Length) { [Console]::Write('busy') } else { [Console]::Write('idle') }"`
  !insertmacro requireIdle
!macroend

; Overrides electron-builder's terminating check, including un.onInit /S.
!macro customCheckAppRunning
  !insertmacro checkDirector
  !ifndef BUILD_UNINSTALLER
    ; Recheck after the wizard, before uninstallOldVersion can run RC5.
    !insertmacro checkRegistered HKCU
    !insertmacro checkRegistered HKLM
  !endif
!macroend

!macro checkRegistered hive
  ReadRegStr $8 ${hive} "${INSTALL_REGISTRY_KEY}" InstallLocation
  ReadRegStr $9 ${hive} "${UNINSTALL_REGISTRY_KEY}" UninstallString
  !ifdef UNINSTALL_REGISTRY_KEY_2
    ${If} $9 == ""
      ReadRegStr $9 ${hive} "${UNINSTALL_REGISTRY_KEY_2}" UninstallString
    ${EndIf}
  !endif
  Call CheckPreviousFolder
!macroend

!macro customInit
  !insertmacro checkDirector
  !insertmacro checkRegistered HKCU
  !insertmacro checkRegistered HKLM
  IfSilent 0 +2
  Call CheckInstallFolder
!macroend

!macro rejectLocation
  MessageBox MB_ICONSTOP|MB_OK "安装位置记录缺失或不一致，已停止操作。请先检查原程序目录并备份资料。" /SD IDOK
  SetErrorLevel 42
  Quit
!macroend

!macro guardUninstallPath
  ${If} $8 == ""
    !insertmacro rejectLocation
  ${EndIf}
  GetFullPathName $0 "$8"
  GetFullPathName $1 "$INSTDIR"
  StrCpy $2 '"$INSTDIR\${UNINSTALL_FILENAME}"'
  StrLen $3 $2
  StrCpy $4 $9 $3
  StrCpy $5 $7 $3
  ${If} $4 != $2
    !insertmacro rejectLocation
  ${EndIf}
  ${If} $7 != ""
  ${AndIf} $5 != $2
    !insertmacro rejectLocation
  ${EndIf}
  ${If} $0 == ""
  ${OrIf} $0 != $1
    !insertmacro rejectLocation
  ${EndIf}
!macroend

!macro checkRemoval
  !insertmacro checkDirector
  ReadRegStr $8 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" InstallLocation
  ReadRegStr $9 SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" UninstallString
  ReadRegStr $7 SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" QuietUninstallString
  !insertmacro guardUninstallPath
  !insertmacro guardDestination
!macroend

!macro customUnInit
  !insertmacro checkRemoval
!macroend

!macro customUnInstall
  !insertmacro checkRemoval
!macroend

!macro guardDestination
    GetFullPathName $1 "$INSTDIR"
    System::Call 'shlwapi::PathIsPrefixW(w "$LOCALAPPDATA\CSPL-Director", w r1)i.r0'
    ${If} $0 != 0
      Goto reject
    ${EndIf}
    System::Call 'shlwapi::PathIsPrefixW(w r1, w "$LOCALAPPDATA\CSPL-Director")i.r0'
    ${If} $0 != 0
      Goto reject
    ${EndIf}
    StrCpy $5 0
    IfFileExists "$1\CSPL-Director.exe" 0 scan
    IfFileExists "$1\resources\app.asar" 0 reject
    StrCpy $5 1
    scan:
      FindFirst $3 $4 "$1\*.*"
    checkChild:
      StrCmp $4 "" inspected
      StrCmp $4 "." nextItem
      StrCmp $4 ".." nextItem
      StrCmp $5 0 rejectChild
      System::Call 'kernel32::GetFileAttributesW(w "$1\$4")i.r0'
      IntOp $2 $0 & 0x400
      StrCmp $2 0 +2
      Goto rejectChild
      IntOp $2 $0 & 0x10
      StrCmp $2 0 nextItem
      StrCmp $4 "locales" knownFolder
      StrCmp $4 "resources" knownFolder rejectChild
    knownFolder:
      FindFirst $6 $7 "$1\$4\*.*"
    checkFile:
      StrCmp $7 "" folderDone
      StrCmp $7 "." nextFile
      StrCmp $7 ".." nextFile
      System::Call 'kernel32::GetFileAttributesW(w "$1\$4\$7")i.r0'
      IntOp $2 $0 & 0x410
      StrCmp $2 0 nextFile
      FindClose $6
      Goto rejectChild
    nextFile:
      FindNext $6 $7
      Goto checkFile
    folderDone:
      FindClose $6
    nextItem:
      FindNext $3 $4
      Goto checkChild
    rejectChild:
      FindClose $3
      Goto reject
    inspected:
      FindClose $3
    checkParent:
      IfFileExists "$1\data\state.json" reject
      System::Call 'kernel32::GetFileAttributesW(w r1)i.r0'
      StrCmp $0 -1 parent
      IntOp $0 $0 & 0x400
      StrCmp $0 0 parent reject
    parent:
      StrCpy $2 $1
      ${GetParent} "$2" $1
      StrCmp $1 "" done
      StrCmp $1 $2 done checkParent
    reject:
      MessageBox MB_ICONSTOP|MB_OK "安装目录与资料重叠或包含其他目录。请使用独立的程序目录，先保留资料。" /SD IDOK
      SetErrorLevel 42
      Quit
    done:
      Nop
!macroend

!macro customPageAfterChangeDir
  Page custom VerifyDestination
  Function CheckInstallFolder
    !insertmacro guardDestination
  FunctionEnd

  Function CheckPreviousFolder
    ${If} $9 != ""
      ${If} $8 == ""
        !insertmacro rejectLocation
      ${EndIf}
      Push $9
      Call GetInQuotes
      Pop $9
      ${GetParent} "$9" $9
      GetFullPathName $0 "$8"
      GetFullPathName $1 "$9"
      ${If} $9 == ""
      ${OrIf} $0 == ""
      ${OrIf} $0 != $1
        !insertmacro rejectLocation
      ${EndIf}
    ${EndIf}
    ${If} $8 != ""
      ; RC5 matches even sibling paths sharing the prefix. Pass the path as data, never as script.
      System::Call 'kernel32::SetEnvironmentVariableW(w "SENN_PREVIOUS_DIR", w r8)i.r0'
      ${If} $0 == 0
        !insertmacro rejectLocation
      ${EndIf}
      nsExec::ExecToStack /TIMEOUT=10000 `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command "$$ErrorActionPreference='Stop'; $$dir=$$env:SENN_PREVIOUS_DIR; $$list=@(Get-CimInstance -ClassName Win32_Process); if (!$$dir -or !$$list.Count) { exit 1 }; foreach ($$p in $$list) { if ($$p.ExecutablePath -and $$p.ExecutablePath.StartsWith($$dir,'CurrentCultureIgnoreCase')) { [Console]::Write('busy'); exit 0 } }; [Console]::Write('idle')"`
      !insertmacro requireIdle
      Push $INSTDIR
      StrCpy $INSTDIR $8
      Call CheckInstallFolder
      Pop $INSTDIR
    ${EndIf}
  FunctionEnd

  Function VerifyDestination
    Call CheckInstallFolder
    Abort
  FunctionEnd
!macroend
