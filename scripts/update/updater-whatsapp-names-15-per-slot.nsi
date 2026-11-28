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

Name "Nexo Ops — nomes do WhatsApp e envio 15+15"
Caption "Nexo Ops — correção de nomes, multi-envio e isolamento"
OutFile "${OUTPUT_FILE}"
RequestExecutionLevel admin
ShowInstDetails show
SetCompressor /SOLID lzma
InstallDir "$PROGRAMFILES64\NexoOps"

!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "Correção Nexo Ops"
!define MUI_WELCOMEPAGE_TEXT "Corrige o envio, os nomes oficiais do WhatsApp e o isolamento das contas, mantém o front visual original e carrega automaticamente o público por prefixo da conta/região. Escolha abaixo a pasta existente do Nexo Ops, inclusive em outro disco. Banco, contatos, Redis, sessões e QR do WhatsApp não são apagados nem desconectados."
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_LANGUAGE "PortugueseBR"

Section "Aplicar correção" SEC_UPDATE
  SetOutPath "$TEMP\NexoOps-WhatsApp-Names-Replies-r54"
  File /oname=apply-whatsapp-names-15-per-slot.ps1 "${APPLY_SCRIPT}"
  File /oname=whatsapp-names-replies-r54-payload.zip "${PAYLOAD_ZIP}"
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/SELFTEST" $R1
  IfErrors normal_update
  DetailPrint "Validando o pacote sem alterar a instalação..."
  StrCpy $R2 "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
  IfFileExists "$R2" selftest_ready selftest_fallback
  selftest_fallback:
    StrCpy $R2 "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
  selftest_ready:
    nsExec::ExecToLog '"$R2" -NoLogo -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "$TEMP\NexoOps-WhatsApp-Names-Replies-r54\apply-whatsapp-names-15-per-slot.ps1" -PayloadZip "$TEMP\NexoOps-WhatsApp-Names-Replies-r54\whatsapp-names-replies-r54-payload.zip" -SelfTest'
    Pop $0
    StrCmp $0 "0" done
    MessageBox MB_ICONSTOP|MB_OK "A validação falhou. Nenhuma instalação foi alterada."
    Abort
  normal_update:
    DetailPrint "Preparando as imagens antes de trocar o serviço..."
    StrCpy $R2 "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
    IfFileExists "$R2" update_ready update_fallback
  update_fallback:
    StrCpy $R2 "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
  update_ready:
    nsExec::ExecToLog '"$R2" -NoLogo -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "$TEMP\NexoOps-WhatsApp-Names-Replies-r54\apply-whatsapp-names-15-per-slot.ps1" -InstallDir "$INSTDIR" -PayloadZip "$TEMP\NexoOps-WhatsApp-Names-Replies-r54\whatsapp-names-replies-r54-payload.zip"'
    Pop $0
    StrCmp $0 "0" done
    MessageBox MB_ICONSTOP|MB_OK "A correção falhou e o Nexo Ops foi restaurado. Consulte o log em %ProgramData%\NexoOps\updates\whatsapp-names-15-per-slot.log."
    Abort
  done:
    DetailPrint "Correção concluída. Dados e sessões foram preservados."
SectionEnd
