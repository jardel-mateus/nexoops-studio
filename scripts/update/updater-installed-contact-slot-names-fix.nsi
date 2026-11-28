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
Name "Nexo Ops — Contact Slot / Names Fix"
Caption "Nexo Ops — Atualização de contatos por slot"
OutFile "${OUTPUT_FILE}"
RequestExecutionLevel admin
ShowInstDetails show
SetCompressor /SOLID lzma
!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "Atualização Nexo Ops"
!define MUI_WELCOMEPAGE_TEXT "Corrige somente o isolamento de contatos por WhatsApp/slot e a resolução de nomes. Dashboard, banco, Redis, volumes e sessões são preservados."
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_LANGUAGE "PortugueseBR"
Section "Aplicar delta" SEC_UPDATE
  SetOutPath "$TEMP\NexoOps-Contact-Slot-Names-Fix"
  File /oname=apply-contact-slot-names-fix.ps1 "${APPLY_SCRIPT}"
  File /oname=contact-slot-names-fix-payload.zip "${PAYLOAD_ZIP}"
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/SELFTEST" $R1
  IfErrors normal_update
  DetailPrint "Validando payload sem alterar a instalação..."
  StrCpy $R2 "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
  IfFileExists "$R2" selftest_ready selftest_fallback
  selftest_fallback:
    StrCpy $R2 "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
  selftest_ready:
    nsExec::ExecToLog '"$R2" -NoLogo -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "$TEMP\NexoOps-Contact-Slot-Names-Fix\apply-contact-slot-names-fix.ps1" -PayloadZip "$TEMP\NexoOps-Contact-Slot-Names-Fix\contact-slot-names-fix-payload.zip" -SelfTest'
    Pop $0
    StrCmp $0 "0" done
    MessageBox MB_ICONSTOP|MB_OK "O selftest falhou. Nenhuma instalação foi alterada."
    Abort
  normal_update:
    DetailPrint "Aplicando somente o delta do Orchestrator..."
    StrCpy $R2 "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
    IfFileExists "$R2" normal_ready normal_fallback
  normal_fallback:
    StrCpy $R2 "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
  normal_ready:
    nsExec::ExecToLog '"$R2" -NoLogo -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "$TEMP\NexoOps-Contact-Slot-Names-Fix\apply-contact-slot-names-fix.ps1" -PayloadZip "$TEMP\NexoOps-Contact-Slot-Names-Fix\contact-slot-names-fix-payload.zip"'
    Pop $0
    StrCmp $0 "0" done
    MessageBox MB_ICONSTOP|MB_OK "O delta foi recusado ou falhou; nenhum banco/sessão foi apagado. Consulte %TEMP%\nexoops-contact-slot-names-fix.log."
    Abort
  done:
    DetailPrint "Atualização concluída."
SectionEnd
