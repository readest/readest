import UIKit
import XCTest

@testable import tauri_plugin_native_bridge

final class NativePaperViewTests: XCTestCase {
  private func page() -> CGImage {
    UIGraphicsImageRenderer(size: CGSize(width: 2, height: 2)).image {
      UIColor.white.setFill()
      $0.fill(CGRect(x: 0, y: 0, width: 2, height: 2))
    }.cgImage!
  }

  /// The page a turn leaves is one page away, so turning back starts from resident sheets.
  @MainActor
  func testKeepsBothNeighboursAfterATurnEitherWay() throws {
    let view = try NativePaperView(scale: 1)
    func turn(_ from: String, _ to: String, _ forward: Bool) throws {
      try view.scene(from, to, forward, false, 0, 0.5, 1)
      try view.scene(to, to, true, false, 0, 0.5, 1)
    }
    // Warm-up takes the current page, then the next and the previous one.
    for key in ["5", "6", "4"] { try view.upload(key, page()) }
    try turn("5", "6", true)
    try view.upload("7", page())
    XCTAssertEqual(Set(view.keys), ["5", "6", "7"], "forward")
    try turn("6", "5", false)
    try view.upload("4", page())
    XCTAssertEqual(Set(view.keys), ["4", "5", "6"], "back")
  }

  /// A two-sided leaf shows the page it leaves, the one on its back and the one it uncovers.
  @MainActor
  func testKeepsTheFacingPageOfATwoSidedTurn() throws {
    let view = try NativePaperView(scale: 1)
    view.capacity = 4
    for key in ["1", "2", "3", "0"] { try view.upload(key, page()) }
    XCTAssertEqual(Set(view.keys), ["0", "1", "2", "3"])
    try view.scene("1", "2", true, false, 0, 0.5, 1, spread: .leaf, facing: "3")
    for key in ["8", "9"] { try view.upload(key, page()) }
    XCTAssertEqual(Set(view.keys), ["1", "2", "3", "9"])
    view.clear(preserveScene: true)
    XCTAssertEqual(Set(view.keys), ["1", "2", "3"])
  }
}
