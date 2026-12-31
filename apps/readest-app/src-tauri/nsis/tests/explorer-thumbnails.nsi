; Run with makensis, then execute under Windows or an isolated Wine prefix.
; Tests the actual installer hooks, not a copy of their registration logic.
Unicode true
Target amd64-unicode
Name "Readest Explorer registration tests"
OutFile "explorer-thumbnails-test.exe"
RequestExecutionLevel user
SilentInstall silent
!define MAINBINARYNAME "readest"
!include "..\installer-hooks.nsh"

!macro ASSERT_VALUE ROOT KEY NAME EXPECTED MESSAGE
    ReadRegStr $9 ${ROOT} "${KEY}" "${NAME}"
    ${If} $9 != `${EXPECTED}`
        FileWrite $8 "FAIL: ${MESSAGE}: got '$9'$\r$\n"
        FileClose $8
        SetErrorLevel 1
        Quit
    ${EndIf}
!macroend

!macro CHECK_EXTENSION EXT
    !insertmacro ASSERT_VALUE HKCR "${EXT}\ShellEx\${SHELL_THUMBNAIL_HANDLER}" "" "" "${EXT}: thumbnails must be off by default"
    !insertmacro ASSERT_VALUE HKCR "${EXT}\ShellEx\${SHELL_PREVIEW_HANDLER}" "" "${CLSID_READEST_THUMBNAIL}" "${EXT}: previews must remain registered"
!macroend

