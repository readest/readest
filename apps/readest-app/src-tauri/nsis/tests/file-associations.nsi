; Compile with Tauri's NSIS (nsis-3.11.zip, x86 stubs) and run as an administrator
; on a disposable Windows VM, never on your own machine: it rewrites the
; machine-wide .txt, .md, .pdf and .cbz classes. Tests the actual installer
; hooks. The result goes to file-associations-test.log.
Unicode true
Target x86-unicode
Name "Readest file association tests"
OutFile "file-associations-test.exe"
RequestExecutionLevel admin
SilentInstall silent
!define MAINBINARYNAME "readest"
!include "..\installer-hooks.nsh"

!macro FAIL MESSAGE
    FileWrite $8 "FAIL: ${MESSAGE}$\r$\n"
    FileClose $8
    SetErrorLevel 1
    Quit
!macroend

!macro ASSERT_VALUE ROOT KEY NAME EXPECTED MESSAGE
    ReadRegStr $9 ${ROOT} "${KEY}" "${NAME}"
    ${If} $9 != `${EXPECTED}`
        !insertmacro FAIL "${MESSAGE}: got '$9'"
    ${EndIf}
!macroend

!macro ASSERT_EXISTS ROOT KEY NAME MESSAGE
    ClearErrors
    ReadRegStr $9 ${ROOT} "${KEY}" "${NAME}"
    ${If} ${Errors}
        !insertmacro FAIL "${MESSAGE}"
    ${EndIf}
!macroend

!macro ASSERT_MISSING ROOT KEY NAME MESSAGE
    ClearErrors
    ReadRegStr $9 ${ROOT} "${KEY}" "${NAME}"
    ${IfNot} ${Errors}
        !insertmacro FAIL "${MESSAGE}: got '$9'"
    ${EndIf}
!macroend

; What Tauri's association wrote in earlier versions.
!macro LEGACY_ASSOCIATION EXT CLASS BACKUP
    WriteRegStr SHCTX "Software\Classes\.${EXT}" "" "${CLASS}"
    WriteRegStr SHCTX "Software\Classes\.${EXT}" "${CLASS}_backup" "${BACKUP}"
    WriteRegStr SHCTX "Software\Classes\${CLASS}" "" "Readest class"
    WriteRegStr SHCTX "Software\Classes\${CLASS}\shell\open\command" "" '$INSTDIR\${MAINBINARYNAME}.exe "%1"'
!macroend

!macro CHECK_OPEN_WITH ROOT EXT
    !insertmacro ASSERT_EXISTS ${ROOT} "Software\Classes\.${EXT}\OpenWithProgids" "Readest.${EXT}" ".${EXT}: Readest offered under Open with"
    !insertmacro ASSERT_VALUE ${ROOT} "Software\Classes\Readest.${EXT}\shell\open\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" "%1"' ".${EXT}: Readest class opens the file"
!macroend

