Unicode true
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

Name "Nexo Ops — Emergency Fix 2"
Caption "Nexo Ops — Atualização Emergency Fix 2"
OutFile "${OUTPUT_FILE}"
RequestExecutionLevel admin
ShowInstDetails show
SetCompressor /SOLID lzma

!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "Atualização Nexo Ops Emergency Fix 2"
!define MUI_WELCOMEPAGE_TEXT "Este pacote aplica somente as correções do Dashboard, Orchestrator e shell do Nexo Ops sobre uma instalação existente. PostgreSQL, Redis, volumes, banco, contatos e sessões WhatsApp não são removidos."
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_LANGUAGE "PortugueseBR"

Section "Aplicar Emergency Fix 2" SEC_UPDATE
  SetOutPath "$TEMP\NexoOps-EmergencyFix3"
  File /oname=apply-emergencyfix3.ps1 "${APPLY_SCRIPT}"
  File /oname=emergencyfix3-payload.zip "${PAYLOAD_ZIP}"
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/SELFTEST" $R1
  IfErrors normal_update
  DetailPrint "Executando SELFTEST sem alterar a instalação..."
  StrCpy $R2 "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
  IfFileExists "$R2" selftest_powershell_ready selftest_powershell_fallback
selftest_powershell_fallback:
  StrCpy $R2 "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
selftest_powershell_ready:
  nsExec::ExecToLog '"$R2" -NoLogo -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "$TEMP\NexoOps-EmergencyFix3\apply-emergencyfix3.ps1" -PayloadZip "$TEMP\NexoOps-EmergencyFix3\emergencyfix3-payload.zip" -SelfTest'
  Pop $0
  StrCmp $0 "0" done
  MessageBox MB_ICONSTOP|MB_OK "O SELFTEST do payload falhou. Nenhuma instalação foi alterada."
  Abort
normal_update:
  DetailPrint "Executando atualização preservando os dados persistentes..."
  StrCpy $R2 "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
  IfFileExists "$R2" normal_powershell_ready normal_powershell_fallback
normal_powershell_fallback:
  StrCpy $R2 "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
normal_powershell_ready:
  nsExec::ExecToLog '"$R2" -NoLogo -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "$TEMP\NexoOps-EmergencyFix3\apply-emergencyfix3.ps1" -PayloadZip "$TEMP\NexoOps-EmergencyFix3\emergencyfix3-payload.zip"'
  Pop $0
  StrCmp $0 "0" done
  MessageBox MB_ICONSTOP|MB_OK "A atualização falhou e executou rollback. Consulte o log temporário do Nexo Ops."
  Abort
done:
  DetailPrint "Emergency Fix 2 finalizado com preservação de dados."
SectionEnd

