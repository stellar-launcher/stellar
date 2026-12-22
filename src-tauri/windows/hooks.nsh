; Lets Windows search and Win+R find "stellargames", and makes the desktop shortcut afresh so it never opens an older copy.
; An update leaves the desktop alone when the player removed the shortcut.

; Who made it, in the installer's own details like in Stellar's.
VIAddVersionKey "CompanyName" "Stellar"

; Stellar's own uninstall screens, made by `npm run app:build`. Without them Windows' list opens the plain uninstaller.
!define STELLAR_UNINSTALLER "${__FILEDIR__}\..\..\setup\target\uninstaller\stellar-uninstall.exe"

!macro NSIS_HOOK_POSTINSTALL
  !if /FileExists "${STELLAR_UNINSTALLER}"
    File "/oname=$INSTDIR\Uninstall Stellar.exe" "${STELLAR_UNINSTALLER}"
    WriteRegStr HKCU "${UNINSTKEY}" "UninstallString" "$\"$INSTDIR\Uninstall Stellar.exe$\""
    WriteRegStr HKCU "${UNINSTKEY}" "QuietUninstallString" "$\"$INSTDIR\uninstall.exe$\" /S"
  !endif
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\App Paths\stellargames.exe" "" "$INSTDIR\stellargames.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\App Paths\stellargames.exe" "Path" "$INSTDIR"
  ${If} $UpdateMode <> 1
  ${OrIf} ${FileExists} "$DESKTOP\Stellar.lnk"
    CreateShortcut "$DESKTOP\Stellar.lnk" "$INSTDIR\stellargames.exe"
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  Delete "$INSTDIR\Uninstall Stellar.exe"
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\App Paths\stellargames.exe"
!macroend
