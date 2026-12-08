---
name: chrome-extension-drag-skips-dndkit
description: "Claude in Chrome's left_click_drag doesn't move dnd-kit sortables (Customize Toolbar); use taps there, or Playwright with stepped mouse moves"
metadata:
  node_type: memory
  type: reference
  originSessionId: 33c7eaac-8a0d-49f3-9783-ae5560229472
  modified: 2026-12-03T13:38:40.414Z
---

Claude in Chrome's `left_click_drag` jumps the pointer in one move. dnd-kit's PointerSensor (activation distance 8) needs further pointermoves after it activates, so nothing gets dragged. Seen 2026-12-03 in Customize Toolbar (#8266): dragging a Separator chip did nothing.

**How to apply:** when demoing or checking drag-and-drop in the user's Chrome, drive the tap path instead (Customize Toolbar: a tap moves a chip between rows, and positions come from `getBoundingClientRect` in JS). To check an actual drag, use headless Playwright with `page.mouse.move(..., { steps })`; that dragged correctly.
