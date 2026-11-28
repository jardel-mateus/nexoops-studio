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

Name "Nexo Ops — nomes por WhatsApp e envio 15+15"
Caption "Nexo Ops — reparo da atualização"
OutFile "${OUTPUT_FILE}"
RequestExecutionLevel admin
ShowInstDetails show
SetCompressor /SOLID lzma
!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "Atualização Nexo Ops"
!define MUI_WELCOMEPAGE_TEXT "Aplica somente nomes isolados por WhatsApp e envio multi 15 por slot. Dashboard, banco, Redis, PostgreSQL, sessões e demais funções são preservados."
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_LANGUAGE "PortugueseBR"

Section "Aplicar delta" SEC_UPDATE
  SetOutPath "$TEMP\NexoOps-Names-Multi-Only"
  File /oname=apply-names-multi-only.ps1 "${APPLY_SCRIPT}"
  File /oname=names-multi-only-payload.zip "${PAYLOAD_ZIP}"
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/SELFTEST" $R1
  IfErrors normal_update
  DetailPrint "Validando o delta sem alterar a instalação..."
  StrCpy $R2 "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
  IfFileExists "$R2" selftest_ready selftest_fallback
  selftest_fallback:
    StrCpy $R2 "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
  selftest_ready:
    nsExec::ExecToLog '"$R2" -NoLogo -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "$TEMP\NexoOps-Names-Multi-Only\apply-names-multi-only.ps1" -PayloadZip "$TEMP\NexoOps-Names-Multi-Only\names-multi-only-payload.zip" -SelfTest'
    Pop $0
    StrCmp $0 "0" done
    MessageBox MB_ICONSTOP|MB_OK "O selftest falhou. Nenhuma instalação foi alterada."
    Abort
  normal_update:
    DetailPrint "Aplicando ou recuperando somente nomes por slot e envio 15+15..."
    StrCpy $R2 "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
    IfFileExists "$R2" normal_ready normal_fallback
  normal_fallback:
    StrCpy $R2 "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
  normal_ready:
    nsExec::ExecToLog '"$R2" -NoLogo -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "$TEMP\NexoOps-Names-Multi-Only\apply-names-multi-only.ps1" -PayloadZip "$TEMP\NexoOps-Names-Multi-Only\names-multi-only-payload.zip"'
    Pop $0
    StrCmp $0 "0" done
    MessageBox MB_ICONSTOP|MB_OK "A correção falhou e executou rollback. Consulte %TEMP%\nexoops-names-multi-only.log."
    Abort
  done:
    DetailPrint "Correção concluída."
SectionEnd
