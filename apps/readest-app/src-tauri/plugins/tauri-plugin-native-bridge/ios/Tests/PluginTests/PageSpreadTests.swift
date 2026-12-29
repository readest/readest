import XCTest

@testable import tauri_plugin_native_bridge

/// The Swift twin of the browser's `page-spread.test.ts` and the Android `PageSpreadTest.kt`.
final class PageSpreadTests: XCTestCase {
  private typealias Pose = (leaf: Float, grabY: Float, camera: Float)
  private let mesh = NativePaperMesh()
  private let sizes = [(1170, 2532), (2360, 1640)]

  private func pose(
    _ kind: PageSpread, _ forward: Bool, _ progress: Float, _ size: (Int, Int), _ grabY: Float = 0.5
  ) -> Pose {
    kind.pose(forward, progress, grabY, Double(size.0), Double(size.1))
  }

  /// Where the leaf's free edge shows on the spread, in view sizes.
  private func edge(_ size: (Int, Int), _ pose: Pose) -> [(x: Double, y: Double)] {
    mesh.build(size.0 * 2, size.1, pose.leaf, pose.grabY, false, 2, leafOnly: true)
    let v = mesh.vertices
    let w = Double(size.0)
    let h = Double(size.1)
    return stride(from: 0, to: mesh.count, by: 6).filter { v[$0] > 1 - 1e-5 }.map {
      let depth = 1 - 2 * Double(v[$0 + 4]) / (14 * w)
      return (1 + (Double(v[$0 + 2]) / w - 1) / depth, 1 + (Double(v[$0 + 3]) / h - 1) / depth)
    }
  }

  func testStartsAndEndsOnTheTwoPages() {
    for forward in [true, false] {
      let from: Float = forward ? 1 : 0
      let start = pose(.leaf, forward, 0, sizes[0])
      XCTAssertEqual([start.leaf, start.camera], [1 - from, from])
      let end = pose(.leaf, forward, 1, sizes[0])
      XCTAssertEqual([end.leaf, end.camera], [from, 1 - from])
      XCTAssertEqual(pose(.pan, forward, 0, sizes[0]).camera, 1 - from)
      XCTAssertEqual(pose(.pan, forward, 1, sizes[0]).camera, from)
      XCTAssertEqual(pose(.stop, forward, from, sizes[0]).leaf, 1)
      for progress: Float in [0, 0.3, 1] {
        XCTAssertEqual(pose(.stop, forward, progress, sizes[0]).camera, 0)
      }
    }
  }

  func testShowsThePageUnderneathBeforeItPansAndNeverPansPastTheLeaf() {
    for size in sizes {
      for forward in [true, false] {
        XCTAssertEqual(pose(.leaf, forward, 0.6, size).camera, forward ? 1 : 0)
        for percent in 61...99 {
          let pose = pose(.leaf, forward, Float(percent) / 100, size)
          for (x, _) in edge(size, pose) {
            let ahead = forward ? Double(pose.camera) - x : x - Double(pose.camera) - 1
            XCTAssertGreaterThan(ahead, -1e-4, "\(size), forward=\(forward), \(percent)%")
          }
        }
      }
    }
  }

  func testKeepsALeafThatStopsOnThePageJustOutOfTheViewBeforeItTurns() {
    for size in sizes + [(720, 1800)] {
      for grabY: Float in [0.05, 0.5, 0.95] {
        let lead = edge(size, pose(.stop, true, 0, size, grabY)).map(\.x).min()!
        XCTAssertTrue(lead > 1 && lead < 1.1, "\(size), grabbed at \(grabY): \(lead)")
      }
    }
  }

  func testHoldsTheViewStillWhileALeafIsDraggedHoweverSlantedTheDrag() {
    for size in sizes + [(720, 1800)] {
      for forward in [true, false] {
        for row in [0.05, 0.35, 0.65, 0.95] {
          for to in [0.05, 0.35, 0.65, 0.95] {
            let grabY = min(max(0.5 + to - row, 0.05), 0.95)
            let dragged = PageSpread.leaf.following(
              mesh, Double(size.0), Double(size.1), 0.95, grabY, row, forward)
            XCTAssertEqual(
              pose(.leaf, forward, dragged.progress, size, dragged.grabY).camera, forward ? 1 : 0,
              "\(size), forward=\(forward), from \(row) to \(to)")
          }
        }
      }
    }
  }

  func testMovesTheLeafsEdgeAcrossTheViewAsFarAsTheFinger() {
    let row = 0.5
    for size in sizes {
      for kind in [PageSpread.leaf, .stop] {
        for forward in [true, false] {
          for distance in [0.05, 0.2, 0.5, 0.8, 0.95] {
            let dragged = kind.following(
              mesh, Double(size.0), Double(size.1), distance, 0.5, row, forward)
            let pose = pose(kind, forward, dragged.progress, size, dragged.grabY)
            let edge = edge(size, pose).sorted { $0.y < $1.y }
            let after = edge.firstIndex { $0.y >= row }!
            let (a, b) = (edge[after - 1], edge[after])
            let x = a.x + (b.x - a.x) * (row - a.y) / (b.y - a.y) - Double(pose.camera)
            XCTAssertEqual(
              forward ? 1 - x : x, distance, accuracy: 0.01,
              "\(size), \(kind), forward=\(forward), finger \(distance)")
          }
        }
      }
    }
  }

  func testDrawsTheLeafAloneFromTheWholeOfItsPages() {
    for rtl in [false, true] {
      XCTAssertEqual(mesh.build(720, 780, 0, 0.5, rtl, 2, leafOnly: true), 6)
      for i in stride(from: 0, to: mesh.count, by: 6) {
        let x = mesh.vertices[i] * 360 + (rtl ? 0 : 360)
        XCTAssertEqual(mesh.vertices[i + 2], x, accuracy: 0.001)
      }
    }
  }

  func testLeavesAtTheFingersSpeedAndComesToRest() {
    for start in [0.0, 0.5, 1] {
      XCTAssertEqual(PageSpread.ease(0, start), 0)
      XCTAssertEqual(PageSpread.ease(1, start), 1)
      XCTAssertEqual(PageSpread.ease(0.001, start) / 0.001, start, accuracy: 0.01)
      XCTAssertEqual(PageSpread.ease(0.999, start), 1, accuracy: 1e-4)
      for i in 1...100 {
        XCTAssertGreaterThan(
          PageSpread.ease(Double(i) / 100, start), PageSpread.ease(Double(i - 1) / 100, start))
      }
    }
  }
}
