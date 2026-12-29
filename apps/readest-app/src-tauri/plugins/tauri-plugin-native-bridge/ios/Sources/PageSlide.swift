import Foundation

/// Slide's look and settle: the leaving page moves off the page beneath it, casting
/// a shadow at its trailing edge. The Swift twin of the Android `PageSlide.kt` and of
/// `RELEASE_SETTLE_CONFIG.slide` in `capturedTurn.ts`.
enum PageSlide {
  static let shadowPoints = 28.0
  private static let darkest: Float = 0.35

  /// How dark the shadow is at the page's edge, with `remaining` pixels of the page
  /// still to leave. It fades with the last of them: the landed frame stays up until
  /// the live page is ready, and must look like it.
  static func shadowAlpha(_ remaining: Int, _ shadowWidth: Int) -> Float {
    darkest * min(max(Float(remaining) / Float(shadowWidth), 0), 1)
  }

  /// 0 for a page let go of at rest, up to 1 for a flick. `speed` is in points/ms toward
  /// where the page settles.
  static func boost(_ speed: Double) -> Double { min(max((speed - 0.2) / 0.8, 0), 1) }

  /// Milliseconds to settle over `span` page widths.
  static func duration(_ span: Double, _ boost: Double) -> Double {
    let rest = 450 * span
    return boost > 0 ? max(min(90, rest), rest / (1 + boost)) : rest
  }

  /// How far `ms` take a settle of `duration`. `hurried` by a new touch, one lasts 100 ms at most.
  static func step(_ ms: Double, _ duration: Double, _ hurried: Bool) -> Double {
    hurried ? ms * max(1, duration / 100) : ms
  }

  /// Ease in and out, leaning toward ease-out for a flick.
  static func ease(_ t: Double, _ boost: Double) -> Double {
    let left = 1 - t
    let inOut = t < 0.5 ? 2 * t * t : 1 - 2 * left * left
    return inOut + (1 - left * left * left - inOut) * boost / 3
  }
}
