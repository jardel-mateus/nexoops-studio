!include "MUI2.nsh"
!ifndef OUTPUT_FILE
  !error "OUTPUT_FILE is required"
!endif
!ifndef APPLY_SCRIPT
  !error "APPLY_SCRIPT is required"
!endif
!ifndef PAYLOAD_ZIP
  !error "PAYLOAD_ZIP is required"
!endif
Name "Nexo Ops — Contatos por slot e estabilidade da Central"
Caption "Nexo Ops — Atualização cirúrgica"
OutFile "${OUTPUT_FILE}"
RequestExecutionLevel admin
ShowInstDetails show
SetCompressor /SOLID lzma
!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "Atualização Nexo Ops"
!define MUI_WELCOMEPAGE_TEXT "Corrige carregamento da Central, posição do scroll e contatos por slot. Banco, PostgreSQL, Redis, volumes e sessões WhatsApp são preservados."
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_LANGUAGE "PortugueseBR"
Section "Aplicar atualização" SEC_UPDATE
  SetOutPath "$TEMP\NexoOps-Contact-Names-Slot-Fix2"
  File /oname=apply-contact-names-slot-fix2.ps1 "${APPLY_SCRIPT}"
  File /oname=contact-names-slot-fix2-payload.zip "${PAYLOAD_ZIP}"
  DetailPrint "Validando e aplicando somente Dashboard e Orchestrator..."
  StrCpy $R2 "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
  IfFileExists "$R2" normal_ready normal_fallback
  normal_fallback:
    StrCpy $R2 "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
  normal_ready:
    nsExec::ExecToLog '"$R2" -NoLogo -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "$TEMP\NexoOps-Contact-Names-Slot-Fix2\apply-contact-names-slot-fix2.ps1" -PayloadZip "$TEMP\NexoOps-Contact-Names-Slot-Fix2\contact-names-slot-fix2-payload.zip"'
    Pop $0
    StrCmp $0 "0" done
    MessageBox MB_ICONSTOP|MB_OK "A atualização falhou e executou rollback. Consulte %TEMP%\nexoops-contact-names-slot-fix2.log."
    Abort
  done:
    DetailPrint "Atualização concluída."
SectionEnd
