---
name: ios-sim-real-keyboard-typing
description: "Type on the iOS simulator's on-screen keyboard to see auto-capitals, autocorrect and smart quotes as a user gets them; JS value sets and typeText may hide them"
metadata:
  type: reference
---

Used 2026-12-31 for the Proofread apostrophe report (typed "is not" was saved as "Is not", `colour` as `Color`).

- With a hardware keyboard attached the on-screen one is minimised: its keys exist in the tree but sit off-screen (y 925) and taps fail. Turn that off in the sim: `simctl spawn <udid> defaults write com.apple.keyboard.preferences AutomaticMinimizationEnabled -bool false`, then relaunch Safari. Set it back after.
- The driver ([[ios-sim-tap-driver-source]]) has no command for keys: add a case that taps `app.keyboards.keys["i"]` by `coordinate(withNormalizedOffset:)`, not `.tap()`. Labels are capitals while shift is on; the 123 key is `numbers`. If no keyboard is up the runner dies, and later fields read back empty: check `run.log` before reading a result.
- Remove the driver's `cmd` file before a restart, or it re-reads `quit`.
- The accessory bar's Next button moves down (y 512 to 539 on a 402x874 screen) when autocorrect is off, as the suggestion bar goes.
- Import in sim Safari: drop is off on mobile. Stub `HTMLInputElement.prototype.click` for file inputs, set `files`, call `onchange`, then click "Import Books".
- iOS 27.2 sims failed to boot that day ("Invalid argument"); 27.0 worked.
- `spellcheck=false` makes iOS type a straight `'`; without it the keyboard types `’`.
