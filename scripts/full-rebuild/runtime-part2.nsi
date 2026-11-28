Unicode true
!include LogicLib.nsh
Name "Nexo Ops — runtime complementar"
OutFile "${OUTPUT_FILE}"
InstallDir "$PROGRAMFILES64\NexoOps"
RequestExecutionLevel admin
ShowInstDetails show
SilentInstall normal

Section "Runtime"
  SetOutPath "$INSTDIR\resources\deploy\images"
  File /oname=nexoops-images.tar.gz.part2 "${PART_FILE}"
  File /oname=join-runtime.ps1 "${JOIN_FILE}"
  ExecWait '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\resources\deploy\images\join-runtime.ps1"' $0
  ${If} $0 != 0
    MessageBox MB_ICONSTOP "Não foi possível concluir o runtime. Execute novamente este instalador após instalar a plataforma base."
    Abort
  ${EndIf}
SectionEnd
