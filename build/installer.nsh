!include "LogicLib.nsh"

; Runs from the uninstaller only. Everything the app creates lives outside $INSTDIR, so the stock
; uninstaller knows none of it:
;   - Chromium's caches and the CLI shim under $APPDATA\<app>, which is the app's userData
;   - the PATH entry that Settings > Command line tool adds to HKCU, pointing at userData\bin
;   - $LOCALAPPDATA\<app>, which only earlier builds used after moving sessionData there
; Windows and macOS compare paths case-insensitively, so the "Pilot" in ${APP_FILENAME} also reaches
; the directories and PATH entry that builds before the rename created as "pilot".
; The settings under $PROFILE\.config\pilot are deliberately left behind: they are the user's own
; file in their own home directory, not a leftover of this installation, and losing them on a
; reinstall would be the worse outcome. They live there precisely so no installer step can reach them.

!macro customRemovePathEntry
  ; The same removal the app performs at runtime (see electron/main/cli-install.ts). The script is
  ; written to a file so that NSIS and PowerShell quoting never have to be nested.
  InitPluginsDir
  FileOpen $9 "$PLUGINSDIR\remove-path.ps1" w
  FileWrite $9 "$$k='HKCU:\Environment'$\r$\n"
  FileWrite $9 "$$p=(Get-Item $$k).GetValue('Path','',[Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)$\r$\n"
  FileWrite $9 "if ($$p) {$\r$\n"
  FileWrite $9 "  $$n=(@($$p -split ';') | Where-Object {$$_ -ne '$APPDATA\${APP_FILENAME}\bin'}) -join ';'$\r$\n"
  FileWrite $9 "  Set-ItemProperty -Path $$k -Name Path -Value $$n -Type ExpandString$\r$\n"
  FileWrite $9 "}$\r$\n"
  FileClose $9

  ; -Type ExpandString is deliberate: [Environment]::SetEnvironmentVariable would write REG_SZ and
  ; turn every %VAR% inside PATH into dead text. No WM_SETTINGCHANGE broadcast afterwards, unlike
  ; the runtime path: the directory is gone, so processes still holding a cached PATH simply report
  ; that the command does not exist, which is the wanted outcome anyway.
  nsExec::ExecToLog 'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\remove-path.ps1"'
  Pop $0
!macroend

!macro customUnInstall
  ; installSection.nsh runs this uninstaller whenever a copy is already installed, so an auto-update
  ; and a plain reinstall over the old version both land here. installUtil.nsh marks those runs with
  ; /KEEP_APP_DATA and _?= on the command line; a real uninstall started from Add/Remove Programs
  ; carries neither. That pair is the only dependable way to tell "replace the app" from "remove the
  ; app", and it is why nsis.deleteAppDataOnUninstall stays off: that option cannot tell them apart
  ; and would wipe the user's settings on a reinstall. Two markers are checked so that losing either
  ; one to an electron-builder change still cannot turn into data loss.
  ClearErrors
  ${GetParameters} $R0
  ${GetOptions} $R0 "/KEEP_APP_DATA" $R1

  ${If} ${Errors}
    ClearErrors
    ${GetOptions} $R0 "_?=" $R1

    ${If} ${Errors}
      RMDir /r "$APPDATA\${APP_FILENAME}"
      RMDir /r "$LOCALAPPDATA\${APP_FILENAME}"
      !insertmacro customRemovePathEntry
    ${EndIf}
  ${EndIf}
!macroend
