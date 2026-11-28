Unicode true
!include "MUI2.nsh"
!include "FileFunc.nsh"

Name "Nexo Ops — RC1 Repair2"
Caption "Nexo Ops — Atualização RC1 Repair2"
OutFile "C:\Users\Pc\Downloads\projetos\NexoOps-Desktop\dist-release\updates\NexoOps-1.0.2-RC1-Repair2-FIX.exe"
RequestExecutionLevel admin
ShowInstDetails show
SetCompressor /SOLID lzma

!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "Atualização Nexo Ops RC1 Repair2"
!define MUI_WELCOMEPAGE_TEXT "Este pacote aplica as correções sobre a instalação RC1 existente. PostgreSQL, Redis, volumes, contatos e sessões WhatsApp não são removidos. Feche o Nexo Ops antes de continuar."
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_LANGUAGE "PortugueseBR"

Section "Aplicar Repair2" SEC_UPDATE
  SetOutPath "$TEMP\NexoOps-RC1-Repair2-FIX"
  File /oname=apply-rc1-repair2.ps1 "C:\Users\Pc\AppData\Local\Temp\NexoOps-RC1-Repair2\apply-rc1-repair2.ps1"
  File /oname=rc1-repair2-payload.zip "C:\Users\Pc\AppData\Local\Temp\NexoOps-RC1-Repair2\rc1-repair2-payload.zip"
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
  nsExec::ExecToLog '"$R2" -NoLogo -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "$TEMP\NexoOps-RC1-Repair2-FIX\apply-rc1-repair2.ps1" -PayloadZip "$TEMP\NexoOps-RC1-Repair2-FIX\rc1-repair2-payload.zip" -SelfTest'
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
  nsExec::ExecToLog '"$R2" -NoLogo -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "$TEMP\NexoOps-RC1-Repair2-FIX\apply-rc1-repair2.ps1" -PayloadZip "$TEMP\NexoOps-RC1-Repair2-FIX\rc1-repair2-payload.zip"'
  Pop $0
  StrCmp $0 "0" done
  MessageBox MB_ICONSTOP|MB_OK "A atualização falhou e executou rollback. Consulte o log temporário do Nexo Ops."
  Abort
done:
  DetailPrint "Repair2 aplicado com preservação de dados."
SectionEnd
