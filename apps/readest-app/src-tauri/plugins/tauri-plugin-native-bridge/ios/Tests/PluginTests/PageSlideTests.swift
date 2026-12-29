import XCTest

@testable import tauri_plugin_native_bridge

/// The Swift twin of the Android `PageSlideTest.kt`.
final class PageSlideTests: XCTestCase {
  // Span, release speed, duration, then the easing at 0.1, 0.3, 0.5 and 0.8, as
  // `#playTo` in capturedTurn.ts computes them, so a slide settles alike in both.
  private let reference: [[Double]] = [
    [1, 0, 450.000, 0.02000, 0.18000, 0.50000, 0.92000],
    [0.6, 0.2, 270.000, 0.02000, 0.18000, 0.50000, 0.92000],
    [1, 0.6, 300.000, 0.06183, 0.25950, 0.56250, 0.93200],
    [0.7, 1, 157.500, 0.10367, 0.33900, 0.62500, 0.94400],
    [0.3, 5, 90.000, 0.10367, 0.33900, 0.62500, 0.94400],
    [0.1, 1, 45.000, 0.10367, 0.33900, 0.62500, 0.94400],
    [0.4, -1, 180.000, 0.02000, 0.18000, 0.50000, 0.92000],
  ]

  func testSettlesLikeTheBrowserSlide() {
    for row in reference {
      let boost = PageSlide.boost(row[1])
      XCTAssertEqual(PageSlide.duration(row[0], boost), row[2], accuracy: 0.01, "\(row)")
      for (t, eased) in zip([0, 0.1, 0.3, 0.5, 0.8, 1], [0] + row[3...] + [1]) {
        XCTAssertEqual(PageSlide.ease(t, boost), eased, accuracy: 1e-4, "\(t) of \(row)")
      }
    }
  }

  func testTheShadowGoesWithTheLastOfThePage() {
    XCTAssertEqual(PageSlide.shadowAlpha(1080, 80), 0.35, accuracy: 1e-6)
    XCTAssertEqual(PageSlide.shadowAlpha(80, 80), 0.35, accuracy: 1e-6)
    XCTAssertEqual(PageSlide.shadowAlpha(40, 80), 0.175, accuracy: 1e-6)
    XCTAssertEqual(PageSlide.shadowAlpha(0, 80), 0)
  }
}
