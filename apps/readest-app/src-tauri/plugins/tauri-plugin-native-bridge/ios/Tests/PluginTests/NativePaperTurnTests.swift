import WebKit
import XCTest

@testable import tauri_plugin_native_bridge

final class NativePaperTurnTests: XCTestCase {
  private var window: UIWindow?

  /// A native turn over a page, with pages "a" and "b" captured.
  @MainActor
  private func capturedTurn() async throws -> NativePaperTurn {
    let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
    let web = WKWebView(frame: window.bounds)
    window.addSubview(web)
    window.isHidden = false
    self.window = window
    // A turn's commands have a deadline. The first shaders and snapshot can take longer.
    _ = try NativePaperView(scale: 1)
    _ = try await web.takeSnapshot(configuration: nil)
    let paper = NativePaperTurn(webView: web)
    try await send(paper, "capture", ["key": "a", "requestId": 1])
    try await send(paper, "capture", ["key": "b", "requestId": 2])
    return paper
  }

  @MainActor
  private func send(_ paper: NativePaperTurn, _ op: String, _ extra: [String: Any]) async throws {
    var args: [String: Any] = ["op": op, "owner": 1, "generation": 0, "turnId": 1]
    args.merge(["x": 0, "y": 0, "width": 390, "height": 844]) { $1 }
    args.merge(extra) { $1 }
    let json = try JSONSerialization.data(withJSONObject: args)
    let command = try JSONDecoder().decode(NativePaperArgs.self, from: json)
    let error: String? = await withCheckedContinuation { done in
      paper.command(command) { done.resume(returning: $1) }
    }
    XCTAssertNil(error, op)
  }

  private func pose(_ paper: NativePaperTurn) -> [Float] {
    ["progress", "grabY"].compactMap { Mirror(reflecting: paper).descendant($0) as? Float }
  }

  /// The first touch creates the native turn, which then hears of the finger from the page only.
  @MainActor
  func testAFirstTouchIsFollowedWhereItWentDown() async throws {
    let paper = try await capturedTurn()
    func expected(_ distance: Double, _ grabY: Double) -> [Float] {
      let pose = NativePaperMesh().following(390, 844, distance, grabY, 0.7, true, 1)
      return [pose.progress, pose.grabY]
    }
    let turn: [String: Any] = ["key": "a", "destination": "b", "forward": true, "columns": 1]
    let start: [String: Any] = ["progress": 0.1, "grabY": 0.4, "row": 0.7]
    try await send(paper, "start", turn.merging(start) { $1 })
    XCTAssertEqual(pose(paper), expected(0.1, 0.4), "start")
    try await send(paper, "move", ["progress": 0.5, "grabY": 0.35, "row": 0.7])
    XCTAssertEqual(pose(paper), expected(0.5, 0.35), "move")
    paper.reset()
  }

  /// A two-sided leaf follows the finger across the page, and a pan moves with it like a slide.
  @MainActor
  func testATwoSidedTurnMovesAsFarAsTheFinger() async throws {
    let paper = try await capturedTurn()
    let turn: [String: Any] = [
      "key": "a", "destination": "b", "forward": true, "columns": 1, "twoSided": true,
    ]
    for kind in [PageSpread.leaf, .stop] {
      let expected = kind.following(NativePaperMesh(), 390, 844, 0.3, 0.4, 0.7, true)
      let start: [String: Any] = [
        "spread": kind.rawValue, "progress": 0.3, "grabY": 0.4, "row": 0.7,
      ]
      try await send(paper, "start", turn.merging(start) { $1 })
      XCTAssertEqual(pose(paper), [expected.progress, expected.grabY], kind.rawValue)
      try await send(paper, "animate", ["commit": true, "velocity": 1])
      XCTAssertEqual(pose(paper).first, 1, "\(kind.rawValue) settled")
      try await send(paper, "finish", [:])
    }
    try await send(paper, "start", turn.merging(["spread": "pan", "progress": 0.3]) { $1 })
    XCTAssertEqual(pose(paper).first, 0.3, "pan")
    try await send(paper, "animate", ["commit": false])
    XCTAssertEqual(pose(paper).first, 0, "pan settled")
    paper.reset()
  }

  /// A slide goes as far as the finger, with no paper to bend.
  @MainActor
  func testASlideMovesAsFarAsTheFinger() async throws {
    let paper = try await capturedTurn()
    let turn: [String: Any] = ["key": "a", "destination": "b", "forward": true, "columns": 1]
    try await send(paper, "start", turn.merging(["slide": true, "progress": 0.1]) { $1 })
    XCTAssertEqual(pose(paper).first, 0.1, "start")
    try await send(paper, "move", ["progress": 0.5])
    XCTAssertEqual(pose(paper).first, 0.5, "move")
    try await send(paper, "animate", ["commit": true, "velocity": 1])
    XCTAssertEqual(pose(paper).first, 1, "settled")
    paper.reset()
  }
}
