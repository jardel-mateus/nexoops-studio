Unicode true
!include "MUI2.nsh"
!include "FileFunc.nsh"
!include "x64.nsh"
Name "Nexo Ops - Atualização 1.0.3"
OutFile "${OUTPUT}"
RequestExecutionLevel admin
SetCompressor zlib
VIProductVersion "1.0.3.0"
VIAddVersionKey /LANG=1046 "ProductName" "Nexo Ops Update"
VIAddVersionKey /LANG=1046 "ProductVersion" "1.0.3.0"
VIAddVersionKey /LANG=1046 "FileVersion" "1.0.3.0"
VIAddVersionKey /LANG=1046 "FileDescription" "Atualização offline do Nexo Ops existente"
VIAddVersionKey /LANG=1046 "LegalCopyright" "Nexo Ops"
!define MUI_ICON "${ICON}"
!define MUI_ABORTWARNING
!define MUI_CUSTOMFUNCTION_ABORT GuardAbort
!define MUI_WELCOMEPAGE_TITLE "Nexo Ops - Atualização 1.0.3"
!define MUI_WELCOMEPAGE_TEXT "Atualiza a instalação existente 1.0.2, preservando banco e autenticações WhatsApp.$\r$\n$\r$\nUm backup será criado antes da atualização. Não desligue o computador durante o processo."
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_TITLE "Nexo Ops atualizado para 1.0.3"
!define MUI_FINISHPAGE_TEXT "Atualização concluída e os quatro serviços estão saudáveis. O backup e o log foram preservados em ProgramData\NexoOps."
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_TEXT "Abrir Nexo Ops"
!define MUI_FINISHPAGE_RUN_FUNCTION OpenNexo
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_LANGUAGE "PortugueseBR"
Var Fixture
Var Inject
Var Updating
Function GuardAbort
  ${If} $Updating == "1"
    Abort
  ${EndIf}
FunctionEnd
Function .onInit
  ${GetParameters} $R0
  ${GetOptions} $R0 "/FIXTURE=" $Fixture
  ${GetOptions} $R0 "/FAILHEALTH" $R1
  IfErrors +2
  StrCpy $Inject "-InjectHealthFailure"
FunctionEnd
Function OpenNexo
  SetShellVarContext all
  ${If} $Fixture == ""
    Exec '"$PROGRAMFILES64\NexoOps\NexoOps.exe"'
  ${EndIf}
FunctionEnd
Section "Atualização"
  StrCpy $Updating "1"
  GetDlgItem $R8 $HWNDPARENT 2
  EnableWindow $R8 0
  InitPluginsDir
  SetOutPath "$PLUGINSDIR\payload"
  DetailPrint "Preparando atualização offline..."
  File /r "${PAYLOAD}\*"
  ${If} ${RunningX64}
    ${DisableX64FSRedirection}
  ${EndIf}
  ${If} $Fixture == ""
    nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "$PLUGINSDIR\payload\update.ps1" -Payload "$PLUGINSDIR\payload" -NoOpen'
  ${Else}
    nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "$PLUGINSDIR\payload\update.ps1" -Payload "$PLUGINSDIR\payload" -FixtureRoot "$Fixture" $Inject -NoOpen'
  ${EndIf}
  Pop $R0
  ${If} ${RunningX64}
    ${EnableX64FSRedirection}
  ${EndIf}
  ${If} $R0 != "0"
    StrCpy $R2 "A atualização não foi concluída. Consulte ProgramData\NexoOps\logs\update-1.0.3.log."
    IfFileExists "$PLUGINSDIR\payload\result.txt" 0 +4
    FileOpen $R3 "$PLUGINSDIR\payload\result.txt" r
    FileReadUTF16LE $R3 $R2
    FileClose $R3
    IfSilent +2
    MessageBox MB_ICONSTOP "$R2"
    SetErrorLevel 1
    Quit
  ${EndIf}
  SetErrorLevel 0
  StrCpy $Updating "0"
SectionEnd
