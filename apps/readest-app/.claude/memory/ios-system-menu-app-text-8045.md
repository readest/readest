---
name: ios-system-menu-app-text-8045
description: "#8045 iOS: selected app text (Notebook dictionary, popups, AI) had no Copy menu because ContextMenuSuppressor hid it everywhere; fix lifts it per selection, latest document wins"
metadata:
  node_type: memory
  type: project
  originSessionId: cbc0e5cc-1571-435f-9749-6a650e60e5dd
  modified: 2026-11-28T08:45:12.587Z
---

#8045 (2026-11-28, reported on iOS 16.7 / 0.12.26): text in the Notebook's Dictionary tab could be selected but never copied on iOS. Cause: `ContextMenuSuppressor.swift` (from #4231) returned an empty edit menu for every non-editable selection in the WebView, not only book text. Android shows the system menu everywhere except while book/clone text is selected (#5427).

MERGED in #8050 (87abc5630, 2026-11-28): the native flag `ContextMenuSuppressor.suppressed` starts true and follows `set_selection_suppressed {target:'menu'}`. `useSystemSelectionMenu` (mounted in Providers) lifts it while the app document holds a selection outside `.footnote-popup` / `.paragraph-content` (the surfaces with Readest's own toolbar). Book frames (useTextSelector) and footnote popup frames set it again on their own user selections. Programmatic echoes (restoreSelectionRange, suppressNativeSelectionHandles) must leave it alone, or they hide the menu on app text selected meanwhile (CodeRabbit on #8050). Not verified on iOS 16.

**Why the two-sided design:** verified on the iOS 27.0 sim that selecting in the book leaves the app document's selection in place (invisible, but `getSelection()` still returns it, and no event fires there), and vice versa. A listener on one document alone would leave the menu lifted over book text. Default-off keeps the #4231 race safe: a late IPC can only hide the menu on app text, never flash it over the annotation toolbar.

**How to apply:** a new surface in the app document that draws its own selection toolbar must be added to `OWN_TOOLBAR_SELECTOR`, and a new iframe with selectable content must call `suppressSystemSelectionMenu(true)` on its selections.

Related: [[ios-selection-toolbar-flash-defer]], [[ios-sim-pwa-webclip-cli-recipe]], [[ios-worktree-device-build-gotchas]].
