import CoreGraphics

/// A display whose brightness can be read and set: `UIScreen` in the app.
protocol BrightnessDisplay: AnyObject {
  var brightness: CGFloat { get set }
}

#if canImport(UIKit)
import UIKit

extension UIScreen: BrightnessDisplay {}
#endif

/// Screen-brightness management. A display's brightness is a *device* setting,
/// not a per-window one: once the app writes to it, iOS suppresses ambient
/// auto-brightness and the override survives backgrounding, leaving the system
/// stuck at the app's level until the user nudges it manually (issue #4885).
/// We remember the value that was there before the first override so we can
/// hand it back whenever the app leaves the foreground; on return the override
/// is re-applied over the fresh system value.
///
/// iPhone Duo has two displays with a brightness each, so the value goes back
/// to the display it was taken from, even after a fold (#8987).
///
/// Use on the main thread only.
final class ScreenBrightness {
  private let current: () -> BrightnessDisplay
  private var desired: CGFloat?
  private var system: (display: BrightnessDisplay, brightness: CGFloat)?

  /// `current` returns the display the app is on.
  init(current: @escaping () -> BrightnessDisplay) {
    self.current = current
  }

  var value: CGFloat { current().brightness }

  /// Set a reader-only brightness, handed back to the system later.
  func override(_ brightness: CGFloat) {
    let display = current()
    if system?.display !== display {
      restoreSystemBrightness()
      system = (display, display.brightness)
    }
    desired = brightness
    display.brightness = brightness
  }

  /// Set the system brightness itself (System Screen Brightness mode). Not an
  /// override, so it is never handed back (#6374).
  func persist(_ brightness: CGFloat) {
    let display = current()
    if system?.display !== display { restoreSystemBrightness() }
    desired = nil
    system = nil
    display.brightness = brightness
  }

  /// Hand brightness back to the system, which resumes auto-brightness.
  func release() {
    restoreSystemBrightness()
    desired = nil
    system = nil
  }

  func resignActive() {
    restoreSystemBrightness()
    system = nil
  }

  /// Re-capture the system value (the user may have changed it in Control
  /// Center) and re-apply the override. Control Center only resigns active and
  /// never fires `visibilitychange`, so JS can't re-apply it here (#6374).
  func becomeActive() {
    guard let desired else { return }
    let display = current()
    system = (display, display.brightness)
    display.brightness = desired
  }

  /// A fold or an unfold moves the app to the other display without resigning
  /// active, so take the override along. While the app is inactive there is
  /// none in place, and `becomeActive` applies it.
  func displayChanged() {
    guard let desired, let system, system.display !== current() else { return }
    override(desired)
  }

  private func restoreSystemBrightness() {
    if let system { system.display.brightness = system.brightness }
  }
}
