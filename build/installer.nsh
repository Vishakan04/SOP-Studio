; Runs before electron-builder's own install logic. If a previous copy of the app is already
; on this machine (any version, per-user or per-machine install), ask the user to confirm and
; then run its uninstaller silently and wait for it to finish, so the new install never lands
; on top of leftover files from an old one.
!macro customInit
  ; ${UNINSTALL_REGISTRY_KEY} is the same GUID-derived key electron-builder itself writes the
  ; uninstall entry to (see multiUser.nsh) -- reusing it means this always matches the real
  ; install, in either per-user (HKCU) or per-machine (HKLM) form, with no guessing involved.
  ReadRegStr $R0 HKCU "${UNINSTALL_REGISTRY_KEY}" "UninstallString"
  ${If} $R0 == ""
    ReadRegStr $R0 HKLM "${UNINSTALL_REGISTRY_KEY}" "UninstallString"
  ${EndIf}

  ${If} $R0 != ""
    MessageBox MB_YESNO|MB_ICONQUESTION \
      "An existing installation of ${PRODUCT_NAME} was found.$\r$\n$\r$\nIt needs to be removed before the new version can be installed.$\r$\n$\r$\nUninstall the previous version now?" \
      IDYES sop_uninst_confirmed IDNO sop_uninst_declined

    sop_uninst_declined:
      Abort

    sop_uninst_confirmed:
      ClearErrors
      ExecWait '$R0 /S'
  ${EndIf}
!macroend
