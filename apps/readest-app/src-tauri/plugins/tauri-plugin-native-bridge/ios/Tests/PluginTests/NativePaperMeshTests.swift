import XCTest

@testable import tauri_plugin_native_bridge

/// The Swift twin of the drag tests in the Android `NativePaperMeshTest.kt`.
final class NativePaperMeshTests: XCTestCase {
  /// Where paper shows across the page at `row` down the screen, in page sizes: its free edge, or
  /// its outline on the right.
  private func shownAt(
    _ mesh: NativePaperMesh, _ w: Double, _ h: Double, _ row: Double, _ outline: Bool
  ) -> Double {
    let v = mesh.vertices
    func seen(_ i: Int) -> (x: Double, y: Double) {
      let depth = 1 - 2 * Double(v[i + 4]) / (7 * w)
      return (
        0.5 + (Double(v[i + 2]) / w - 0.5) / depth, 1 + (Double(v[i + 3]) / h - 1) / depth
      )
    }
    var shown = -Double.infinity
    for i in stride(from: 0, to: mesh.count, by: 18) {
      for k in 0..<3 {
        let a = i + k * 6
        let b = i + (k + 1) % 3 * 6
        if !outline && min(v[a], v[b]) < 1 - 1e-5 { continue }
        let from = seen(a)
        let to = seen(b)
        if from.y == to.y || (from.y - row) * (to.y - row) > 0 { continue }
        shown = max(shown, from.x + (to.x - from.x) * (row - from.y) / (to.y - from.y))
      }
    }
    return shown
  }

  func testADraggedLeafMovesItsEdgeAsFarAsTheFinger() {
    let mesh = NativePaperMesh()
    for (w, h, columns) in [(390, 844, 1), (844, 390, 2), (820, 1180, 1), (1180, 820, 2)] {
      for forward in [true, false] {
        for row in [0.2, 0.4, 0.6] {
          // The finger drifts up or down the page as it goes.
          for drift in [-0.1, 0, 0.1] {
            for distance in [0.02, 0.05, 0.1, 0.2, 0.35, 0.5, 0.7, 0.9] {
              let pose = mesh.following(
                Double(w), Double(h), distance, 0.5 + drift * distance, row, forward, columns)
              mesh.build(
                w, h, forward ? pose.progress : 1 - pose.progress, pose.grabY, false, columns)
              // A single page coming back is led by the outline of its roll.
              let edge = shownAt(mesh, Double(w), Double(h), row, !forward && columns == 1)
              XCTAssertEqual(
                forward ? 1 - edge : edge, distance, accuracy: 0.006,
                "\(w)x\(h), forward=\(forward), row \(row), drift \(drift), finger \(distance)")
            }
          }
        }
      }
    }
  }

  func testALeafLiesFlatWithTheFingerBackWhereItStarted() {
    let mesh = NativePaperMesh()
    XCTAssertEqual(mesh.following(390, 844, 0, 0.5, 0.7, true, 1).progress, 0)
    XCTAssertEqual(mesh.following(390, 844, 1, 0.5, 0.7, false, 1).progress, 1)
  }
}
