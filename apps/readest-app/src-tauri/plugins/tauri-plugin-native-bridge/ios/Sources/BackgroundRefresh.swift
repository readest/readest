import BackgroundTasks
import UIKit
import WebKit
import os

private let logger = Logger(
  subsystem: Bundle.main.bundleIdentifier!, category: "BackgroundRefresh")

/// Lets the page download new books from its OPDS catalogs while the app is in
/// the background (#9378). iOS decides when, and gives it about 30 seconds.
final class BackgroundRefresh {
  static let shared = BackgroundRefresh()
  private static let identifier = "com.bilingify.readest.refresh"
  private static let checkScript = """
    while (!window.__readestBackgroundRefresh) {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    await window.__readestBackgroundRefresh.run();
    """

  weak var webView: WKWebView?
  private var task: BGTask?

  /// iOS takes this only before the app has finished launching. The plugin
  /// loads after that, with the first scene, so Rust calls it on startup.
  func register() {
    BGTaskScheduler.shared.register(forTaskWithIdentifier: Self.identifier, using: .main) {
      self.run($0)
    }
  }

  func appDidEnterBackground() {
    webView?.evaluateJavaScript("window.__readestBackgroundRefresh?.isWanted()") { wanted, _ in
      switch wanted as? Bool {
      case true?: self.schedule()
      case false?: BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: Self.identifier)
      case nil: break  // The library hasn't loaded: keep what is scheduled.
      }
    }
  }

  private func schedule() {
    let request = BGAppRefreshTaskRequest(identifier: Self.identifier)
    request.earliestBeginDate = Date(timeIntervalSinceNow: 15 * 60)
    do {
      try BGTaskScheduler.shared.submit(request)
    } catch {
      // Background App Refresh is off, or this is a simulator.
      logger.warning("Can't schedule a refresh: \(error)")
    }
  }

  private func run(_ task: BGTask) {
    logger.log("Refresh started")
    self.task = task
    schedule()  // A request is good for one run.
    task.expirationHandler = { DispatchQueue.main.async { self.expire() } }
    check()
  }

  private func check() {
    guard task != nil else { return }
    // Also when the page went away: still loading, or its process was killed
    // while the app was suspended and WebViewLifecycleManager reloads it.
    let retry = { DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { self.check() } }
    guard let webView else { return retry() }
    webView.callAsyncJavaScript(Self.checkScript, in: nil, in: .page) { result in
      switch result {
      case .success: self.finish(success: true)
      case .failure: retry()
      }
    }
  }

  private func expire() {
    // The user opened the app meanwhile, so the check can take its time.
    guard UIApplication.shared.applicationState == .background else {
      return finish(success: true)
    }
    logger.log("Refresh ran out of time")
    // The page saves the books it has, and check() finishes the task.
    webView?.evaluateJavaScript("window.__readestBackgroundRefresh?.stop()")
    DispatchQueue.main.asyncAfter(deadline: .now() + 3) { self.finish(success: false) }
  }

  private func finish(success: Bool) {
    guard let task else { return }
    logger.log("Refresh finished: \(success)")
    self.task = nil
    task.setTaskCompleted(success: success)
  }
}

@_cdecl("register_background_refresh")
func registerBackgroundRefresh() {
  BackgroundRefresh.shared.register()
}
