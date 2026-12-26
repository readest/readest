import UIKit
import XCTest

@testable import tauri_plugin_native_bridge

/// Run on an iPhone with rounded screen corners.
final class CornerRadiusTests: XCTestCase {
  @MainActor
  func testReadsTheScreensCornerRadius() throws {
    guard #available(iOS 26.0, *) else { throw XCTSkip("iOS reports no corner radius") }
    let window = UIWindow(frame: UIScreen.main.bounds)
    window.isHidden = false
    XCTAssertGreaterThan(NativeBridgePlugin.bottomCornerRadius(of: window), 0)
  }
}
