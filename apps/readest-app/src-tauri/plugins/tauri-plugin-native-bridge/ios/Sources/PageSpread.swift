import Foundation

/// The two-sided Page Curl in one-page mode (readest#10040): the view shows one page of a
/// spread and turns leaves with a page on each side. The Swift twin of the browser's
/// `pageSpread.ts`, which describes it, and of the Android `PageSpread.kt`.
enum PageSpread: String {
  /// Moves the view across a spread.
  case pan
  /// Turns to the page on the back of the leaf, which lands beside the view, and pans to it.
  case leaf
  /// Turns a leaf onto the page in view, or off it.
  case stop

  private static let panStart: Float = 0.6
  private static func stopStart(_ width: Double, _ height: Double) -> Float {
    Float(0.5 - 0.04 * height / width)
  }
  private static func stopGrab(_ grabY: Float) -> Float { min(max(grabY, 0.5), 0.7) }

  /// How far the `leaf` has turned across the spread, its tilt, and the page the `camera` is over.
  func pose(
    _ forward: Bool, _ progress: Float, _ grabY: Float, _ width: Double, _ height: Double
  ) -> (leaf: Float, grabY: Float, camera: Float) {
    let turned = forward ? progress : 1 - progress
    switch self {
    case .pan:
      return (0, grabY, turned)
    case .leaf:
      let pan = max(0, (progress - Self.panStart) / (1 - Self.panStart))
      return (turned, grabY, forward ? 1 - pan * pan : pan * pan)
    case .stop:
      let start = Self.stopStart(width, height)
      return (start + (1 - start) * turned, Self.stopGrab(grabY), 0)
    }
  }

  /// Progress and grabY of a dragged leaf whose edge has moved `distance` view widths, like the finger.
  func following(
    _ mesh: NativePaperMesh, _ width: Double, _ height: Double, _ distance: Double,
    _ grabY: Double, _ row: Double, _ forward: Bool
  ) -> (progress: Float, grabY: Float) {
    let follow = { (moved: Double, y: Double) in
      mesh.following(width * 2, height, moved, y, row, forward, 2)
    }
    // Tilted more, a leaf coming back would trail so far that the view pans under the finger.
    if self != .stop {
      return follow(distance / 2, forward ? grabY : Double(Self.stopGrab(Float(grabY))))
    }
    // The leaf comes in straight and tilts over the first half page.
    let tilt = Double(Self.stopGrab(Float(grabY))) - 0.6
    let followed = follow(
      forward ? (1 + distance) / 2 : distance / 2,
      0.6 + tilt * (forward ? min(1, distance * 2) : 1))
    let start = Self.stopStart(width, height)
    let progress = (forward ? followed.progress - start : followed.progress) / (1 - start)
    return (min(max(progress, 0), 1), followed.grabY)
  }

  /// How far a released leaf has gone at `t` of its settle, 0 to 1. It leaves at `start` times
  /// the average speed and slows down as the view comes to rest.
  static func ease(_ t: Double, _ start: Double) -> Double {
    start * t * (1 - t) * (1 - t) + t * t * (3 - 2 * t)
  }
}
