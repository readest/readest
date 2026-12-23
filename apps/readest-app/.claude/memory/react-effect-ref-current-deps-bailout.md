---
name: react-effect-ref-current-deps-bailout
description: An effect keyed on ref.current is lost for good when React bails out of the render that first sees the element; CDP recipe to trace React effects in the minified Android build
metadata:
  node_type: memory
  type: reference
  originSessionId: 12369ce7-53e7-4973-ada2-acd51a3dab58
  modified: 2026-12-21T15:39:04.416Z
---

**Mechanism (found 2026-12-21, library pull-to-refresh dead after a cold start):**
`useEffect(..., [ref.current])` where a *child's passive effect* fills the ref
(Virtuoso's `scrollerRef`). The next parent render reads the element, so the hook records
deps `[el]` with HasEffect. But if that render bails out (`didReceiveUpdate=false`: a
state set and set back, or a store update that ends up equal), `bailoutHooks` clears the
Passive flag and restores the old effect queue, *keeping the new hook state*. Every later
render compares `[el]` to `[el]`, so the effect never runs. A real state-change render
would have attached it. Fix: hold the element in state (`useState` + pass the setter as
the callback ref). A ref owned and attached by the same component (GroupItem's
`scrollContainerRef`) is not affected. Returning from the reader "fixes" it because the
library's effects re-run when the route comes back. Fixed in #9213 (ac52e286e, merged 2026-12-21).

**CDP tracing recipe (Android devtools build, no rebuild):**
- `Debugger.enable`, collect `scriptParsed` URLs, `Debugger.getScriptSource`, regex the
  minified code, then `Debugger.setBreakpointByUrl` with
  `condition: "console.log('TRACE ...'), false"` as a logpoint. Read
  `Runtime.consoleAPICalled`. Breakpoints die with the CDP client, so set them and
  `Page.reload` in the same session.
- Fiber probe: `el[Object.keys(el).find(k => k.startsWith('__reactFiber'))]`, walk
  `.return` to the component (minified name, e.g. `nU` = LibraryPageContent), then walk
  `memoizedState`/`.next`. An effect hook is `{tag, create, deps, inst}`: tag 9 =
  Passive|HasEffect, tag 8 = Passive. `inst.destroy === undefined` means its create
  returned early. Check both the fiber and `.alternate`.
- `DOMDebugger.getEventListeners({objectId})` lists the listeners actually on an element.
- `Page.addScriptToEvaluateOnNewDocument` hooks `addEventListener` before app code runs.

See [[cdp-android-webview-profiling]], [[feedback-always-verify-on-xiaomi]].
