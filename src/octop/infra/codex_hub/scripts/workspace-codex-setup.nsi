; Build from this directory with makensis /INPUTCHARSET UTF8 workspace-codex-setup.nsi.
; The dashboard appends a 512-byte footer with the server and enrollment code
; (or manual machine token). The installer passes these through its environment.
Unicode true
RequestExecutionLevel user
Name "Workspace Codex Connector"
OutFile "workspace-codex-setup.exe"
InstallDir "$LOCALAPPDATA\Programs\Workspace Codex Connector"

!include "MUI2.nsh"
!define UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\WorkspaceCodexConnector"
!define POWERSHELL "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"

!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TEXT "$(WelcomeText)"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_TEXT "$(FinishText)"
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "SimpChinese"

LangString WelcomeText ${LANG_ENGLISH} "Install the connector for this Windows account. Setup may ask you to sign in to Codex."
LangString WelcomeText ${LANG_SIMPCHINESE} "为当前 Windows 账户安装连接器。安装期间可能需要登录 Codex。"
LangString FinishText ${LANG_ENGLISH} "The connector is running in the background and will start automatically when you sign in to Windows. Check Workspace for its online status."
LangString FinishText ${LANG_SIMPCHINESE} "连接器已在后台启动。开机登录 Windows 后会自动运行。请在工作台查看上线状态。"
LangString InvalidSetup ${LANG_ENGLISH} "Download a new installer from Connect this computer in Workspace."
LangString InvalidSetup ${LANG_SIMPCHINESE} "请从工作台的「接入本机」重新下载安装包。"
LangString SetupFailed ${LANG_ENGLISH} "Setup did not finish. Check the connection or generate a new setup code in Workspace and retry. The connector log is in $PROFILE\.octop-codex."
LangString SetupFailed ${LANG_SIMPCHINESE} "安装未完成。请检查连接，或在工作台生成新的接入码后重试。连接器日志位于 $PROFILE\.octop-codex。"
LangString RemoveFailed ${LANG_ENGLISH} "The connector could not be removed. Close any running setup and try again."
LangString RemoveFailed ${LANG_SIMPCHINESE} "无法卸载连接器。请关闭正在运行的安装程序后重试。"

Function .onInit
    ClearErrors
    FileOpen $0 "$EXEPATH" r
    IfErrors invalid
    FileSeek $0 -512 END
    FileRead $0 $1
    FileRead $0 $2
    FileRead $0 $3
    FileClose $0
    StrCmp $1 "OCTOP-CODEX-SETUP-1$\n" 0 invalid
    StrCpy $2 $2 -1
    StrCpy $3 $3 -1
    StrCpy $4 $3 4
    System::Call 'kernel32::SetEnvironmentVariable(w "OCTOP_CODEX_SERVER", w r2)i'
    System::Call 'kernel32::SetEnvironmentVariable(w "OCTOP_CODEX_TOKEN", p 0)i'
    System::Call 'kernel32::SetEnvironmentVariable(w "OCTOP_CODEX_ENROLLMENT", p 0)i'
    ${If} $4 == "cxe_"
        System::Call 'kernel32::SetEnvironmentVariable(w "OCTOP_CODEX_ENROLLMENT", w r3)i'
    ${ElseIf} $4 == "cxn_"
        System::Call 'kernel32::SetEnvironmentVariable(w "OCTOP_CODEX_TOKEN", w r3)i'
    ${Else}
        Goto invalid
    ${EndIf}
    Return
invalid:
    MessageBox MB_ICONSTOP "$(InvalidSetup)" /SD IDOK
    SetErrorLevel 1
    Abort
FunctionEnd

Section
    InitPluginsDir
    SetOutPath "$PLUGINSDIR"
    File "connect.ps1"
    ClearErrors
    ExecWait '"${POWERSHELL}" -NoProfile -ExecutionPolicy Bypass -File "$PLUGINSDIR\connect.ps1" -Installer' $0
    ${If} ${Errors}
    ${OrIf} $0 != 0
        MessageBox MB_ICONSTOP "$(SetupFailed)" /SD IDOK
        SetErrorLevel 1
        Abort
    ${EndIf}

    SetOutPath "$INSTDIR"
    File "connect.ps1"
    WriteUninstaller "$INSTDIR\Uninstall.exe"
    WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayName" "Workspace Codex Connector"
    WriteRegStr HKCU "${UNINSTALL_KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
    WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoModify" 1
    WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoRepair" 1
SectionEnd

Section "Uninstall"
    ClearErrors
    ExecWait '"${POWERSHELL}" -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\connect.ps1" -Uninstall' $0
    ${If} ${Errors}
    ${OrIf} $0 != 0
        MessageBox MB_ICONSTOP "$(RemoveFailed)" /SD IDOK
        SetErrorLevel 1
        Abort
    ${EndIf}
    DeleteRegKey HKCU "${UNINSTALL_KEY}"
    Delete "$INSTDIR\connect.ps1"
    Delete "$INSTDIR\Uninstall.exe"
    RMDir "$INSTDIR"
SectionEnd
