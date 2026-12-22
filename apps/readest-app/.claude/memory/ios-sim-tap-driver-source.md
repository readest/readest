---
name: ios-sim-tap-driver-source
description: Full source of the XCUITest tap driver for the iOS simulator; scratchpad copies get wiped, so rebuild from here in ~2 min
metadata:
  type: reference
---

Scratchpad copies of `simdriver/` are emptied by routine cleanup (found on 2026-12-08: dirs left, no files). Rebuilt for #8494 from this; used by [[ios-sim-pwa-webclip-cli-recipe]] and [[ios-sim-webview-drive-via-iwdp]].

`project.yml` (`xcodegen generate`): an app target `Host` (`type: application`, sources `Host/`, `GENERATE_INFOPLIST_FILE: YES`, `INFOPLIST_KEY_UILaunchScreen_Generation: YES`, `CODE_SIGNING_ALLOWED: NO`), and a `DriverUITests` target (`type: bundle.ui-testing`, depends on Host, `TEST_TARGET_NAME: Host`, same two settings), plus a scheme `DriverUITests` that tests it. `Host/App.swift` is a one-line SwiftUI `@main` app.

`DriverUITests/Driver.swift`: one `testLoop()` that polls `<dir>/cmd`. Line 1 is a sequence id, then one command per line: `tap x y`, `sleep s`, `quit`. It acks the id to `<dir>/ack`. A tap is `XCUIApplication(bundleIdentifier: "com.apple.springboard").coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: x, dy: y)).tap()`, in screen points.

Build: `xcodebuild build-for-testing -project SimDriver.xcodeproj -scheme DriverUITests -destination 'id=<UDID>' -derivedDataPath dd CODE_SIGN_IDENTITY=- CODE_SIGNING_REQUIRED=NO`; run the same command with `test-without-building` in the background. The runner takes the foreground: `simctl openurl` the page again afterwards.

Safari page coordinates on the iPhone 17 Pro sim (iOS 27.0, 402×874 pt): the page starts 62 pt down (screen y = page y + 62); Safari's bar sits at the bottom. The inspector eval needs `NO_PROXY='*'` for node's fetch to reach iwdp.

**`rawdrag x1 y1 x2 y2 duration hold`** (added for #8490): XCUICoordinate gestures wait for the app to go idle first ("Wait for app to idle", then "Check for interrupting elements", ~1.8 s even with `waitForQuiescence*` swizzled to no-ops), so they never land while the page is busy. Send the path straight to the private synthesizer instead:
`XCPointerEventPath` `alloc` → `initForTouchAtPoint:offset:` (from, 0), 30× `moveToPoint:atOffset:`, `liftUpAtOffset:` (duration + hold); `XCSynthesizedEventRecord` `initWithName:interfaceOrientation:` ("rawdrag", 1) → `addPointerEventPath:`; then `XCUIDevice.shared.perform("eventSynthesizer")` → `synthesizeEvent:completion:`, spinning the run loop until the completion fires. Call each selector via `method(for:)` cast to a `@convention(c)` typealias. The completion must be a `@convention(block) (Bool, NSError?) -> Void` variable passed as `unsafeBitCast(completion, to: AnyObject.self)` (with the typealias taking `AnyObject`); passing a closure literal crashes with "closure argument passed as @noescape to Objective-C has escaped". Points are screen points, as for `tap`. Recipe: [[ios-sim-main-thread-probes]].

**Pacing and pinch (2026-12-20, #9042, iPad sim iOS 27.2).** The synthesizer collapses a path whose points are closer than one frame: a 400 ms drag with 30 points arrived as touchstart + 1-2 moves + touchend within ~20 ms. Space points ≥ ~33 ms apart (`rawdrag … dur hold steps`, 12 steps for 400 ms) and it plays at 60 Hz with real interpolation. The lift offset must be strictly greater than the last move's (`hold` > 0), or XCTest throws "Events cannot be added to paths with decreasing offsets" and the runner dies. Pinch = two `makePath`s added to one `XCSynthesizedEventRecord` (`pinch ax ay bx by ax2 ay2 bx2 by2 dur hold steps`). From an inspector eval to the touchstart is 60-80 ms.
