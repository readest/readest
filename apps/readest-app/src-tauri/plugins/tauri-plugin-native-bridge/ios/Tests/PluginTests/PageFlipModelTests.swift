import XCTest

@testable import tauri_plugin_native_bridge

/// The Swift twin of the Android `PageFlipModelTest.kt` and the browser `page-flip-model.test.ts`.
final class PageFlipModelTests: XCTestCase {
  private var out = [Float](repeating: 0, count: PageFlipModel.frameSize)
  private let tick = 1.0 / 120

  /// Projected x of every profile point.
  private func xs(_ model: PageFlipModel, _ backward: Bool) -> [Float] {
    model.frame(&out, backward)
    return (0..<PageFlipModel.points).map { out[$0 * 4] }
  }

  private func maxJump(_ a: [Float], _ b: [Float]) -> Float {
    zip(a, b).map { abs($0 - $1) }.max() ?? 0
  }

  /// The paper's angle from the page at the spine and at the free edge, from a forward frame.
  private func angles(_ model: PageFlipModel) -> (spine: Double, edge: Double) {
    model.frame(&out, false)
    func angle(_ i: Int) -> Double { atan2(-Double(out[i * 4 + 2]), Double(out[i * 4 + 3])) }
    return (angle(1), angle(PageFlipModel.points - 1))
  }

  func testATappedTurnLiftsTheEdgeAheadTrailsItBehindTheFallThenWhipsItOver() {
    let model = PageFlipModel()
    model.release(true, 0)
    var lead = 0.0
    var trail = 0.0
    var whip = 0.0
    var frames = 0
    while model.advance(tick) {
      let (spine, edge) = angles(model)
      if spine < Double.pi / 2 {
        lead = max(lead, edge - spine)
      } else {
        trail = max(trail, spine - edge)
      }
      if trail > 0.1 && spine > 2.5 { whip = max(whip, edge - spine) }
      frames += 1
      XCTAssertLessThan(frames, 600)
    }
    XCTAssertGreaterThan(lead, 0.2, "the edge led")
    XCTAssertGreaterThan(trail, 0.1, "the edge trailed")
    XCTAssertGreaterThan(whip, 0.1, "the edge whipped over")
  }

  func testAForwardDragKeepsThePointHeldUnderTheFinger() {
    let model = PageFlipModel()
    model.beginDrag(0.9, 0.5, 0)
    for finger in [0.7, 0.5, 0.3, 0.1] {
      model.moveDrag(finger, 0.5, 1 - finger)
      model.frame(&out, false)
      let held = Double(out[Int((0.9 * 64).rounded()) * 4])
      XCTAssertEqual(held, finger, accuracy: 0.005, "finger at \(finger)")
    }
  }

  func testASheetTakenNearTheSpineStaysFlatWhileItDragsThenTurnsLikeATap() {
    let flat = xs(PageFlipModel(), false)
    for grab in [0.0, 0.1] {
      let model = PageFlipModel()
      model.beginDrag(grab, 0.5, 0)
      for finger in [grab - 0.05, grab - 0.2, -0.5] {
        model.moveDrag(finger, 0.5, 0.1)
        XCTAssertEqual(maxJump(xs(model, false), flat), 0, "grab \(grab), finger at \(finger)")
      }
      model.release(true, 0.2)
      let tap = PageFlipModel()
      tap.release(true, 0)
      var frames = 0
      while tap.advance(tick) {
        XCTAssertTrue(model.advance(tick))
        XCTAssertEqual(
          maxJump(xs(model, false), xs(tap, false)), 0, "grab \(grab), frame \(frames)")
        frames += 1
      }
    }
  }

  func testTheSameSheetTurnsHoweverItsFramesAreCut() {
    // A long frame of 0.05 s is three steps of 1/60 s, and a stall is cut to 0.25 s, fifteen of
    // them.
    for (frame, steps) in [(0.05, 3), (0.25, 15)] {
      let whole = PageFlipModel()
      let cut = PageFlipModel()
      whole.release(true, 0)
      cut.release(true, 0)
      var frames = 0
      while whole.advance(frame) {
        for _ in 0..<steps { _ = cut.advance(1.0 / 60) }
        XCTAssertLessThan(
          maxJump(xs(whole, false), xs(cut, false)), 1e-4, "\(frame) s frame \(frames)")
        frames += 1
      }
    }
  }

