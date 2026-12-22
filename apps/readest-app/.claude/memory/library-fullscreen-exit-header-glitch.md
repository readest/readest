---
name: library-fullscreen-exit-header-glitch
description: "macOS library header stuck in full-screen layout after exiting full screen when the window is narrow (header 52px windowed vs 44px full screen); UNFIXED, unfiled as of 2026-12-18"
metadata:
  node_type: memory
  type: project
  originSessionId: 5bea55a2-b8d0-477d-8e87-453e56db2e73
  modified: 2026-12-18T10:37:50.111Z
---

Found 2026-12-18 while verifying #8935 on macOS 27.0.1, on both main (d903ca077) and the #8935 branch, with or without a reader window. When the library window is about 600px wide (LibraryHeader is 52px tall) and full screen is exited (AX or the green button), the header keeps its full-screen layout until a reload: the traffic lights overlap the search field, pl-16 is gone, and the in-app min/max/close buttons show. The native button frames are correct, so the Rust side is fine. At 1150px wide (header 44px both windowed and in full screen) it doesn't happen.

Likely cause: in `trafficLightStore`, `useTrafficLight`'s ResizeObserver calls `setTrafficLightVisibility` during the exit transition while `isFullscreen()` still returns true. That runs after `will-exit-fullscreen` has already reset the state, leaving `isTrafficLightVisible=false`. I reported it to the #8935 session; no issue filed yet.

**How to apply:** when fixing, reproduce at 600px wide, not the default window size. Related: [[desktop-dev-window-webdriver-recipe]]
