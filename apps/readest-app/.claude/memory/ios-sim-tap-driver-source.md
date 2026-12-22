---
name: ios-sim-tap-driver-source
description: Full source of the XCUITest tap driver for the iOS simulator; scratchpad copies get wiped, so rebuild from here in ~2 min
metadata:
  type: reference
---

Scratchpad copies of `simdriver/` are emptied by routine cleanup (found on 2026-12-08: dirs left, no files). Rebuilt for #8494 from this; used by [[ios-sim-pwa-webclip-cli-recipe]] and [[ios-sim-webview-drive-via-iwdp]].

Run `xcodegen generate` on this `project.yml`:

```yaml
name: SimDriver
options:
  bundleIdPrefix: dev.simdriver
targets:
  Host:
    type: application
    platform: iOS
    deploymentTarget: "17.0"
    sources: [Host]
    settings:
      GENERATE_INFOPLIST_FILE: YES
      INFOPLIST_KEY_UILaunchScreen_Generation: YES
      CODE_SIGNING_ALLOWED: NO
  DriverUITests:
    type: bundle.ui-testing
    platform: iOS
    deploymentTarget: "17.0"
    sources: [DriverUITests]
    dependencies:
      - target: Host
    settings:
      TEST_TARGET_NAME: Host
      GENERATE_INFOPLIST_FILE: YES
      CODE_SIGNING_ALLOWED: NO
schemes:
  DriverUITests:
    build:
      targets:
        Host: all
        DriverUITests: [test]
    test:
      targets: [DriverUITests]
```

`Host/App.swift`:

```swift
import SwiftUI
@main struct HostApp: App { var body: some Scene { WindowGroup { Text("driver host") } } }
```

`DriverUITests/Driver.swift` polls `<dir>/cmd`. Line 1 is a sequence id, then one command per line; it acks the id and each result to `<dir>/ack`. Write the commands to a temporary file in `<dir>` and `mv` it to `cmd`: the loop reads an id only once, so a half-written file loses its commands. Points are screen points. Commands: `tap x y`, `rawdrag x1 y1 x2 y2 dur hold [steps]` (use it for a swipe), `pinch ax ay bx by ax2 ay2 bx2 by2 dur hold [steps]`, `press x y secs`, `orient p|l|r`, `home`, `sleep s`, `quit`. This is the 2026-12-20 driver; `press`, `orient` and `home` were added back on 2026-12-23 from [[ios-sim-pwa-webclip-cli-recipe]] and only type-checked, not run.

```swift
import XCTest

typealias InitTouch = @convention(c) (AnyObject, Selector, CGPoint, Double) -> AnyObject
typealias MoveTo = @convention(c) (AnyObject, Selector, CGPoint, Double) -> Void
typealias LiftUp = @convention(c) (AnyObject, Selector, Double) -> Void
typealias InitRecord = @convention(c) (AnyObject, Selector, NSString, Int) -> AnyObject
typealias AddPath = @convention(c) (AnyObject, Selector, AnyObject) -> Void
typealias Synthesize = @convention(c) (AnyObject, Selector, AnyObject, AnyObject) -> Void

final class Driver: XCTestCase {
  let dir = "<dir>"  // absolute path; holds cmd and ack

  func alloc(_ name: String) -> NSObject {
    let cls: AnyObject = NSClassFromString(name)!
    return cls.perform(NSSelectorFromString("alloc")).takeUnretainedValue() as! NSObject
  }

  // A touch path: down at points[0], moves through the rest over `duration`, lift after `hold` more.
  func synth(_ points: [CGPoint], duration: Double, hold: Double) -> String {
    return run([makePath(points, duration: duration, hold: hold)])
  }

  func makePath(_ points: [CGPoint], duration: Double, hold: Double) -> NSObject {
    let raw = alloc("XCPointerEventPath")
    let initSel = NSSelectorFromString("initForTouchAtPoint:offset:")
    let path = unsafeBitCast(raw.method(for: initSel), to: InitTouch.self)(raw, initSel, points[0], 0) as! NSObject
    let moveSel = NSSelectorFromString("moveToPoint:atOffset:")
    let move = unsafeBitCast(path.method(for: moveSel), to: MoveTo.self)
    let steps = points.count - 1
    if steps > 0 {
      for i in 1...steps { move(path, moveSel, points[i], duration * Double(i) / Double(steps)) }
    }
    let liftSel = NSSelectorFromString("liftUpAtOffset:")
    unsafeBitCast(path.method(for: liftSel), to: LiftUp.self)(path, liftSel, duration + hold)
    return path
  }

  func run(_ paths: [NSObject]) -> String {
    let rraw = alloc("XCSynthesizedEventRecord")
    let rinit = NSSelectorFromString("initWithName:interfaceOrientation:")
    let rec = unsafeBitCast(rraw.method(for: rinit), to: InitRecord.self)(rraw, rinit, "rawdrag" as NSString, 1) as! NSObject
    let addSel = NSSelectorFromString("addPointerEventPath:")
    for path in paths { unsafeBitCast(rec.method(for: addSel), to: AddPath.self)(rec, addSel, path) }
    let synthesizer = XCUIDevice.shared.perform(NSSelectorFromString("eventSynthesizer")).takeUnretainedValue() as! NSObject
    let synSel = NSSelectorFromString("synthesizeEvent:completion:")
    var done = false
    var err = ""
    let completion: @convention(block) (Bool, NSError?) -> Void = { ok, e in
      if !ok { err = e?.localizedDescription ?? "failed" }
      done = true
    }
    let t0 = Date()
    unsafeBitCast(synthesizer.method(for: synSel), to: Synthesize.self)(synthesizer, synSel, rec, unsafeBitCast(completion, to: AnyObject.self))
    while !done { RunLoop.current.run(until: Date().addingTimeInterval(0.005)) }
    return err.isEmpty ? String(format: "ok %.0fms", Date().timeIntervalSince(t0) * 1000) : "err \(err)"
  }

  func testLoop() throws {
    var last = ""
    while true {
      guard let text = try? String(contentsOfFile: dir + "/cmd", encoding: .utf8) else {
        Thread.sleep(forTimeInterval: 0.05); continue
      }
      let lines = text.split(separator: "\n").map(String.init)
      guard let id = lines.first, id != last else { Thread.sleep(forTimeInterval: 0.05); continue }
      last = id
      var results: [String] = []
      for line in lines.dropFirst() {
        let f = line.split(separator: " ").map(String.init)
        let n = f.dropFirst().compactMap { Double($0) }
        switch f.first {
        case "tap":
          results.append(synth([CGPoint(x: n[0], y: n[1])], duration: 0, hold: 0.06))
        case "rawdrag":
          // rawdrag x1 y1 x2 y2 duration hold
          let a = CGPoint(x: n[0], y: n[1]), b = CGPoint(x: n[2], y: n[3])
          let steps = n.count > 6 ? Int(n[6]) : 30
          let pts = (0...steps).map { i -> CGPoint in
            let t = Double(i) / Double(steps)
            return CGPoint(x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t)
          }
          results.append(synth(pts, duration: n[4], hold: n[5]))
        case "pinch":
          let steps = n.count > 10 ? Int(n[10]) : 12
          let line = { (x1: Double, y1: Double, x2: Double, y2: Double) -> [CGPoint] in
            (0...steps).map { i in let t = Double(i) / Double(steps); return CGPoint(x: x1 + (x2 - x1) * t, y: y1 + (y2 - y1) * t) }
          }
          let a = makePath(line(n[0], n[1], n[4], n[5]), duration: n[8], hold: n[9])
          let b = makePath(line(n[2], n[3], n[6], n[7]), duration: n[8], hold: n[9])
          results.append(run([a, b]))
        case "press":
          // press x y secs: a real long-press, selects text in the WebView
          XCUIApplication(bundleIdentifier: "com.apple.springboard").coordinate(withNormalizedOffset: .zero)
            .withOffset(CGVector(dx: n[0], dy: n[1])).press(forDuration: n[2])
        case "orient":
          // orient p|l|r
          XCUIDevice.shared.orientation = f[1] == "l" ? .landscapeLeft : f[1] == "r" ? .landscapeRight : .portrait
        case "home":
          XCUIDevice.shared.press(.home)
        case "sleep":
          Thread.sleep(forTimeInterval: n[0])
        case "quit":
          try? (id + "\nquit").write(toFile: dir + "/ack", atomically: true, encoding: .utf8)
          return
        default:
          results.append("unknown \(line)")
        }
      }
      try? ([id] + results).joined(separator: "\n").write(toFile: dir + "/ack", atomically: true, encoding: .utf8)
    }
  }
}
```

