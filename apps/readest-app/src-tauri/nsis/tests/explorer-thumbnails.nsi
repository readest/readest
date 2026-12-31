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
    ${If} $9 != "${EXPECTED}"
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
    ; Explicit preference survives reinstall and never overwrites another handler
    ; or claim extensions owned by another app / IExtractImage / ProgID provider.
    WriteRegDWORD HKCU "Software\Readest" "ExplorerThumbnails" 1

    ; Case 1: Readest is default for .epub, but the active ProgID has a third-party handler.
    WriteRegStr HKCR ".epub" "" "EPUB Document"
    WriteRegStr HKCR "EPUB Document\shell\open\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" "%1"'
    WriteRegStr HKCR "EPUB Document\ShellEx\${SHELL_THUMBNAIL_HANDLER}" "" "other-provider"
    !insertmacro NSIS_HOOK_POSTINSTALL
    !insertmacro ASSERT_VALUE HKCU "Software\Classes\.epub\ShellEx\${SHELL_THUMBNAIL_HANDLER}" "" "" "opt-in must not shadow ProgID provider when Readest is default"
    DeleteRegKey HKCR "EPUB Document\ShellEx"

    ; Case 2: Readest is default for .cbz, but CBX Shell owns IExtractImage.
    WriteRegStr HKCR ".cbz" "" "Readest.cbz"
    WriteRegStr HKCR ".cbz\ShellEx\{BB2E617C-0920-11d1-9A0B-00C04FC2D6C1}" "" "{9E6ECB90-5A61-42BD-B851-D3297D9C7F39}"
    !insertmacro NSIS_HOOK_POSTINSTALL
    !insertmacro ASSERT_VALUE HKCU "Software\Classes\.cbz\ShellEx\${SHELL_THUMBNAIL_HANDLER}" "" "" "opt-in must not shadow IExtractImage when Readest is default"
    DeleteRegKey HKCR ".cbz\ShellEx\{BB2E617C-0920-11d1-9A0B-00C04FC2D6C1}"
    !insertmacro NSIS_HOOK_POSTINSTALL
    !insertmacro ASSERT_VALUE HKCU "Software\Classes\.cbz\ShellEx\${SHELL_THUMBNAIL_HANDLER}" "" "${CLSID_READEST_THUMBNAIL}" "opt-in claims .cbz once IExtractImage is removed"

    ; Case 3: Another app is default for .cbz with no competing thumbnail handler.
    WriteRegStr HKCR ".cbz" "" "cbz"
    WriteRegStr HKCR "cbz\shell\open\command" "" '"C:\Other\opencomic.exe" "%1"'
    !insertmacro NSIS_HOOK_POSTINSTALL
    !insertmacro ASSERT_VALUE HKCU "Software\Classes\.cbz\ShellEx\${SHELL_THUMBNAIL_HANDLER}" "" "" "opt-in must not claim non-Readest default even without competing handlers"
    !insertmacro ASSERT_VALUE HKCU "Software\Classes\Readest.cbz\ShellEx\${SHELL_THUMBNAIL_HANDLER}" "" "${CLSID_READEST_THUMBNAIL}" "opt-in registers Readest.cbz ProgID thumbnails"
    !insertmacro ASSERT_VALUE HKCU "Software\Classes\Readest.md\ShellEx\${SHELL_THUMBNAIL_HANDLER}" "" "" "opt-in skips unsupported Readest.md ProgID thumbnails"

    ; Case 4: Readest is default for .epub with no competing handler; verify opt-in and reinstall.
    !insertmacro NSIS_HOOK_POSTINSTALL
    !insertmacro ASSERT_VALUE HKCU "Software\Classes\.epub\ShellEx\${SHELL_THUMBNAIL_HANDLER}" "" "${CLSID_READEST_THUMBNAIL}" "opt-in enables user thumbnails"
    !insertmacro ASSERT_VALUE HKCR ".pdf\ShellEx\${SHELL_THUMBNAIL_HANDLER}" "" "third-party-thumbnail" "opt-in preserves another provider"
    !insertmacro NSIS_HOOK_POSTINSTALL
    !insertmacro ASSERT_VALUE HKCU "Software\Classes\.epub\ShellEx\${SHELL_THUMBNAIL_HANDLER}" "" "${CLSID_READEST_THUMBNAIL}" "opt-in survives reinstall"

    ; Disable persists across updates, including removal of per-user opt-in slots.
    WriteRegDWORD HKCU "Software\Readest" "ExplorerThumbnails" 0
    ; An old machine registration can be hidden underneath the per-user opt-in.
    WriteRegStr HKLM "Software\Classes\.epub\ShellEx\${SHELL_THUMBNAIL_HANDLER}" "" "${CLSID_READEST_THUMBNAIL}"
    !insertmacro NSIS_HOOK_POSTINSTALL
    !insertmacro ASSERT_VALUE HKLM "Software\Classes\.epub\ShellEx\${SHELL_THUMBNAIL_HANDLER}" "" "" "upgrade removes hidden legacy machine slot"
    !insertmacro CHECK_EXTENSION ".epub"
    !insertmacro ASSERT_VALUE HKCR ".pdf\ShellEx\${SHELL_THUMBNAIL_HANDLER}" "" "third-party-thumbnail" "opt-out preserves another provider"
    !insertmacro ASSERT_VALUE HKCU "Software\Classes\Readest.cbz\ShellEx\${SHELL_THUMBNAIL_HANDLER}" "" "" "opt-out removes Readest.cbz thumbnails"

    ; Uninstall also removes an opted-in per-user slot for a machine install.
    WriteRegDWORD HKCU "Software\Readest" "ExplorerThumbnails" 1
    !insertmacro NSIS_HOOK_POSTINSTALL
    WriteRegStr HKCU "Software\Classes\.epub\ShellEx\${SHELL_THUMBNAIL_HANDLER}" "UserMetadata" "keep-user-value"
    WriteRegStr HKCU "Software\Classes\.epub\ShellEx\${SHELL_THUMBNAIL_HANDLER}\UserMetadata" "" "keep-user-subkey"
    !insertmacro NSIS_HOOK_PREUNINSTALL
    !insertmacro ASSERT_VALUE HKCU "Software\Classes\.epub\ShellEx\${SHELL_THUMBNAIL_HANDLER}" "UserMetadata" "keep-user-value" "uninstall preserves unrelated user values"
    !insertmacro ASSERT_VALUE HKCU "Software\Classes\.epub\ShellEx\${SHELL_THUMBNAIL_HANDLER}\UserMetadata" "" "keep-user-subkey" "uninstall preserves unrelated user subkeys"
    !insertmacro ASSERT_VALUE HKCU "Software\Classes\.epub\ShellEx\${SHELL_THUMBNAIL_HANDLER}" "" "" "uninstall removes opted-in thumbnails"
    !insertmacro ASSERT_VALUE HKCU "Software\Classes\Readest.cbz\ShellEx\${SHELL_THUMBNAIL_HANDLER}" "" "" "uninstall removes Readest.cbz thumbnails"
    !insertmacro ASSERT_VALUE HKCR ".epub\ShellEx\${SHELL_PREVIEW_HANDLER}" "" "" "uninstall removes own preview"
    !insertmacro ASSERT_VALUE HKCR ".pdf\ShellEx\${SHELL_THUMBNAIL_HANDLER}" "" "third-party-thumbnail" "uninstall preserves third-party thumbnail"
    !insertmacro ASSERT_VALUE HKCR ".pdf\ShellEx\${SHELL_PREVIEW_HANDLER}" "" "third-party-preview" "uninstall preserves third-party preview"
    FileWrite $8 "PASS: default off, upgrade migration, both scopes, opt-in, reinstall, opt-out, uninstall, third-party handlers$\r$\n"
    FileClose $8
SectionEnd