Section
    SetRegView 64
    SetShellVarContext current
    StrCpy $INSTDIR "$TEMP\readest-explorer-registration-test"
    FileOpen $8 "$EXEDIR\explorer-thumbnails-test.log" w
    DeleteRegValue HKCU "Software\Readest" "ExplorerThumbnails"

    ; A provider registered under a ProgID rather than directly on the extension.
    WriteRegStr HKCR ".epub" "" "Other.Epub"
    WriteRegStr HKCR "Other.Epub\ShellEx\${SHELL_THUMBNAIL_HANDLER}" "" "other-provider"
    !insertmacro NSIS_HOOK_POSTINSTALL
    !insertmacro CHECK_EXTENSION ".epub"
    !insertmacro CHECK_EXTENSION ".mobi"
    !insertmacro CHECK_EXTENSION ".azw"
    !insertmacro CHECK_EXTENSION ".azw3"
    !insertmacro CHECK_EXTENSION ".kf8"
    !insertmacro CHECK_EXTENSION ".fb2"
    !insertmacro CHECK_EXTENSION ".cbz"
    !insertmacro CHECK_EXTENSION ".cbr"
    !insertmacro CHECK_EXTENSION ".pdf"
    !insertmacro ASSERT_VALUE HKCR "Other.Epub\ShellEx\${SHELL_THUMBNAIL_HANDLER}" "" "other-provider" "ProgID provider preserved"

    FileWrite $8 "PASS: fresh install$\r$\n"
    ; Upgrade: remove only legacy Readest registrations, in either install scope.
    WriteRegStr HKCR ".epub\ShellEx\${SHELL_THUMBNAIL_HANDLER}" "" "${CLSID_READEST_THUMBNAIL}"
    WriteRegStr HKCR ".epub\ShellEx\${SHELL_THUMBNAIL_HANDLER}" "Unrelated" "keep-value"
    WriteRegStr HKCR ".epub\ShellEx\${SHELL_THUMBNAIL_HANDLER}\Unrelated" "" "keep-subkey"
    WriteRegStr HKCR ".pdf\ShellEx\${SHELL_THUMBNAIL_HANDLER}" "" "third-party-thumbnail"
    WriteRegStr HKCR ".pdf\ShellEx\${SHELL_PREVIEW_HANDLER}" "" "third-party-preview"
    !insertmacro NSIS_HOOK_POSTINSTALL
    !insertmacro CHECK_EXTENSION ".epub"
    !insertmacro ASSERT_VALUE HKCR ".pdf\ShellEx\${SHELL_THUMBNAIL_HANDLER}" "" "third-party-thumbnail" "third-party thumbnail preserved on upgrade"
    !insertmacro ASSERT_VALUE HKCR ".pdf\ShellEx\${SHELL_PREVIEW_HANDLER}" "" "third-party-preview" "third-party preview preserved on upgrade"
    SetShellVarContext all
    WriteRegStr HKLM "Software\Classes\.mobi\ShellEx\${SHELL_THUMBNAIL_HANDLER}" "" "${CLSID_READEST_THUMBNAIL}"
    !insertmacro NSIS_HOOK_POSTINSTALL
    !insertmacro ASSERT_VALUE HKLM "Software\Classes\.mobi\ShellEx\${SHELL_THUMBNAIL_HANDLER}" "" "" "machine legacy registration removed"

    !insertmacro ASSERT_VALUE HKCR ".epub\ShellEx\${SHELL_THUMBNAIL_HANDLER}" "Unrelated" "keep-value" "upgrade preserves unrelated values"
    !insertmacro ASSERT_VALUE HKCR ".epub\ShellEx\${SHELL_THUMBNAIL_HANDLER}\Unrelated" "" "keep-subkey" "upgrade preserves unrelated subkeys"
    FileWrite $8 "PASS: upgrade$\r$\n"
    ; Opt-in goes on the classes that open files in Readest, never on an extension,
    ; where it would hide the handlers of whichever app is the default (#10210).
    WriteRegDWORD HKCU "Software\Readest" "ExplorerThumbnails" 1
    WriteRegStr HKLM "Software\Classes\EPUB Document\shell\open\command" "" '$INSTDIR\${MAINBINARYNAME}.exe "%1"'
    WriteRegStr HKLM "Software\Classes\MOBI Document\shell\open\command" "" '"C:\Other\reader.exe" "%1"'
    ; CBX Shell on .cbz, and what an earlier version's opt-in left there.
    WriteRegStr HKLM "Software\Classes\.cbz\ShellEx\${SHELL_EXTRACT_IMAGE_HANDLER}" "" "{9E6ECB90-5A61-42BD-B851-D3297D9C7F39}"
    WriteRegStr HKCU "Software\Classes\.cbz\ShellEx\${SHELL_THUMBNAIL_HANDLER}" "" "${CLSID_READEST_THUMBNAIL}"
    !insertmacro NSIS_HOOK_POSTINSTALL
    !insertmacro ASSERT_VALUE HKCR ".cbz\ShellEx\${SHELL_THUMBNAIL_HANDLER}" "" "" "opt-in must not hide CBX Shell"
    !insertmacro ASSERT_VALUE HKCU "Software\Classes\EPUB Document\ShellEx\${SHELL_THUMBNAIL_HANDLER}" "" "${CLSID_READEST_THUMBNAIL}" "opt-in enables user thumbnails"
    !insertmacro ASSERT_VALUE HKCR "EPUB Document\shell\open\command" "" '$INSTDIR\${MAINBINARYNAME}.exe "%1"' "opt-in keeps the class's command"
    !insertmacro ASSERT_VALUE HKCR "MOBI Document\ShellEx\${SHELL_THUMBNAIL_HANDLER}" "" "" "opt-in skips another app's class"
    !insertmacro ASSERT_VALUE HKCR "Readest.cbz\ShellEx\${SHELL_THUMBNAIL_HANDLER}" "" "" "opt-in leaves .cbz to CBX Shell"
    !insertmacro ASSERT_VALUE HKCR "Readest.pdf\ShellEx\${SHELL_THUMBNAIL_HANDLER}" "" "" "opt-in leaves .pdf to its thumbnail provider"
    !insertmacro ASSERT_VALUE HKCR ".pdf\ShellEx\${SHELL_THUMBNAIL_HANDLER}" "" "third-party-thumbnail" "opt-in preserves another provider"
    !insertmacro CHECK_EXTENSION ".epub"
    !insertmacro CHECK_EXTENSION ".cbr"
    DeleteRegKey HKLM "Software\Classes\.cbz\ShellEx\${SHELL_EXTRACT_IMAGE_HANDLER}"
    !insertmacro NSIS_HOOK_POSTINSTALL
    !insertmacro ASSERT_VALUE HKCU "Software\Classes\EPUB Document\ShellEx\${SHELL_THUMBNAIL_HANDLER}" "" "${CLSID_READEST_THUMBNAIL}" "opt-in survives reinstall"
    !insertmacro ASSERT_VALUE HKCU "Software\Classes\Readest.cbz\ShellEx\${SHELL_THUMBNAIL_HANDLER}" "" "${CLSID_READEST_THUMBNAIL}" "opt-in covers .cbz once CBX Shell is gone"

    ; Disable persists across updates, including removal of per-user opt-in slots.
    WriteRegDWORD HKCU "Software\Readest" "ExplorerThumbnails" 0
    ; An old machine registration can be hidden underneath the per-user opt-in.
    WriteRegStr HKLM "Software\Classes\.epub\ShellEx\${SHELL_THUMBNAIL_HANDLER}" "" "${CLSID_READEST_THUMBNAIL}"
    !insertmacro NSIS_HOOK_POSTINSTALL
    !insertmacro ASSERT_VALUE HKLM "Software\Classes\.epub\ShellEx\${SHELL_THUMBNAIL_HANDLER}" "" "" "upgrade removes hidden legacy machine slot"
    !insertmacro CHECK_EXTENSION ".epub"
    !insertmacro ASSERT_VALUE HKCR ".pdf\ShellEx\${SHELL_THUMBNAIL_HANDLER}" "" "third-party-thumbnail" "opt-out preserves another provider"
    !insertmacro ASSERT_VALUE HKCR "EPUB Document\ShellEx\${SHELL_THUMBNAIL_HANDLER}" "" "" "opt-out removes thumbnails"
    !insertmacro ASSERT_VALUE HKCR "Readest.cbz\ShellEx\${SHELL_THUMBNAIL_HANDLER}" "" "" "opt-out removes .cbz thumbnails"

    ; Uninstall also removes an opted-in per-user slot for a machine install.
    WriteRegDWORD HKCU "Software\Readest" "ExplorerThumbnails" 1
    !insertmacro NSIS_HOOK_POSTINSTALL
    WriteRegStr HKCU "Software\Classes\EPUB Document\ShellEx\${SHELL_THUMBNAIL_HANDLER}" "UserMetadata" "keep-user-value"
    WriteRegStr HKCU "Software\Classes\EPUB Document\ShellEx\${SHELL_THUMBNAIL_HANDLER}\UserMetadata" "" "keep-user-subkey"
    !insertmacro NSIS_HOOK_PREUNINSTALL
    !insertmacro ASSERT_VALUE HKCU "Software\Classes\EPUB Document\ShellEx\${SHELL_THUMBNAIL_HANDLER}" "UserMetadata" "keep-user-value" "uninstall preserves unrelated user values"
    !insertmacro ASSERT_VALUE HKCU "Software\Classes\EPUB Document\ShellEx\${SHELL_THUMBNAIL_HANDLER}\UserMetadata" "" "keep-user-subkey" "uninstall preserves unrelated user subkeys"
    !insertmacro ASSERT_VALUE HKCU "Software\Classes\EPUB Document\ShellEx\${SHELL_THUMBNAIL_HANDLER}" "" "" "uninstall removes opted-in thumbnails"
    !insertmacro ASSERT_VALUE HKCU "Software\Classes\Readest.cbz\ShellEx\${SHELL_THUMBNAIL_HANDLER}" "" "" "uninstall removes .cbz thumbnails"
    !insertmacro ASSERT_VALUE HKCR ".epub\ShellEx\${SHELL_PREVIEW_HANDLER}" "" "" "uninstall removes own preview"
    !insertmacro ASSERT_VALUE HKCR ".pdf\ShellEx\${SHELL_THUMBNAIL_HANDLER}" "" "third-party-thumbnail" "uninstall preserves third-party thumbnail"
    !insertmacro ASSERT_VALUE HKCR ".pdf\ShellEx\${SHELL_PREVIEW_HANDLER}" "" "third-party-preview" "uninstall preserves third-party preview"
    FileWrite $8 "PASS: default off, upgrade migration, both scopes, opt-in, reinstall, opt-out, uninstall, third-party handlers$\r$\n"
    FileClose $8
SectionEnd