Build: `xcodebuild build-for-testing -project SimDriver.xcodeproj -scheme DriverUITests -destination 'id=<UDID>' -derivedDataPath dd CODE_SIGN_IDENTITY=- CODE_SIGNING_REQUIRED=NO`; run the same command with `test-without-building` in the background. The runner takes the foreground: `simctl openurl` the page again afterwards.

Safari page coordinates on the iPhone 17 Pro sim (iOS 27.0, 402×874 pt): the page starts 62 pt down (screen y = page y + 62); Safari's bar sits at the bottom. The inspector eval needs `NO_PROXY='*'` for node's fetch to reach iwdp.

**`rawdrag x1 y1 x2 y2 duration hold`** (added for #8490): XCUICoordinate gestures wait for the app to go idle first ("Wait for app to idle", then "Check for interrupting elements", ~1.8 s even with `waitForQuiescence*` swizzled to no-ops), so they never land while the page is busy. Send the path straight to the private synthesizer instead:
`XCPointerEventPath` `alloc` → `initForTouchAtPoint:offset:` (from, 0), 30× `moveToPoint:atOffset:`, `liftUpAtOffset:` (duration + hold); `XCSynthesizedEventRecord` `initWithName:interfaceOrientation:` ("rawdrag", 1) → `addPointerEventPath:`; then `XCUIDevice.shared.perform("eventSynthesizer")` → `synthesizeEvent:completion:`, spinning the run loop until the completion fires. Call each selector via `method(for:)` cast to a `@convention(c)` typealias. The completion must be a `@convention(block) (Bool, NSError?) -> Void` variable passed as `unsafeBitCast(completion, to: AnyObject.self)` (with the typealias taking `AnyObject`); passing a closure literal crashes with "closure argument passed as @noescape to Objective-C has escaped". Points are screen points, as for `tap`. Recipe: [[ios-sim-main-thread-probes]].

**Pacing and pinch (2026-12-20, #9042, iPad sim iOS 27.2).** The synthesizer collapses a path whose points are closer than one frame: a 400 ms drag with 30 points arrived as touchstart + 1-2 moves + touchend within ~20 ms. Space points ≥ ~33 ms apart (`rawdrag … dur hold steps`, 12 steps for 400 ms) and it plays at 60 Hz with real interpolation. The lift offset must be strictly greater than the last move's (`hold` > 0), or XCTest throws "Events cannot be added to paths with decreasing offsets" and the runner dies. Pinch = two `makePath`s added to one `XCSynthesizedEventRecord` (`pinch ax ay bx by ax2 ay2 bx2 by2 dur hold steps`). From an inspector eval to the touchstart is 60-80 ms.
