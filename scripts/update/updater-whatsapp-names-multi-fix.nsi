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
Name "Nexo Ops — nomes do WhatsApp e envio multi"
Caption "Nexo Ops — atualização incremental"
OutFile "${OUTPUT_FILE}"
RequestExecutionLevel admin
ShowInstDetails show
SetCompressor /SOLID lzma
!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "Atualização Nexo Ops"
!define MUI_WELCOMEPAGE_TEXT "Aplica somente a correção de nomes por conta e do envio multi. Dashboard, banco, Redis, PostgreSQL e sessões WhatsApp são preservados."
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_LANGUAGE "PortugueseBR"
Section "Aplicar delta" SEC_UPDATE
  SetOutPath "$TEMP\NexoOps-WhatsApp-Names-Multi-Fix"
  File /oname=apply-whatsapp-visible-names.ps1 "${APPLY_SCRIPT}"
  File /oname=whatsapp-visible-names-payload.zip "${PAYLOAD_ZIP}"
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
    nsExec::ExecToLog '"$R2" -NoLogo -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "$TEMP\NexoOps-WhatsApp-Names-Multi-Fix\apply-whatsapp-visible-names.ps1" -PayloadZip "$TEMP\NexoOps-WhatsApp-Names-Multi-Fix\whatsapp-visible-names-payload.zip" -SelfTest'
    Pop $0
    StrCmp $0 "0" done
    MessageBox MB_ICONSTOP|MB_OK "O selftest falhou. Nenhuma instalação foi alterada."
    Abort
  normal_update:
    DetailPrint "Aplicando somente nomes por slot e envio multi..."
    StrCpy $R2 "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
    IfFileExists "$R2" normal_ready normal_fallback
  normal_fallback:
    StrCpy $R2 "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
  normal_ready:
    nsExec::ExecToLog '"$R2" -NoLogo -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "$TEMP\NexoOps-WhatsApp-Names-Multi-Fix\apply-whatsapp-visible-names.ps1" -PayloadZip "$TEMP\NexoOps-WhatsApp-Names-Multi-Fix\whatsapp-visible-names-payload.zip"'
    Pop $0
    StrCmp $0 "0" done
    MessageBox MB_ICONSTOP|MB_OK "A correção falhou e executou rollback. Consulte %TEMP%\\nexoops-whatsapp-visible-names-multi.log."
    Abort
  done:
    DetailPrint "Correção concluída."
SectionEnd
