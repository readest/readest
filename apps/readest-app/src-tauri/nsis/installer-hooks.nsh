; Readest NSIS Installer Hooks
; Registers/unregisters the thumbnail and preview handler DLL for Windows Explorer,
; and Readest under Open with for common formats

!include "LogicLib.nsh"

; CLSID for Readest Thumbnail Provider
!define CLSID_READEST_THUMBNAIL "{A1B2C3D4-E5F6-7890-ABCD-EF1234567890}"

; IThumbnailProvider Shell Extension Handler GUID
!define SHELL_THUMBNAIL_HANDLER "{e357fccd-a995-4576-b01f-234630154e96}"

; IExtractImage Shell Extension Handler GUID, the older thumbnail interface (e.g. CBX Shell)
!define SHELL_EXTRACT_IMAGE_HANDLER "{BB2E617C-0920-11d1-9A0B-00C04FC2D6C1}"

; IPreviewHandler Shell Extension Handler GUID
!define SHELL_PREVIEW_HANDLER "{8895b1c6-b41f-4c1c-a562-0d564250836f}"

; prevhost.exe, the surrogate process Explorer hosts preview handlers in
!define APPID_PREVHOST "{6d2b5079-2f0b-48dd-ab7f-97cec514d30b}"

!define PREVIEW_HANDLERS_KEY "Software\Microsoft\Windows\CurrentVersion\PreviewHandlers"

; Each extension has one slot per handler type. Claim it only when it is free or
; already ours, so we never replace another app's handler (e.g. Edge's PDF previewer).
!macro REGISTER_SHELLEX EXT HANDLER
    Push $0
    ReadRegStr $0 HKCR "${EXT}\ShellEx\${HANDLER}" ""
    ${If} $0 == ""
    ${OrIf} $0 == "${CLSID_READEST_THUMBNAIL}"
        WriteRegStr HKCR "${EXT}\ShellEx\${HANDLER}" "" "${CLSID_READEST_THUMBNAIL}"
    ${EndIf}
    Pop $0
!macroend

!macro UNREGISTER_SHELLEX EXT HANDLER
    Push $0
    ReadRegStr $0 HKCR "${EXT}\ShellEx\${HANDLER}" ""
    ${If} $0 == "${CLSID_READEST_THUMBNAIL}"
        DeleteRegValue HKCR "${EXT}\ShellEx\${HANDLER}" ""
    ${EndIf}
    Pop $0
!macroend

; Remove only our thumbnail slot, including a legacy installation-scope entry
; that may be hidden underneath a per-user registration. KEY is an extension or
; a class.
!macro REMOVE_THUMBNAIL ROOT KEY
    Push $0
    ReadRegStr $0 ${ROOT} "Software\Classes\${KEY}\ShellEx\${SHELL_THUMBNAIL_HANDLER}" ""
    ${If} $0 == "${CLSID_READEST_THUMBNAIL}"
        DeleteRegValue ${ROOT} "Software\Classes\${KEY}\ShellEx\${SHELL_THUMBNAIL_HANDLER}" ""
        DeleteRegKey /ifempty ${ROOT} "Software\Classes\${KEY}\ShellEx\${SHELL_THUMBNAIL_HANDLER}"
        DeleteRegKey /ifempty ${ROOT} "Software\Classes\${KEY}\ShellEx"
        DeleteRegKey /ifempty ${ROOT} "Software\Classes\${KEY}"
    ${EndIf}
    Pop $0
!macroend

; Set $1 to another app's thumbnail handler on KEY, if it has one.
!macro READ_OTHER_THUMBNAIL KEY
    ReadRegStr $0 HKCR "${KEY}\ShellEx\${SHELL_THUMBNAIL_HANDLER}" ""
    ${If} $0 == ""
    ${OrIf} $0 == "${CLSID_READEST_THUMBNAIL}"
        ReadRegStr $0 HKCR "${KEY}\ShellEx\${SHELL_EXTRACT_IMAGE_HANDLER}" ""
    ${EndIf}
    ${If} $0 != ""
        StrCpy $1 $0
    ${EndIf}
