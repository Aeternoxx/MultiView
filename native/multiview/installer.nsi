Unicode true
RequestExecutionLevel user
!ifndef VERSION
!error "Supply VERSION"
!endif
!define PRODUCT "MultiView Native"
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\MultiViewNative"
Name "${PRODUCT} ${VERSION}"
OutFile "../../dist/MultiView-${VERSION}-setup.exe"
Icon "../../build/icon.ico"
InstallDir "$LOCALAPPDATA\Programs\MultiViewNative"
SetCompressor /FINAL zlib
ShowInstDetails show
Section
  Sleep 1500
  SetOutPath "$INSTDIR"
  File /r "../../dist/MultiView-${VERSION}-win64/*"
  WriteUninstaller "$INSTDIR\uninstall.exe"
  CreateShortcut "$SMPROGRAMS\MultiView Native.lnk" "$INSTDIR\bin\multiview.exe"
  CreateShortcut "$DESKTOP\MultiView Native.lnk" "$INSTDIR\bin\multiview.exe"
  WriteRegStr HKCU "${KEY}" "DisplayName" "${PRODUCT}"
  WriteRegStr HKCU "${KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${KEY}" "UninstallString" '"$INSTDIR\uninstall.exe"'
  Exec '"$INSTDIR\bin\multiview.exe"'
SectionEnd
Section "Uninstall"
  Delete "$SMPROGRAMS\MultiView Native.lnk"
  Delete "$DESKTOP\MultiView Native.lnk"
  Delete "$INSTDIR\bin\multiview.exe"
  Delete "$INSTDIR\bin\miniobs-worker.exe"
  Delete "$INSTDIR\bin\miniobs\miniobs-worker.exe"
  Delete "$INSTDIR\bin\miniobs\obs-amf-test.exe"
  Delete "$INSTDIR\bin\miniobs\obs-nvenc-test.exe"
  RMDir "$INSTDIR\bin\miniobs"
  Delete "$INSTDIR\bin\*.dll"
  RMDir "$INSTDIR\bin"
  RMDir /r "$INSTDIR\lib\gstreamer-1.0"
  RMDir "$INSTDIR\lib"
  RMDir /r "$INSTDIR\libexec\gstreamer-1.0"
  RMDir "$INSTDIR\libexec"
  RMDir /r "$INSTDIR\licenses"
  Delete "$INSTDIR\README.md"
  Delete "$INSTDIR\LICENSE"
  Delete "$INSTDIR\uninstall.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKCU "${KEY}"
SectionEnd
