; Build from this directory with makensis /INPUTCHARSET UTF8 workspace-codex-setup.nsi.
; The Workbench copies connection details to the clipboard when downloading this installer.
Unicode true
RequestExecutionLevel user
Name "Workspace Codex Connector"
OutFile "workspace-codex-setup.exe"
InstallDir "$LOCALAPPDATA\Programs\Workspace Codex Connector"
AutoCloseWindow true
ShowInstDetails show

!include "MUI2.nsh"
!include "TextFunc.nsh"
!define UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\WorkspaceCodexConnector"
!define POWERSHELL "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
!define SETUP_POWERSHELL '"${POWERSHELL}" -NoProfile -NonInteractive -STA -ExecutionPolicy Bypass'
!define PBS_MARQUEE 0x8
Var SetupSite

!define MUI_WELCOMEPAGE_TEXT "$(WelcomeText)"
!define MUI_PAGE_CUSTOMFUNCTION_SHOW ShowInstallButton
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "SimpChinese"

LangString WelcomeText ${LANG_ENGLISH} "Connect this Windows account to:$\r$\n$SetupSite$\r$\n$\r$\nClick Install to set up the connector and enable automatic startup. Setup replaces any previous Workspace connection on this account."
LangString WelcomeText ${LANG_SIMPCHINESE} "将当前 Windows 账户接入工作台：$\r$\n$SetupSite$\r$\n$\r$\n点击「安装」即可配置连接器和开机自启。安装会替换此账户中已有的 Workspace 连接。"
LangString InstallButton ${LANG_ENGLISH} "Install"
LangString InstallButton ${LANG_SIMPCHINESE} "安装"
LangString FinishText ${LANG_ENGLISH} "Installation complete. The connector is running in the background."
LangString FinishText ${LANG_SIMPCHINESE} "安装成功。连接器已在后台运行。"
LangString SetupFailed ${LANG_ENGLISH} "Setup did not finish. Copy the connection details from Connect this computer in Workspace and try again. Generate a new setup code if the previous code was used or expired. The connector log is in $PROFILE\.octop-codex."
LangString SetupFailed ${LANG_SIMPCHINESE} "安装未完成。请在工作台「接入本机」中复制接入信息后重试。如果接入码已使用或过期，请生成新接入码。连接器日志位于 $PROFILE\.octop-codex。"
LangString RemoveFailed ${LANG_ENGLISH} "The connector could not be removed. Close any running setup and try again."
LangString RemoveFailed ${LANG_SIMPCHINESE} "无法卸载连接器。请关闭正在运行的安装程序后重试。"

Function .onInit
    InitPluginsDir
    SetOutPath "$PLUGINSDIR"
    File "connect.ps1"
    nsExec::ExecToStack '${SETUP_POWERSHELL} -File "$PLUGINSDIR\connect.ps1" -ShowSetupSite'
    Pop $0
    Pop $SetupSite
    ${If} $0 != 0
    ${OrIf} $SetupSite == ""
        MessageBox MB_ICONSTOP "$(SetupFailed)" /SD IDOK
        SetErrorLevel 1
        Abort
    ${EndIf}
    ${TrimNewLines} $SetupSite $SetupSite
    StrCpy $0 $SetupSite
    System::Call 'kernel32::SetEnvironmentVariable(w "OCTOP_CODEX_SETUP_SITE", w r0)i'
FunctionEnd

Function ShowInstallButton
    SendMessage $mui.Button.Next ${WM_SETTEXT} 0 "STR:$(InstallButton)"
FunctionEnd

Section
    ${IfNot} ${Silent}
        ${NSD_AddStyle} $mui.InstFilesPage.ProgressBar ${PBS_MARQUEE}
        SendMessage $mui.InstFilesPage.ProgressBar ${PBM_SETMARQUEE} 1 0
    ${EndIf}
    nsExec::ExecToLog '${SETUP_POWERSHELL} -File "$PLUGINSDIR\connect.ps1" -Installer'
    Pop $0
    ${IfNot} ${Silent}
        SendMessage $mui.InstFilesPage.ProgressBar ${PBM_SETMARQUEE} 0 0
        ${NSD_RemoveStyle} $mui.InstFilesPage.ProgressBar ${PBS_MARQUEE}
    ${EndIf}
    ${If} $0 != 0
        DetailPrint "$(SetupFailed)"
        SetAutoClose false
        SetErrorLevel 1
        Abort
    ${EndIf}

    ClearErrors
    SetOutPath "$INSTDIR"
    SetOverwrite try
    File "connect.ps1"
    WriteUninstaller "$INSTDIR\Uninstall.exe"
    WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayName" "Workspace Codex Connector"
    WriteRegStr HKCU "${UNINSTALL_KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
    WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoModify" 1
    WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoRepair" 1
    ${If} ${Errors}
        DetailPrint "$(SetupFailed)"
        SetAutoClose false
        SetErrorLevel 1
        Abort
    ${EndIf}
    ${IfNot} ${Silent}
        SendMessage $mui.InstFilesPage.ProgressBar ${PBM_GETRANGE} 0 0 $0
        SendMessage $mui.InstFilesPage.ProgressBar ${PBM_SETPOS} $0 0
        !insertmacro MUI_HEADER_TEXT "$(MUI_TEXT_FINISH_TITLE)" "$(FinishText)"
        DetailPrint "$(FinishText)"
        Sleep 2500
    ${EndIf}
SectionEnd

Section "Uninstall"
    nsExec::ExecToLog '${SETUP_POWERSHELL} -File "$INSTDIR\connect.ps1" -Uninstall'
    Pop $0
    ${If} $0 != 0
        MessageBox MB_ICONSTOP "$(RemoveFailed)" /SD IDOK
        SetErrorLevel 1
        Abort
    ${EndIf}
    DeleteRegKey HKCU "${UNINSTALL_KEY}"
    Delete "$INSTDIR\connect.ps1"
    Delete "$INSTDIR\Uninstall.exe"
    RMDir "$INSTDIR"
SectionEnd