!macroend

; Thumbnails go on the classes that open files in Readest, never on an extension.
; Explorer asks a file's active class first, so ours run only while Readest is the
; default app and never hide another app's (#10210). Skipped when the user hasn't
; opted in, when CLASS isn't Readest's, or when another app already has a handler
; for its extensions (EXT2 repeats EXT1 for a class with one). Run after
; REGISTER_EXT. src/windows/explorer_thumbnails.rs has the same list of classes.
!macro REGISTER_THUMBNAIL CLASS EXT1 EXT2
    !insertmacro REMOVE_THUMBNAIL HKCU "${CLASS}"
    Push $0
    Push $1
    ReadRegStr $0 HKCR "${CLASS}\shell\open\command" ""
    ${If} $0 == '$INSTDIR\${MAINBINARYNAME}.exe "%1"'
    ${OrIf} $0 == '"$INSTDIR\${MAINBINARYNAME}.exe" "%1"'
        ReadRegDWORD $0 HKCU "Software\Readest" "ExplorerThumbnails"
        ${If} $0 == 1
            StrCpy $1 ""
            !insertmacro READ_OTHER_THUMBNAIL "${CLASS}"
            !insertmacro READ_OTHER_THUMBNAIL "${EXT1}"
            !insertmacro READ_OTHER_THUMBNAIL "SystemFileAssociations\${EXT1}"
            !insertmacro READ_OTHER_THUMBNAIL "${EXT2}"
            !insertmacro READ_OTHER_THUMBNAIL "SystemFileAssociations\${EXT2}"
            ${If} $1 == ""
                WriteRegStr HKCU "Software\Classes\${CLASS}\ShellEx\${SHELL_THUMBNAIL_HANDLER}" "" "${CLSID_READEST_THUMBNAIL}"
            ${EndIf}
        ${EndIf}
    ${EndIf}
    Pop $1
    Pop $0
!macroend

!macro REGISTER_EXT EXT
    !insertmacro UNREGISTER_SHELLEX "${EXT}" "${SHELL_THUMBNAIL_HANDLER}"
    !insertmacro REMOVE_THUMBNAIL SHCTX "${EXT}"
    !insertmacro REMOVE_THUMBNAIL HKCU "${EXT}"
    !insertmacro REGISTER_SHELLEX "${EXT}" "${SHELL_PREVIEW_HANDLER}"
!macroend

!macro UNREGISTER_EXT EXT
    !insertmacro UNREGISTER_SHELLEX "${EXT}" "${SHELL_THUMBNAIL_HANDLER}"
    !insertmacro REMOVE_THUMBNAIL SHCTX "${EXT}"
    !insertmacro REMOVE_THUMBNAIL HKCU "${EXT}"
    !insertmacro UNREGISTER_SHELLEX "${EXT}" "${SHELL_PREVIEW_HANDLER}"
!macroend

