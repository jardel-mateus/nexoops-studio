!include "MUI2.nsh"
!include "FileFunc.nsh"
!ifndef OUTPUT_FILE
  !error "OUTPUT_FILE is required"
!endif
!ifndef APPLY_SCRIPT
  !error "APPLY_SCRIPT is required"
!endif
!ifndef PAYLOAD_ZIP
  !error "PAYLOAD_ZIP is required"
!endif
Name "Nexo Ops — RC1 Patch Final"
Caption "Nexo Ops — Atualização RC1 Patch Final"
OutFile "${OUTPUT_FILE}"
RequestExecutionLevel admin
ShowInstDetails show
SetCompressor /SOLID lzma
!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "Atualização Nexo Ops RC1"
!define MUI_WELCOMEPAGE_TEXT "Aplica somente as correções do Dashboard, Orchestrator e shell sobre a instalação RC1 1.0.2. PostgreSQL, Redis, volumes, banco, contatos e sessões WhatsApp são preservados."
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_LANGUAGE "PortugueseBR"
Section "Aplicar RC1 Patch Final" SEC_UPDATE
  SetOutPath "$TEMP\NexoOps-RC1-Patch-Final"
  File /oname=apply-rc1-patch-final.ps1 "${APPLY_SCRIPT}"
  File /oname=rc1-patch-final-payload.zip "${PAYLOAD_ZIP}"
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/SELFTEST" $R1
  IfErrors normal_update
  DetailPrint "Executando SELFTEST sem alterar a instalação..."
  StrCpy $R2 "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
  IfFileExists "$R2" selftest_ready selftest_fallback
  selftest_fallback:
    StrCpy $R2 "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
  selftest_ready:
    nsExec::ExecToLog '"$R2" -NoLogo -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "$TEMP\NexoOps-RC1-Patch-Final\apply-rc1-patch-final.ps1" -PayloadZip "$TEMP\NexoOps-RC1-Patch-Final\rc1-patch-final-payload.zip" -SelfTest'
    Pop $0
    StrCmp $0 "0" done
    MessageBox MB_ICONSTOP|MB_OK "O SELFTEST do patch falhou. Nenhuma instalação foi alterada."
    Abort
  normal_update:
    DetailPrint "Executando atualização preservando os dados persistentes..."
    StrCpy $R2 "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
    IfFileExists "$R2" normal_ready normal_fallback
  normal_fallback:
    StrCpy $R2 "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
  normal_ready:
    nsExec::ExecToLog '"$R2" -NoLogo -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "$TEMP\NexoOps-RC1-Patch-Final\apply-rc1-patch-final.ps1" -PayloadZip "$TEMP\NexoOps-RC1-Patch-Final\rc1-patch-final-payload.zip"'
    Pop $0
    StrCmp $0 "0" done
    MessageBox MB_ICONSTOP|MB_OK "A atualização falhou e executou rollback. Consulte %TEMP%\nexoops-rc1-patch-final.log."
    Abort
  done:
    DetailPrint "RC1 Patch Final concluído com preservação de dados."
SectionEnd
