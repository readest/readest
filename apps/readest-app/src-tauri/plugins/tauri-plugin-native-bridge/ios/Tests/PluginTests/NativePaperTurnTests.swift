import WebKit
import XCTest

@testable import tauri_plugin_native_bridge

final class NativePaperTurnTests: XCTestCase {
  /// The first touch creates the native turn, which then hears of the finger from the page only.
  @MainActor
  func testAFirstTouchIsFollowedWhereItWentDown() async throws {
    let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
    let web = WKWebView(frame: window.bounds)
    window.addSubview(web)
    window.isHidden = false
    // A turn's commands have a deadline. The first shaders and snapshot can take longer.
    _ = try NativePaperView(scale: 1)
    _ = try await web.takeSnapshot(configuration: nil)
    let paper = NativePaperTurn(webView: web)
    func send(_ op: String, _ extra: [String: Any]) async throws {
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
    func pose() -> [Float] {
      ["progress", "grabY"].compactMap { Mirror(reflecting: paper).descendant($0) as? Float }
    }
    func expected(_ distance: Double, _ grabY: Double) -> [Float] {
      let pose = NativePaperMesh().following(390, 844, distance, grabY, 0.7, true, 1)
      return [pose.progress, pose.grabY]
    }
    try await send("capture", ["key": "a", "requestId": 1])
    try await send("capture", ["key": "b", "requestId": 2])
    let turn: [String: Any] = ["key": "a", "destination": "b", "forward": true, "columns": 1]
    let start: [String: Any] = ["progress": 0.1, "grabY": 0.4, "row": 0.7]
    try await send("start", turn.merging(start) { $1 })
    XCTAssertEqual(pose(), expected(0.1, 0.4), "start")
    try await send("move", ["progress": 0.5, "grabY": 0.35, "row": 0.7])
    XCTAssertEqual(pose(), expected(0.5, 0.35), "move")
    paper.reset()
  }
}