Section
    SetRegView 64
    StrCpy $INSTDIR "C:\t\8294\Readest"
    FileOpen $8 "$EXEDIR\file-associations-test.log" w

    ; Machine install over 0.12.26 after a reinstall (#8294): the reinstall backed
    ; up Readest's own "Text File" over txtfile; .cbz belonged to a comic reader.
    SetShellVarContext all
    !insertmacro LEGACY_ASSOCIATION "txt" "Text File" "Text File"
    !insertmacro LEGACY_ASSOCIATION "md" "Markdown Document" ""
    !insertmacro LEGACY_ASSOCIATION "pdf" "PDF Document" ""
    !insertmacro LEGACY_ASSOCIATION "cbz" "CBZ Archive" "Comic Book (zip)"
    WriteRegStr HKLM "Software\Classes\.pdf\OpenWithProgids" "MSEdgePDF" ""
    !insertmacro NSIS_HOOK_POSTINSTALL
    !insertmacro ASSERT_VALUE HKLM "Software\Classes\.txt" "" "txtfile" ".txt: overwritten backup falls back to txtfile"
    !insertmacro ASSERT_VALUE HKLM "Software\Classes\.cbz" "" "Comic Book (zip)" ".cbz: previous default restored"
    !insertmacro ASSERT_MISSING HKLM "Software\Classes\.md" "" ".md: no default when there was none"
    !insertmacro ASSERT_MISSING HKLM "Software\Classes\.pdf" "" ".pdf: no default when there was none"
    !insertmacro ASSERT_MISSING HKLM "Software\Classes\.txt" "Text File_backup" ".txt: backup value removed"
    !insertmacro ASSERT_MISSING HKLM "Software\Classes\.cbz" "CBZ Archive_backup" ".cbz: backup value removed"
    ; A user who chose Readest with Open with > Always has the old class as their choice.
    !insertmacro ASSERT_VALUE HKLM "Software\Classes\CBZ Archive\shell\open\command" "" '$INSTDIR\${MAINBINARYNAME}.exe "%1"' "legacy CBZ Archive class kept for the user's choice"
    !insertmacro ASSERT_EXISTS HKLM "Software\Classes\.pdf\OpenWithProgids" "MSEdgePDF" ".pdf: other Open with entries kept"
    !insertmacro CHECK_OPEN_WITH HKLM "txt"
    !insertmacro CHECK_OPEN_WITH HKLM "md"
    !insertmacro CHECK_OPEN_WITH HKLM "pdf"
    !insertmacro CHECK_OPEN_WITH HKLM "cbz"
    FileWrite $8 "PASS: upgrade restores the defaults 0.12.26 took$\r$\n"

    ; Upgrade with Explorer thumbnails opted in: restored backup defaults must not
    ; leave an HKCU extension thumbnail slot shadowing the restored app's handler.
    WriteRegDWORD HKCU "Software\Readest" "ExplorerThumbnails" 1
    !insertmacro LEGACY_ASSOCIATION "pdf" "PDF Document" "Other.Pdf"
    WriteRegStr HKLM "Software\Classes\Other.Pdf\ShellEx\${SHELL_THUMBNAIL_HANDLER}" "" "other-pdf-provider"
    !insertmacro NSIS_HOOK_POSTINSTALL
    !insertmacro ASSERT_VALUE HKLM "Software\Classes\.pdf" "" "Other.Pdf" ".pdf: backup ProgID restored with thumbnails opted in"
    !insertmacro ASSERT_MISSING HKCU "Software\Classes\.pdf\ShellEx\${SHELL_THUMBNAIL_HANDLER}" "" ".pdf: no HKCU thumbnail slot shadows restored ProgID"
    DeleteRegValue HKCU "Software\Readest" "ExplorerThumbnails"
    DeleteRegKey HKLM "Software\Classes\Other.Pdf"
    DeleteRegValue HKLM "Software\Classes\.pdf" ""
    FileWrite $8 "PASS: upgrade with Explorer thumbnails keeps restored default unshadowed$\r$\n"

    ; "Uninstall before installing" runs 0.12.26's uninstaller first: it deletes
    ; the class and writes the overwritten backup back as the default.
    !insertmacro LEGACY_ASSOCIATION "txt" "Text File" "Text File"
    DeleteRegKey HKLM "Software\Classes\Text File"
    !insertmacro NSIS_HOOK_POSTINSTALL
    !insertmacro ASSERT_VALUE HKLM "Software\Classes\.txt" "" "txtfile" ".txt: restored after the old uninstaller ran"
    FileWrite $8 "PASS: upgrade after the old uninstaller$\r$\n"

    ; Fresh install and reinstall: other apps' defaults stay.
    WriteRegStr HKLM "Software\Classes\.pdf" "" "MSEdgePDF"
    !insertmacro NSIS_HOOK_POSTINSTALL
    !insertmacro NSIS_HOOK_POSTINSTALL
    !insertmacro ASSERT_VALUE HKLM "Software\Classes\.txt" "" "txtfile" ".txt: default kept"
    !insertmacro ASSERT_VALUE HKLM "Software\Classes\.pdf" "" "MSEdgePDF" ".pdf: default kept"
    !insertmacro ASSERT_VALUE HKLM "Software\Classes\.cbz" "" "Comic Book (zip)" ".cbz: default kept"
    !insertmacro CHECK_OPEN_WITH HKLM "txt"

    ; Another app's class that happens to share a legacy name is not Readest's.
    ; Installed after Readest, its own association backed up Readest's class.
    WriteRegStr HKLM "Software\Classes\.md" "" "Markdown Document"
    WriteRegStr HKLM "Software\Classes\.md" "Markdown Document_backup" "Markdown Document"
    WriteRegStr HKLM "Software\Classes\Markdown Document\shell\open\command" "" '"C:\Other\md.exe" "%1"'
    !insertmacro NSIS_HOOK_POSTINSTALL
    !insertmacro ASSERT_VALUE HKLM "Software\Classes\.md" "" "Markdown Document" ".md: another app's default kept"
    !insertmacro ASSERT_VALUE HKLM "Software\Classes\Markdown Document\shell\open\command" "" '"C:\Other\md.exe" "%1"' "another app's class kept"
    !insertmacro ASSERT_EXISTS HKLM "Software\Classes\.md" "Markdown Document_backup" ".md: another app's backup kept"
    DeleteRegValue HKLM "Software\Classes\.md" "Markdown Document_backup"
    FileWrite $8 "PASS: fresh install and reinstall keep other defaults$\r$\n"

    ; Uninstall removes only Readest's entries, the old classes included.
    WriteRegStr HKLM "Software\Classes\.txt\OpenWithProgids" "Other.txt" ""
    !insertmacro NSIS_HOOK_PREUNINSTALL
    !insertmacro ASSERT_MISSING HKLM "Software\Classes\.txt\OpenWithProgids" "Readest.txt" ".txt: Open with entry removed"
    !insertmacro ASSERT_MISSING HKLM "Software\Classes\Readest.txt\shell\open\command" "" "Readest.txt class removed"
    !insertmacro ASSERT_MISSING HKLM "Software\Classes\Readest.cbz\shell\open\command" "" "Readest.cbz class removed"
    !insertmacro ASSERT_EXISTS HKLM "Software\Classes\.txt\OpenWithProgids" "Other.txt" ".txt: other Open with entries kept"
    !insertmacro ASSERT_EXISTS HKLM "Software\Classes\.pdf\OpenWithProgids" "MSEdgePDF" ".pdf: other Open with entries kept on uninstall"
    !insertmacro ASSERT_VALUE HKLM "Software\Classes\.txt" "" "txtfile" ".txt: default kept on uninstall"
    !insertmacro ASSERT_MISSING HKLM "Software\Classes\Text File\shell\open\command" "" "legacy Text File class removed"
    !insertmacro ASSERT_MISSING HKLM "Software\Classes\CBZ Archive\shell\open\command" "" "legacy CBZ Archive class removed"
    !insertmacro ASSERT_VALUE HKLM "Software\Classes\Markdown Document\shell\open\command" "" '"C:\Other\md.exe" "%1"' "another app's class kept on uninstall"
    DeleteRegValue HKLM "Software\Classes\.txt\OpenWithProgids" "Other.txt"
    DeleteRegValue HKLM "Software\Classes\.md" ""
    DeleteRegKey HKLM "Software\Classes\Markdown Document"
    DeleteRegValue HKLM "Software\Classes\.pdf" ""
    FileWrite $8 "PASS: uninstall$\r$\n"

    ; Per-user install over 0.12.26: the user had no class of their own.
    SetShellVarContext current
    !insertmacro LEGACY_ASSOCIATION "txt" "Text File" ""
    !insertmacro NSIS_HOOK_POSTINSTALL
    !insertmacro ASSERT_MISSING HKCU "Software\Classes\.txt" "" ".txt: per-user default removed"
    !insertmacro ASSERT_VALUE HKCR ".txt" "" "txtfile" ".txt: machine default shows through"
    !insertmacro CHECK_OPEN_WITH HKCU "txt"
    !insertmacro NSIS_HOOK_PREUNINSTALL
    !insertmacro ASSERT_MISSING HKCU "Software\Classes\.txt\OpenWithProgids" "Readest.txt" ".txt: per-user Open with entry removed"
    !insertmacro ASSERT_MISSING HKCU "Software\Classes\Text File\shell\open\command" "" "per-user legacy Text File class removed"
    FileWrite $8 "PASS: per-user install and uninstall$\r$\n"
    FileClose $8
SectionEnd