  func testADragThatFallsBackLandsItsFreeEdgeAfterTheSheet() {
    let model = PageFlipModel()
    model.beginDrag(0.9, 0.5, 0)
    model.moveDrag(0.3, 0.5, 0.2)
    model.release(false, 0.2)
    var edgeWhenLanded = -1.0
    var frames = 0
    while model.advance(tick) {
      let (spine, edge) = angles(model)
      if edgeWhenLanded < 0 && spine < 0.02 { edgeWhenLanded = edge }
      frames += 1
      XCTAssertLessThan(frames, 600)
    }
    // The edge still trails above the page when the sheet reaches it, then slaps down flat.
    XCTAssertGreaterThan(edgeWhenLanded, 0.1)
    for (i, x) in xs(model, false).enumerated() { XCTAssertEqual(x, Float(i) / 64, accuracy: 1e-3) }
  }

  func testARestingSheetLiesOnItsOwnSideOfTheSpine() {
    let model = PageFlipModel()
    XCTAssertTrue(model.frame(&out, false))
    for i in 0..<PageFlipModel.points { XCTAssertEqual(out[i * 4], Float(i) / 64, accuracy: 1e-4) }
    // Mirrored, the previous page waits off the page.
    XCTAssertFalse(model.frame(&out, true))
  }

  func testATappedTurnLeavesThePageBeforeItsLandingEnds() {
    let model = PageFlipModel()
    model.release(true, 0)
    var frames = 0
    var leftAt = -1
    while model.advance(tick) {
      frames += 1
      if leftAt < 0 && !model.frame(&out, false) { leftAt = frames }
      XCTAssertLessThan(frames, 600)
    }
    XCTAssertGreaterThan(leftAt, 0, "the sheet left the page")
    // The rest lands over the spine, off the page: the controller stops there.
    XCTAssertLessThan(Double(leftAt), Double(frames) * 0.8)
    XCTAssertFalse(model.frame(&out, false))
  }

  func testABackwardDragShowsThePreviousSheetFromItsFirstMove() {
    let model = PageFlipModel()
    model.beginDrag(1, 0.5, 0)
    XCTAssertFalse(model.frame(&out, true))
    let edge = PageFlipModel.minPressedEdgeX
    model.moveDrag(edge - (1 + edge) * 0.05, 0.5, 0.016)
    XCTAssertTrue(model.frame(&out, true))
  }

  func testABackwardTurnLandsFlatOverThePage() {
    let model = PageFlipModel()
    model.release(true, 0)
    var frames = 0
    while model.advance(tick) {
      frames += 1
      XCTAssertLessThan(frames, 600)
    }
    for (i, x) in xs(model, true).enumerated() { XCTAssertEqual(x, Float(i) / 64, accuracy: 0.01) }
  }

  func testCancellingADragPastTheFoldUnwindsWithoutAJump() {
    for backward in [false, true] {
      let model = PageFlipModel()
      let edge = PageFlipModel.minPressedEdgeX
      let start = backward ? 1 : 0.9
      model.beginDrag(start, 0.5, 0)
      model.moveDrag(backward ? edge - (1 + edge) * 0.4 : start - 0.95, 0.5, 0.2)
      var previous = xs(model, backward)
      model.release(false, 0.2)
      var frames = 0
      var largest: Float = 0
      while model.advance(tick) {
        let next = xs(model, backward)
        largest = max(largest, maxJump(previous, next))
        previous = next
        frames += 1
        XCTAssertLessThan(frames, 600)
      }
      XCTAssertLessThan(largest, 0.12, "backward=\(backward) jumped \(largest) of a page")
      // Cancelled, the sheet rests flat on its own side again.
      for (i, x) in xs(model, false).enumerated() {
        XCTAssertEqual(x, Float(i) / 64, accuracy: 1e-3)
      }
    }
  }
}