; .txt, .md, .pdf and .cbz usually belong to other apps, so Readest is only
; offered under Open with. tauri.windows.conf.json leaves them out of Tauri's
; file associations, which replace the extension's class (that renamed
; Explorer's New > Text Document, #8294). Earlier versions did replace it and
; kept the old class in "<CLASS>_backup": put it back, unless another app has
; since taken over the class name. When a reinstall has overwritten that backup
; with Readest's own class, use FALLBACK instead. CLASS itself stays until
; uninstall: choosing Readest under Open with > Always saved it as the user's
; choice for the extension.
!macro REGISTER_OPEN_WITH EXT DESCRIPTION CLASS FALLBACK
    Push $0
    ReadRegStr $0 SHCTX "Software\Classes\.${EXT}" ""
    ${If} $0 == "${CLASS}"
        ; Empty when the old uninstaller ("Uninstall before installing") removed it
        ReadRegStr $0 SHCTX "Software\Classes\${CLASS}\shell\open\command" ""
        ${If} $0 == ""
        ${OrIf} $0 == '$INSTDIR\${MAINBINARYNAME}.exe "%1"'
            ClearErrors
            ReadRegStr $0 SHCTX "Software\Classes\.${EXT}" "${CLASS}_backup"
            ${IfNot} ${Errors}
                ${If} $0 == "${CLASS}"
                    StrCpy $0 "${FALLBACK}"
                ${EndIf}
                ${If} $0 == ""
                    DeleteRegValue SHCTX "Software\Classes\.${EXT}" ""
                ${Else}
                    WriteRegStr SHCTX "Software\Classes\.${EXT}" "" "$0"
                ${EndIf}
                DeleteRegValue SHCTX "Software\Classes\.${EXT}" "${CLASS}_backup"
            ${EndIf}
        ${EndIf}
    ${EndIf}
    Pop $0
    WriteRegStr SHCTX "Software\Classes\Readest.${EXT}" "" "${DESCRIPTION}"
    WriteRegStr SHCTX "Software\Classes\Readest.${EXT}\DefaultIcon" "" "$INSTDIR\${MAINBINARYNAME}.exe,0"
    WriteRegStr SHCTX "Software\Classes\Readest.${EXT}\shell\open\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" "%1"'
    WriteRegStr SHCTX "Software\Classes\.${EXT}\OpenWithProgids" "Readest.${EXT}" ""
!macroend

!macro UNREGISTER_OPEN_WITH EXT CLASS
    DeleteRegValue SHCTX "Software\Classes\.${EXT}\OpenWithProgids" "Readest.${EXT}"
    DeleteRegKey SHCTX "Software\Classes\Readest.${EXT}"
    Push $0
    ReadRegStr $0 SHCTX "Software\Classes\${CLASS}\shell\open\command" ""
    ${If} $0 == '$INSTDIR\${MAINBINARYNAME}.exe "%1"'
        DeleteRegKey SHCTX "Software\Classes\${CLASS}"
    ${EndIf}
    Pop $0
!macroend

;------------------------------------------------------------------------------
; NSIS_HOOK_POSTINSTALL - Called after files are installed
;------------------------------------------------------------------------------
!macro NSIS_HOOK_POSTINSTALL
    DetailPrint "Registering Readest Thumbnail Provider..."

    ; Always do manual registration for reliability
    ; regsvr32 may fail silently if DLL can't find dependencies

    ; Register CLSID with full DLL path
    WriteRegStr HKCR "CLSID\${CLSID_READEST_THUMBNAIL}" "" "Readest Thumbnail Provider"
    WriteRegStr HKCR "CLSID\${CLSID_READEST_THUMBNAIL}\InprocServer32" "" "$INSTDIR\readest_thumbnail.dll"
    WriteRegStr HKCR "CLSID\${CLSID_READEST_THUMBNAIL}\InprocServer32" "ThreadingModel" "Apartment"

    ; CRITICAL: Disable process isolation - required because we use IInitializeWithItem, not IInitializeWithStream
    ; Without this, Windows runs the handler in an isolated process that can't load the DLL properly
    WriteRegDWORD HKCR "CLSID\${CLSID_READEST_THUMBNAIL}" "DisableProcessIsolation" 1

    ; The same class is the preview handler, hosted by prevhost.exe
    WriteRegStr HKCR "CLSID\${CLSID_READEST_THUMBNAIL}" "AppID" "${APPID_PREVHOST}"
    WriteRegStr HKCR "CLSID\${CLSID_READEST_THUMBNAIL}" "DisplayName" "Readest Preview Handler"
    WriteRegStr SHCTX "${PREVIEW_HANDLERS_KEY}" "${CLSID_READEST_THUMBNAIL}" "Readest Preview Handler"

    ; Register the preview handler on each extension
    !insertmacro REGISTER_EXT ".epub"
    !insertmacro REGISTER_EXT ".mobi"
    !insertmacro REGISTER_EXT ".azw"
    !insertmacro REGISTER_EXT ".azw3"
    !insertmacro REGISTER_EXT ".kf8"
    !insertmacro REGISTER_EXT ".fb2"
    !insertmacro REGISTER_EXT ".cbz"
    !insertmacro REGISTER_EXT ".cbr"
    !insertmacro REGISTER_EXT ".pdf"

    DetailPrint "Thumbnail provider registered successfully."

    !insertmacro REGISTER_OPEN_WITH "txt" "TXT file" "Text File" "txtfile"
    !insertmacro REGISTER_OPEN_WITH "md" "Markdown file" "Markdown Document" ""
    !insertmacro REGISTER_OPEN_WITH "pdf" "PDF file" "PDF Document" ""
    !insertmacro REGISTER_OPEN_WITH "cbz" "CBZ file" "CBZ Archive" ""

    !insertmacro REGISTER_THUMBNAIL "EPUB Document" ".epub" ".epub"
    !insertmacro REGISTER_THUMBNAIL "MOBI Document" ".mobi" ".mobi"
    !insertmacro REGISTER_THUMBNAIL "AZW Document" ".azw" ".azw3"
    !insertmacro REGISTER_THUMBNAIL "FB2 Document" ".fb2" ".fb2"
    !insertmacro REGISTER_THUMBNAIL "Readest.pdf" ".pdf" ".pdf"
    !insertmacro REGISTER_THUMBNAIL "Readest.cbz" ".cbz" ".cbz"
    !insertmacro REGISTER_THUMBNAIL "PDF Document" ".pdf" ".pdf"
    !insertmacro REGISTER_THUMBNAIL "CBZ Archive" ".cbz" ".cbz"
    !insertmacro REGISTER_THUMBNAIL "Applications\${MAINBINARYNAME}.exe" ".kf8" ".cbr"

    ; Refresh shell to apply changes - SHCNE_ASSOCCHANGED
    System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

;------------------------------------------------------------------------------
; NSIS_HOOK_PREUNINSTALL - Called before files are removed
;------------------------------------------------------------------------------
!macro NSIS_HOOK_PREUNINSTALL
    DetailPrint "Unregistering Readest Thumbnail Provider..."

    ; Remove CLSID
    DeleteRegKey HKCR "CLSID\${CLSID_READEST_THUMBNAIL}"
    DeleteRegValue SHCTX "${PREVIEW_HANDLERS_KEY}" "${CLSID_READEST_THUMBNAIL}"

    ; Remove our ShellEx handlers from extensions
    !insertmacro UNREGISTER_EXT ".epub"
    !insertmacro UNREGISTER_EXT ".mobi"
    !insertmacro UNREGISTER_EXT ".azw"
    !insertmacro UNREGISTER_EXT ".azw3"
    !insertmacro UNREGISTER_EXT ".kf8"
    !insertmacro UNREGISTER_EXT ".fb2"
    !insertmacro UNREGISTER_EXT ".cbz"
    !insertmacro UNREGISTER_EXT ".cbr"
    !insertmacro UNREGISTER_EXT ".pdf"

    !insertmacro REMOVE_THUMBNAIL HKCU "EPUB Document"
    !insertmacro REMOVE_THUMBNAIL HKCU "MOBI Document"
    !insertmacro REMOVE_THUMBNAIL HKCU "AZW Document"
    !insertmacro REMOVE_THUMBNAIL HKCU "FB2 Document"
    !insertmacro REMOVE_THUMBNAIL HKCU "Readest.pdf"
    !insertmacro REMOVE_THUMBNAIL HKCU "Readest.cbz"
    !insertmacro REMOVE_THUMBNAIL HKCU "PDF Document"
    !insertmacro REMOVE_THUMBNAIL HKCU "CBZ Archive"
    !insertmacro REMOVE_THUMBNAIL HKCU "Applications\${MAINBINARYNAME}.exe"

    !insertmacro UNREGISTER_OPEN_WITH "txt" "Text File"
    !insertmacro UNREGISTER_OPEN_WITH "md" "Markdown Document"
    !insertmacro UNREGISTER_OPEN_WITH "pdf" "PDF Document"
    !insertmacro UNREGISTER_OPEN_WITH "cbz" "CBZ Archive"

    ; Delete the DLL file
    Delete "$INSTDIR\readest_thumbnail.dll"

    ; Refresh shell
    System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend
