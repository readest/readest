import AVFoundation
import AuthenticationServices
import CoreText
import MediaPlayer
import ObjectiveC
import StoreKit
import SwiftRs
import Tauri
import UIKit
import UIKit.UIGestureRecognizerSubclass
import UniformTypeIdentifiers
import WebKit
import os

private let logger = Logger(subsystem: Bundle.main.bundleIdentifier!, category: "NativeBridge")

func getLocalizedDisplayName(familyName: String) -> String? {
  let fontDescriptor = CTFontDescriptorCreateWithAttributes(
    [
      kCTFontFamilyNameAttribute: familyName
    ] as CFDictionary)

  let font = CTFontCreateWithFontDescriptor(fontDescriptor, 0.0, nil)

  var actualLanguage: Unmanaged<CFString>?
  if let localizedName = CTFontCopyLocalizedName(font, kCTFontFamilyNameKey, &actualLanguage) {
    return localizedName as String
  }
  return nil
}

class SafariAuthRequestArgs: Decodable {
  let authUrl: String
  // ASWebAuthenticationSession callback scheme. Defaults to "readest" (the
  // Supabase login); the Google Drive flow passes its reverse-DNS scheme so the
  // session intercepts that redirect instead.
  let callbackScheme: String?
}

class UseBackgroundAudioRequestArgs: Decodable {
  let enabled: Bool
}

class SetSelectionSuppressedRequestArgs: Decodable {
  let target: String
  let suppressed: Bool
}

class SetSystemUIVisibilityRequestArgs: Decodable {
  let visible: Bool
  let darkMode: Bool
}

class InterceptKeysRequestArgs: Decodable {
  let backKey: Bool?
  let volumeKeys: Bool?
  let pageTurnerKeys: Bool?
  let learnMode: Bool?
}

class LockScreenOrientationRequestArgs: Decodable {
  let orientation: String?
}

class SetScreenWakeLockRequestArgs: Decodable {
  let enabled: Bool
}

class SetScreenBrightnessRequestArgs: Decodable {
  let brightness: Float?
  let persist: Bool?
}

class CopyUriToPathRequestArgs: Decodable {
  let uri: String?
  let dst: String?
}

class ReadShareClipHtmlArgs: Decodable {
  let fileName: String
}

struct ICloudEnsureDownloadedArgs: Decodable {
  let path: String
  let timeoutMs: Int?
}

struct InitializeRequest: Decodable {
  let publicKey: String?
}

struct FetchProductsRequest: Decodable {
  let productIds: [String]
}

struct PurchaseProductRequest: Decodable {
  let productId: String
  let appAccountToken: String?
}

struct ProductData: Codable {
  let id: String
  let title: String
  let description: String
  let price: String
  let priceCurrencyCode: String?
  let priceAmountMicros: Int64
  let productType: String
}

struct PurchaseData: Codable {
  let productId: String
  let transactionId: String
  let originalTransactionId: String
  let purchaseDate: String
  let purchaseState: String
  let platform: String
}

class VolumeKeyHandler: NSObject {
  private var audioSession: AVAudioSession?
  private var originalVolume: Float = 0.0
  private var referenceVolume: Float = 0.5
  private var previousVolume: Float = 0.5
  private var volumeView: MPVolumeView?
  private(set) var isIntercepting = false
  private var webView: WKWebView?
  private var volumeSlider: UISlider?
  private var ttsOwnsAudioSession = false
  private var ttsSessionObservers: [NSObjectProtocol] = []

  override init() {
    super.init()
    // tauri-plugin-native-tts announces claim/release of the shared audio
    // session (see claimAudioSession/deactivateRemoteCommands there). While
    // TTS owns it (playing or paused), interception must not reconfigure the
    // session: flipping the non-mixable .playback claim to .mixWithOthers
    // makes the app ineligible for the Now Playing slot (lock-screen card
    // dismissed, AirPod controls fall through to another app). Volume KVO
    // works on the TTS-held session as-is.
    let center = NotificationCenter.default
    ttsSessionObservers.append(
      center.addObserver(
        forName: Notification.Name("ReadestTTSAudioSessionClaimed"), object: nil, queue: .main
      ) { [weak self] _ in
        self?.ttsOwnsAudioSession = true
      })
    ttsSessionObservers.append(
      center.addObserver(
        forName: Notification.Name("ReadestTTSAudioSessionReleased"), object: nil, queue: .main
      ) { [weak self] _ in
        guard let self = self else { return }
        self.ttsOwnsAudioSession = false
        // TTS teardown deactivated the session, and it is unordered relative
        // to a (re)start of interception. If interception is live, re-own the
        // session so volume KVO keeps firing.
        if self.isIntercepting {
          self.configureAudioSession()
        }
      })
  }

  deinit {
    for observer in ttsSessionObservers {
      NotificationCenter.default.removeObserver(observer)
    }
  }

  private func configureAudioSession() {
    // TTS holds an active non-mixable session; leave it untouched (see init).
    if ttsOwnsAudioSession { return }
    do {
      try audioSession?.setCategory(.playback, mode: .default, options: [.mixWithOthers])
      try audioSession?.setActive(true)
    } catch {
      logger.error("Failed to activate audio session: \(error)")
    }
  }

  func startInterception(webView: WKWebView) {
    if isIntercepting {
      stopInterception()
    }

    logger.log("Starting volume key interception")
    self.webView = webView
    isIntercepting = true

    audioSession = AVAudioSession.sharedInstance()
    configureAudioSession()

    DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { [weak self] in
      guard let self = self else { return }
      self.originalVolume = self.audioSession?.outputVolume ?? 0.1
      if self.originalVolume > 0.9 {
        self.referenceVolume = 0.9
      } else if self.originalVolume < 0.1 {
        self.referenceVolume = 0.1
      } else {
        self.referenceVolume = self.originalVolume
      }
      logger.log("Reference volume set to \(self.referenceVolume)")
      self.previousVolume = self.referenceVolume
      self.setSessionVolume(self.referenceVolume)
      self.setupHiddenVolumeView()
      self.audioSession?.addObserver(
        self, forKeyPath: "outputVolume", options: [.new], context: nil)
    }

    audioSession?.addObserver(self, forKeyPath: "outputVolume", options: [.new], context: nil)
  }

  func stopInterception() {
    if !isIntercepting {
      return
    }

    logger.log("Stopping volume key interception")
    isIntercepting = false
    audioSession?.removeObserver(self, forKeyPath: "outputVolume")
    DispatchQueue.main.async { [weak self] in
      self?.setSessionVolume(self?.originalVolume ?? 0.1)
      self?.volumeView?.removeFromSuperview()
      self?.volumeView = nil
      self?.volumeSlider = nil
    }
  }

  private func setSessionVolume(_ volume: Float) {
    DispatchQueue.main.async { [weak self] in
      self?.volumeSlider?.value = volume
    }
  }

  private func setupHiddenVolumeView() {
    assert(Thread.isMainThread, "setupHiddenVolumeView must be called on main thread")
    let frame = CGRect(x: -1000, y: -1000, width: 1, height: 1)
    volumeView = MPVolumeView(frame: frame)
    volumeSlider = volumeView?.subviews.first(where: { $0 is UISlider }) as? UISlider
    if let window = UIApplication.shared.windows.first {
      window.addSubview(volumeView!)
    }
  }

  override func observeValue(
    forKeyPath keyPath: String?, of object: Any?, change: [NSKeyValueChangeKey: Any]?,
    context: UnsafeMutableRawPointer?
  ) {
    if keyPath == "outputVolume", let audioSession = self.audioSession, isIntercepting {
      let currentVolume = audioSession.outputVolume
      if currentVolume > self.previousVolume {
        DispatchQueue.main.async { [weak self] in
          self?.webView?.evaluateJavaScript(
            "window.onNativeKeyDown('VolumeUp');", completionHandler: nil)
        }
      } else if currentVolume < self.previousVolume {
        DispatchQueue.main.async { [weak self] in
          self?.webView?.evaluateJavaScript(
            "window.onNativeKeyDown('VolumeDown');", completionHandler: nil)
        }
      }
      self.previousVolume = currentVolume
      self.setSessionVolume(self.referenceVolume)
    }
  }
}

class MediaKeyHandler {
  private weak var webView: WKWebView?
  private var registered = false
  private let commandCenter = MPRemoteCommandCenter.shared()
  // native-tts registers its own targets on this shared center, so keep our
  // tokens and remove only those on stop.
  private var targets: [(MPRemoteCommand, Any)] = []

  func start(webView: WKWebView) {
    self.webView = webView
    if registered { return }
    registered = true
    commandCenter.nextTrackCommand.isEnabled = true
    commandCenter.previousTrackCommand.isEnabled = true
    let next = commandCenter.nextTrackCommand.addTarget { [weak self] _ in
      self?.forward("MediaNext")
      return .success
    }
    let previous = commandCenter.previousTrackCommand.addTarget { [weak self] _ in
      self?.forward("MediaPrevious")
      return .success
    }
    targets = [
      (commandCenter.nextTrackCommand, next),
      (commandCenter.previousTrackCommand, previous),
    ]
    logger.log("MediaKeyHandler: started")
  }

  func stop() {
    if !registered { return }
    registered = false
    for (command, token) in targets {
      command.removeTarget(token)
    }
    targets.removeAll()
    logger.log("MediaKeyHandler: stopped")
  }

  private func forward(_ name: String) {
    DispatchQueue.main.async { [weak self] in
      self?.webView?.evaluateJavaScript(
        "try { window.onNativeKeyDown('\(name)', 0); } catch (_) {}", completionHandler: nil)
    }
  }
}

// Forwards Apple Pencil gestures to JS as native page-turner keys (#5501).
// Double tap: Pencil 2 / Pro; squeeze: Pencil Pro on iPadOS 17.5+. The
// system-level pencil preference is honored when set to Off (.ignore); any
// other preferred action fires the user's in-app binding, since Readest has
// no drawing tools the system actions could apply to. Unlike MediaKeyHandler
// this is passive (no MPRemoteCommandCenter claim, never fires on iPhone),
// so it stays attached for the app's lifetime.
class PencilGestureHandler: NSObject, UIPencilInteractionDelegate {
  private weak var webView: WKWebView?

  init(webView: WKWebView) {
    self.webView = webView
  }

  // iOS 15.0-17.4 double tap; on 17.5+ the system calls didReceiveTap instead.
  @available(iOS, deprecated: 17.5)
  func pencilInteractionDidTap(_ interaction: UIPencilInteraction) {
    guard UIPencilInteraction.preferredTapAction != .ignore else { return }
    forward("PencilDoubleTap")
  }

  @available(iOS 17.5, *)
  func pencilInteraction(
    _ interaction: UIPencilInteraction, didReceiveTap tap: UIPencilInteraction.Tap
  ) {
    guard UIPencilInteraction.preferredTapAction != .ignore else { return }
    forward("PencilDoubleTap")
  }

  @available(iOS 17.5, *)
  func pencilInteraction(
    _ interaction: UIPencilInteraction, didReceiveSqueeze squeeze: UIPencilInteraction.Squeeze
  ) {
    guard squeeze.phase == .ended else { return }
    guard UIPencilInteraction.preferredSqueezeAction != .ignore else { return }
    forward("PencilSqueeze")
  }

  private func forward(_ name: String) {
    DispatchQueue.main.async { [weak self] in
      self?.webView?.evaluateJavaScript(
        "try { window.onNativeKeyDown('\(name)', 0); } catch (_) {}", completionHandler: nil)
    }
  }
}

// WebKit suppresses DOM touchmove AND touchend near native selection handles
// (311216@main, iPadOS 27). Observe the UIKit stream without recognizing or
// preventing a gesture, so the reader can dwell at an edge and cancel on release.
private final class SelectionTouchObserver: UIGestureRecognizer {
  private weak var webView: WKWebView?
  private var trackedTouch: UITouch?
  private var lastMoveTime: TimeInterval = 0

  init(webView: WKWebView) {
    self.webView = webView
    super.init(target: nil, action: nil)
    cancelsTouchesInView = false
    delaysTouchesBegan = false
    delaysTouchesEnded = false
    allowedTouchTypes = [NSNumber(value: UITouch.TouchType.direct.rawValue)]
  }

  override func canPrevent(_ preventedGestureRecognizer: UIGestureRecognizer) -> Bool { false }
  override func canBePrevented(by preventingGestureRecognizer: UIGestureRecognizer) -> Bool {
    false
  }

  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
    // A second finger is a pinch, not a selection-handle drag.
    guard trackedTouch == nil, touches.count == 1, let touch = touches.first else {
      if let touch = trackedTouch { forward("touchcancel", touch: touch) }
      state = .failed
      return
    }
    trackedTouch = touch
    lastMoveTime = 0
    forward("touchstart", touch: touch)
  }

  /// Forwards the tracked finger at up to 60 Hz so claimed edge turns can
  /// continue when WebKit suppresses DOM touch events. Other touches are ignored.
  override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
    guard let touch = trackedTouch, touches.contains(touch) else { return }
    // Edge page turns also use this stream when WebKit loses the DOM touch.
    // Keep their fallback finger tracking at display cadence, rather than 10Hz.
    guard touch.timestamp - lastMoveTime >= 1.0 / 60.0 else { return }
    lastMoveTime = touch.timestamp
    forward("touchmove", touch: touch)
  }

  override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
    guard let touch = trackedTouch, touches.contains(touch) else { return }
    forward("touchend", touch: touch)
    state = .failed
  }

  override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
    if let touch = trackedTouch { forward("touchcancel", touch: touch) }
    state = .failed
  }

  override func reset() {
    trackedTouch = nil
    super.reset()
  }

  private func forward(_ type: String, touch: UITouch) {
    guard let webView = webView else { return }
    let point = touch.location(in: webView)
    // The shared native-touch contract uses device pixels, not UIKit points.
    let scale = webView.window?.screen.scale ?? UIScreen.main.scale
    webView.evaluateJavaScript(
      """
      window.onNativeTouch?.({type: '\(type)', pointerId: 0,
        x: \(point.x * scale), y: \(point.y * scale), pressure: \(touch.force),
        pointerCount: 1, timestamp: \(touch.timestamp * 1000)});
      """, completionHandler: nil)
  }
}

class WebViewLifecycleManager: NSObject {
  private weak var webView: WKWebView?
  private var originalNavigationDelegate: WKNavigationDelegate?
  private var isMonitoring = false
  private var lastBackgroundTime: Date?
  private var backgroundTimeThreshold: TimeInterval = 180.0
  /// Called when the page is lost or replaced by a new document.
  var onDocumentChange: (() -> Void)?
  // The page showing now, across client-side navigation too (pushState
  // changes the WebView's URL without a didFinish), for reopening it when the
  // content process dies (#8924). Kept in memory only: a cold launch has none
  // and opens the saved full-load URL as before, so an app killed on the
  // audiobook player doesn't relaunch into it and start playing.
  private var currentRoute: String?
  private var urlObservation: NSKeyValueObservation?
  // When a termination last reopened currentRoute. A page whose load kills
  // the content process would otherwise be reopened forever; a second
  // termination this soon falls back to the saved URL instead.
  private var lastRouteRecovery: Date?
  private let routeRecoveryWindow: TimeInterval = 60
  // The route a termination reopened. Its load isn't a page the app opened
  // itself, so didFinish doesn't save it: a later cold launch would reopen
  // it, and the player would start playing.
  private var reopenedRoute: String?

  func startMonitoring(webView: WKWebView) {
    self.webView = webView
    originalNavigationDelegate = webView.navigationDelegate
    webView.navigationDelegate = self
    urlObservation = webView.observe(\.url, options: [.new]) { [weak self] _, change in
      guard let urlString = (change.newValue ?? nil)?.absoluteString,
        urlString.hasPrefix("http") || urlString.hasPrefix("tauri")
      else { return }
      self?.currentRoute = urlString
    }
    isMonitoring = true
    logger.log("WebViewLifecycleManager: Started monitoring WebView")
  }

  func stopMonitoring() {
    urlObservation = nil
    isMonitoring = false
    if let original = originalNavigationDelegate {
      webView?.navigationDelegate = original
    }

    logger.log("WebViewLifecycleManager: Stopped monitoring WebView")
  }

  func handleAppWillEnterForeground() {
    guard isMonitoring, let webView = webView else {
      logger.warning(
        "WebViewLifecycleManager: Cannot handle foreground - not monitoring or webView is nil")
      return
    }

    logger.log("WebViewLifecycleManager: App entering foreground")

    var timeInBackground: TimeInterval = 0
    if let backgroundTime = lastBackgroundTime {
      timeInBackground = Date().timeIntervalSince(backgroundTime)
      logger.log("WebViewLifecycleManager: Time in background: \(timeInBackground)s")
    }

    // If app was backgrounded for more than threshold, check WebView health
    if timeInBackground > backgroundTimeThreshold {
      logger.log(
        "WebViewLifecycleManager: App was backgrounded for \(timeInBackground)s, checking WebView health..."
      )
      checkAndRecoverWebView(webView, reason: "long_background")
    } else {
      // Still do a quick check after a small delay
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [weak self] in
        self?.quickHealthCheck(webView)
      }
    }

    lastBackgroundTime = nil
  }

  func handleAppWillResignActive() {
    logger.log("WebViewLifecycleManager: App will resign active")
    guard let webView = webView else { return }
    webView.evaluateJavaScript("window.location.href") { result, error in
      if let error = error {
        logger.error("WebViewLifecycleManager: Failed to capture URL on background: \(error)")
        return
      }

      if let urlString = result as? String {
        if urlString.hasPrefix("http") || urlString.hasPrefix("tauri") {
          UserDefaults.standard.set(urlString, forKey: "tauri_last_valid_url")
          logger.log("WebViewLifecycleManager: Saved valid URL")
        }
      }
    }
  }

  func handleAppDidEnterBackground() {
    lastBackgroundTime = Date()
  }

  private func quickHealthCheck(_ webView: WKWebView) {
    logger.log("WebViewLifecycleManager: Performing quick health check")

    webView.evaluateJavaScript("window.location.href") { [weak self] result, error in
      if let error = error {
        logger.error("WebViewLifecycleManager: Quick health check failed: \(error)")
        self?.checkAndRecoverWebView(webView, reason: "health_check_failed")
      } else if let urlString = result as? String {
        if urlString.contains("about:blank") || urlString.isEmpty {
          logger.warning("WebViewLifecycleManager: WebView showing about:blank!")
          self?.recoverWebView(webView, reason: "about_blank")
        }
      }
    }
  }

  private func checkAndRecoverWebView(_ webView: WKWebView, reason: String) {
    logger.log("WebViewLifecycleManager: Checking WebView health (reason: \(reason))")

    DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [weak self] in
      webView.evaluateJavaScript("window.location.href") { result, error in
        if let error = error {
          logger.error("WebViewLifecycleManager: Error checking WebView URL: \(error)")
          self?.recoverWebView(webView, reason: "js_error_\(reason)")
        } else if let urlString = result as? String {
          logger.log("WebViewLifecycleManager: Current URL after \(reason): \(urlString)")
          if urlString.contains("about:blank") || urlString.isEmpty {
            logger.warning("WebViewLifecycleManager: Detected blank WebView after \(reason)")
            self?.recoverWebView(webView, reason: reason)
          } else {
            logger.log("WebViewLifecycleManager: WebView appears healthy")
          }
        }
      }
    }
  }

  private func recoverWebView(_ webView: WKWebView, reason: String) {
    logger.log("WebViewLifecycleManager: Recovering WebView (reason: \(reason))")

    if let lastURL = UserDefaults.standard.string(forKey: "tauri_last_valid_url"),
      let url = URL(string: lastURL)
    {
      logger.log("WebViewLifecycleManager: Reloading from saved URL: \(lastURL)")
      webView.load(URLRequest(url: url))
    } else {
      logger.log("WebViewLifecycleManager: No saved URL, performing standard reload")
      webView.reload()
    }
  }
}

extension WebViewLifecycleManager: WKNavigationDelegate {

  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    logger.error("WebViewLifecycleManager: WebContent process TERMINATED!️")
    onDocumentChange?()
    let recentlyReopened = lastRouteRecovery.map {
      Date().timeIntervalSince($0) < routeRecoveryWindow
    }
    if recentlyReopened != true, let route = currentRoute, let url = URL(string: route) {
      lastRouteRecovery = Date()
      reopenedRoute = route
      logger.log("WebViewLifecycleManager: Reloading the current route: \(route)")
      webView.load(URLRequest(url: url))
    } else {
      recoverWebView(webView, reason: "process_terminated")
    }

    if let original = originalNavigationDelegate,
      original.responds(to: #selector(webViewWebContentProcessDidTerminate(_:)))
    {
      original.webViewWebContentProcessDidTerminate?(webView)
    }
  }

  // Save successful navigation URLs
  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    if let url = webView.url {
      let urlString = url.absoluteString

      if urlString == reopenedRoute {
        reopenedRoute = nil
      } else if urlString.hasPrefix("http") || urlString.hasPrefix("tauri") {
        UserDefaults.standard.set(urlString, forKey: "tauri_last_valid_url")
        logger.log("WebViewLifecycleManager: Saved valid URL")
      }
    }

    if let original = originalNavigationDelegate,
      original.responds(to: #selector(webView(_:didFinish:)))
    {
      original.webView?(webView, didFinish: navigation)
    }
  }

  // Proxy other important navigation delegate methods
  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    logger.error("WebViewLifecycleManager: Navigation failed: \(error)")

    if let original = originalNavigationDelegate,
      original.responds(to: #selector(webView(_:didFail:withError:)))
    {
      original.webView?(webView, didFail: navigation, withError: error)
    }
  }

  func webView(
    _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
    withError error: Error
  ) {
    logger.error("WebViewLifecycleManager: Provisional navigation failed: \(error)")

    if let original = originalNavigationDelegate,
      original.responds(to: #selector(webView(_:didFailProvisionalNavigation:withError:)))
    {
      original.webView?(webView, didFailProvisionalNavigation: navigation, withError: error)
    }
  }

  func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
    if let original = originalNavigationDelegate,
      original.responds(to: #selector(webView(_:didStartProvisionalNavigation:)))
    {
      original.webView?(webView, didStartProvisionalNavigation: navigation)
    }
  }

  func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
    onDocumentChange?()
    if let original = originalNavigationDelegate,
      original.responds(to: #selector(webView(_:didCommit:)))
    {
      original.webView?(webView, didCommit: navigation)
    }
  }

  func webView(
    _ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    if let original = originalNavigationDelegate {
      original.webView?(
        webView, decidePolicyFor: navigationAction, decisionHandler: decisionHandler)
    } else {
      decisionHandler(.allow)
    }
  }

  func webView(
    _ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse,
    decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
  ) {
    if let original = originalNavigationDelegate {
      original.webView?(
        webView, decidePolicyFor: navigationResponse, decisionHandler: decisionHandler)
    } else {
      decisionHandler(.allow)
    }
  }
}

class NativeBridgePlugin: Plugin {
  private var webView: WKWebView?
  // Native cover for the two-column page curl (#6106): a snapshot view of a
  // region, placed as a sibling above the webview so `capture_webview_region`
  // (which renders the webview's own layer tree) does not see it while the
  // user keeps seeing the frozen pixels. Tokens keep a stale uncover from an
  // interrupted turn from removing the next turn's cover.
  private var turnCoverView: UIView?
  private var turnCoverToken: Int = 0
  private var nativePaper: NativePaperTurn?
  private var authSession: ASWebAuthenticationSession?
  private var currentOrientationMask: UIInterfaceOrientationMask = .all
  private var originalDelegate: UIApplicationDelegate?
  private var webViewLifecycleManager: WebViewLifecycleManager?
  private var pencilGestureHandler: PencilGestureHandler?
  private var traitChangeRegistered = false
  // The in-app browser currently presented by `open_web_browser` (#5775);
  // `set_web_browser_status` pushes import results into its banner.
  private weak var activeWebBrowser: WebBrowserController?

  // Screen-brightness management. `UIScreen.main.brightness` is a *global*
  // device setting, not a per-window one: once the app writes to it, iOS
  // suppresses ambient auto-brightness and the override survives backgrounding,
  // leaving the system stuck at the app's level until the user nudges it
  // manually (issue #4885). We remember the value that was there before the
  // first override so we can hand it back whenever the app leaves the
  // foreground; on return the override is re-applied over the fresh system
  // value. A `persist` write (System Screen Brightness mode) is not an override:
  // it becomes the system brightness and is never handed back (#6374).
  private var appDesiredBrightness: CGFloat?
  private var systemBrightnessBeforeOverride: CGFloat?

  @objc public override func load(webview: WKWebView) {
    self.webView = webview
    logger.log("NativeBridgePlugin loaded")

    // Suppress the iOS system text-selection edit menu so it never
    // covers Readest's annotation toolbar. See ContextMenuSuppressor.
    ContextMenuSuppressor.installIfNeeded()
    webview.addGestureRecognizer(SelectionTouchObserver(webView: webview))

    // Register a WKScriptMessageHandler so JS can signal when its
    // share-extension hook has mounted. On `{type: 'ready'}` we run a
    // sync immediately, which is the cold-start path (app launched
    // because the Share Extension just woke it up, JS may not have been
    // listening when the first `appDidBecomeActive` fired).
    webview.configuration.userContentController.add(
      ShareBridgeMessageHandler(owner: self), name: "readestShareBridge")

    webViewLifecycleManager = WebViewLifecycleManager()
    webViewLifecycleManager?.startMonitoring(webView: webview)
    webViewLifecycleManager?.onDocumentChange = { [weak self] in self?.nativePaper?.reset() }
    logger.log("NativeBridgePlugin: WebView lifecycle monitoring activated")

    // Forward Apple Pencil double-tap / squeeze gestures as native keys for
    // the hardware page turner (#5501).
    let pencilHandler = PencilGestureHandler(webView: webview)
    pencilGestureHandler = pencilHandler
    let pencilInteraction = UIPencilInteraction()
    pencilInteraction.delegate = pencilHandler
    webview.addInteraction(pencilInteraction)

    // iPhone Duo: folding the inner display part way changes the folding
    // region without resizing the web view, so tell JS to refetch it.
    #if canImport(UIKit, _version: 9127.0.85)  // iOS 27.1 SDK: the hinge API
    if NativeBridgePlugin.isIPhoneDuo, #available(iOS 27.1, *) {
      let hingeInteraction = UIHingeInteraction { [weak self] _, update in
        guard let self else { return }
        let status = NativeBridgePlugin.hingeStatusName(update.hinge?.status)
        let statusChanged = status != self.lastHingeStatus
        self.lastHingeStatus = status
        // The folding region can change with the angle inside one status, so
        // forward those too, at most every 250ms plus one trailing update.
        if statusChanged || Date().timeIntervalSince(self.lastHingeEvent) >= 0.25 {
          self.sendHingeEvent()
        } else if self.pendingHingeEvent == nil {
          let event = DispatchWorkItem { [weak self] in self?.sendHingeEvent() }
          self.pendingHingeEvent = event
          DispatchQueue.main.asyncAfter(deadline: .now() + 0.25, execute: event)
        }
      }
      webview.addInteraction(hingeInteraction)
    }
    #endif

    // The WKWebView never fires the `prefers-color-scheme` media query
    // `change` event while the app stays foregrounded, so observe the
    // native appearance and push changes to JS instead. Registration is
    // deferred because the window scene may not be connected yet.
    DispatchQueue.main.async { [weak self] in
      self?.registerTraitChangeObserverIfNeeded()
    }

    NotificationCenter.default.addObserver(
      self,
      selector: #selector(appDidBecomeActive),
      name: UIApplication.didBecomeActiveNotification,
      object: nil
    )

    NotificationCenter.default.addObserver(
      self,
      selector: #selector(appDidEnterBackground),
      name: UIApplication.didEnterBackgroundNotification,
      object: nil
    )

    NotificationCenter.default.addObserver(
      self,
      selector: #selector(appWillResignActive),
      name: UIApplication.willResignActiveNotification,
      object: nil
    )

    NotificationCenter.default.addObserver(
      self,
      selector: #selector(appWillEnterForeground),
      name: UIApplication.willEnterForegroundNotification,
      object: nil
    )

    if let app = UIApplication.value(forKey: "sharedApplication") as? UIApplication {
      self.originalDelegate = app.delegate
      app.delegate = self
    } else {
      Logger.error("NativeBridgePlugin: Failed to get shared application")
    }

    // Re-acquire security-scoped access for every external library
    // folder the user registered in a previous session. Done here in
    // `load` so the WebView can issue fs reads against those paths as
    // soon as the JS layer comes up. See `FolderBookmarkStore`
    // for the why and how.
    FolderBookmarkStore.restoreAllPersisted()
  }

  @objc func appWillEnterForeground() {
    logger.log("NativeBridgePlugin: App will enter foreground")
    webViewLifecycleManager?.handleAppWillEnterForeground()
  }

  @objc func appDidBecomeActive() {
    // Re-capture the system value (the user may have changed it in Control
    // Center) and re-apply the override. Control Center only resigns active and
    // never fires `visibilitychange`, so JS can't re-apply it here (#6374).
    if let desired = appDesiredBrightness {
      systemBrightnessBeforeOverride = UIScreen.main.brightness
      UIScreen.main.brightness = desired
    }
    if volumeKeyHandler != nil {
      activateVolumeKeyInterception()
    }
    registerTraitChangeObserverIfNeeded()
    // Fallback for iOS < 17 (no `registerForTraitChanges`): re-check the
    // appearance whenever the app becomes active, e.g. after toggling
    // dark mode from Control Center.
    notifyColorSchemeChange()
    syncShareExtensionState()
  }

  /// JS-initiated entry point. The share-extension JS hook calls
  /// `window.webkit.messageHandlers.readestShareBridge.postMessage({type:'ready'})`
  /// once mounted, which routes here so the cold-start drain happens
  /// even when the JS hook wasn't listening at app launch.
  @objc func syncShareExtensionStateFromJS() {
    syncShareExtensionState()
  }

  /// Bridge between the Readest Share Extension (separate process) and
  /// the host app's JS, via the App Group container at
  /// `group.com.bilingify.readest`. Two directions on every activation:
  ///
  ///   1. Groups (host → extension). Read the current library group list
  ///      from JS (`window.__readestGetGroups`) and persist it so the
  ///      extension's picker shows up-to-date options next time the user
  ///      shares. If the JS function isn't installed yet (cold start, hook
  ///      hasn't mounted), no-op — the next activation will refresh.
  ///
  ///   2. Pending saves (extension → host). Drain any queued saves the
  ///      extension wrote, hand them to JS
  ///      (`window.__readestOnShareExtensionPending`), then clear the
  ///      queue only if JS confirmed receipt. If JS isn't ready yet,
  ///      leave the queue intact — the next activation (or the JS hook
  ///      on its own mount) will pick them up.
  private func syncShareExtensionState() {
    DispatchQueue.main.async { [weak self] in
      guard let self = self, let webView = self.webView else { return }
      // Pull groups + the user-locale "Default" label from JS → App Group.
      webView.evaluateJavaScript(
        "(window.__readestGetGroups && window.__readestGetGroups()) || null"
      ) { result, _ in
        guard let payload = result as? [String: Any] else { return }
        if let array = payload["groups"] as? [[String: Any]] {
          let groups: [AppGroupBridge.LibraryGroup] = array.compactMap { item in
            guard let id = item["id"] as? String, let name = item["name"] as? String else {
              return nil
            }
            return AppGroupBridge.LibraryGroup(id: id, name: name)
          }
          AppGroupBridge.writeGroups(groups)
        }
        if let defaultName = payload["defaultGroupName"] as? String, !defaultName.isEmpty {
          AppGroupBridge.writeDefaultGroupName(defaultName)
        }
      }
      // Push pending saves → JS, clear queue iff JS confirmed.
      let saves = AppGroupBridge.readPendingSaves()
      guard !saves.isEmpty else { return }
      let payload: [[String: Any?]] = saves.map { save in
        [
          "url": save.url,
          "groupId": save.groupId,
          "groupName": save.groupName,
          "htmlFile": save.htmlFile,
          "textFile": save.textFile,
          "title": save.title,
          "addedAt": save.addedAt,
        ]
      }
      guard let json = try? JSONSerialization.data(withJSONObject: payload, options: []),
        let jsonString = String(data: json, encoding: .utf8)
      else { return }
      let script =
        "(window.__readestOnShareExtensionPending && window.__readestOnShareExtensionPending(\(jsonString))) === true"
      webView.evaluateJavaScript(script) { result, _ in
        if let acknowledged = result as? Bool, acknowledged {
          AppGroupBridge.clearPendingSaves()
        }
      }
    }
  }

  // Resolves the foreground window scene. Its trait collection reflects
  // the real system appearance and is unaffected by the per-window
  // `overrideUserInterfaceStyle` that `set_system_ui_visibility` applies.
  private func foregroundWindowScene() -> UIWindowScene? {
    let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
    return scenes.first { $0.activationState == .foregroundActive } ?? scenes.first
  }

  private func systemColorScheme() -> String {
    let userInterfaceStyle =
      foregroundWindowScene()?.traitCollection.userInterfaceStyle
      ?? UITraitCollection.current.userInterfaceStyle
    return (userInterfaceStyle == .dark) ? "dark" : "light"
  }

  private func registerTraitChangeObserverIfNeeded() {
    guard !traitChangeRegistered, #available(iOS 17.0, *) else { return }
    guard let windowScene = foregroundWindowScene() else { return }
    traitChangeRegistered = true
    MainActor.assumeIsolated {
      windowScene.registerForTraitChanges([UITraitUserInterfaceStyle.self]) {
        [weak self] (_: UIWindowScene, _: UITraitCollection) in
        self?.notifyColorSchemeChange()
      }
    }
  }

  private func notifyColorSchemeChange() {
    DispatchQueue.main.async { [weak self] in
      guard let self = self, let webView = self.webView else { return }
      let colorScheme = self.systemColorScheme()
      webView.evaluateJavaScript(
        "try { window.onNativeColorSchemeChange && window.onNativeColorSchemeChange('\(colorScheme)'); } catch (_) {}",
        completionHandler: nil)
    }
  }

  // iOS ignores brightness writes once the app has resigned the foreground.
  @objc func appWillResignActive() {
    if appDesiredBrightness != nil, let original = systemBrightnessBeforeOverride {
      UIScreen.main.brightness = original
    }
  }

  @objc func appDidEnterBackground() {
    logger.log("NativeBridgePlugin: App did enter background")
    if let handler = volumeKeyHandler, handler.isIntercepting {
      handler.stopInterception()
    }
    webViewLifecycleManager?.handleAppDidEnterBackground()
  }

  func activateVolumeKeyInterception() {
    if volumeKeyHandler == nil {
      volumeKeyHandler = VolumeKeyHandler()
    }

    if let webView = self.webView {
      volumeKeyHandler?.stopInterception()
      volumeKeyHandler?.startInterception(webView: webView)
    } else {
      logger.warning("Cannot activate volume key interception: webView is nil")
    }
  }

  deinit {
    webViewLifecycleManager?.stopMonitoring()
    webViewLifecycleManager = nil

    NotificationCenter.default.removeObserver(self)
  }

  private struct AssociatedKeys {
    static var volumeKeyHandler = "volumeKeyHandler"
    static var interceptingVolumeKeys = "interceptingVolumeKeys"
    static var mediaKeyHandler = "mediaKeyHandler"
    static var mediaKeyState = "mediaKeyState"
  }

  private var volumeKeyHandler: VolumeKeyHandler? {
    get {
      return objc_getAssociatedObject(self, &AssociatedKeys.volumeKeyHandler) as? VolumeKeyHandler
    }
    set {
      objc_setAssociatedObject(
        self, &AssociatedKeys.volumeKeyHandler, newValue, .OBJC_ASSOCIATION_RETAIN)
    }
  }

  private var interceptingVolumeKeys: Bool {
    get {
      return objc_getAssociatedObject(self, &AssociatedKeys.interceptingVolumeKeys) as? Bool
        ?? false
    }
    set {
      objc_setAssociatedObject(
        self, &AssociatedKeys.interceptingVolumeKeys, newValue, .OBJC_ASSOCIATION_RETAIN)
    }
  }

  private var mediaKeyHandler: MediaKeyHandler? {
    get {
      return objc_getAssociatedObject(self, &AssociatedKeys.mediaKeyHandler) as? MediaKeyHandler
    }
    set {
      objc_setAssociatedObject(
        self, &AssociatedKeys.mediaKeyHandler, newValue, .OBJC_ASSOCIATION_RETAIN)
    }
  }

  // Bit 0 = pageTurnerKeys interception, bit 1 = learn mode.
  private var mediaKeyState: Int {
    get {
      return objc_getAssociatedObject(self, &AssociatedKeys.mediaKeyState) as? Int ?? 0
    }
    set {
      objc_setAssociatedObject(
        self, &AssociatedKeys.mediaKeyState, newValue, .OBJC_ASSOCIATION_RETAIN)
    }
  }

  private func updateMediaKeyHandler() {
    let shouldRun = mediaKeyState != 0
    if shouldRun {
      if mediaKeyHandler == nil {
        mediaKeyHandler = MediaKeyHandler()
      }
      if let webView = self.webView {
        mediaKeyHandler?.start(webView: webView)
      } else {
        logger.warning("Cannot start media key handler: webView is nil")
      }
    } else {
      mediaKeyHandler?.stop()
      mediaKeyHandler = nil
    }
  }

  // OBSOLETE for TTS (no JS callers since 2026-07): the native-tts plugin now
  // claims the audio session itself (non-mixable .playback/.spokenAudio) when
  // its media session activates. The .mixWithOthers set here disqualifies the
  // app from Now Playing — do not reintroduce calls around TTS playback.
  @objc public func use_background_audio(_ invoke: Invoke) {
    do {
      let args = try invoke.parseArgs(UseBackgroundAudioRequestArgs.self)
      let enabled = args.enabled
      let session = AVAudioSession.sharedInstance()
      if enabled {
        try session.setCategory(.playback, mode: .default, options: [.mixWithOthers])
        try session.setActive(true)
        logger.log("AVAudioSession activated")
      } else {
        try session.setActive(false)
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
        logger.log("AVAudioSession deactivated")
      }
      invoke.resolve()
    } catch {
      logger.error("Failed to set up audio session: \(error)")
    }
  }

  // Suppress a piece of the OS selection UI. target "gesture": the long-press
  // text selection for non-editable content, while instant-highlight owns the
  // hold (see TextSelectionSuppressor). target "menu": the edit menu for
  // non-editable content, which ContextMenuSuppressor keeps off until the app
  // lifts it for selected app text (#8045).
  @objc public func set_selection_suppressed(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(SetSelectionSuppressedRequestArgs.self)
    DispatchQueue.main.async {
      if args.target == "gesture" {
        TextSelectionSuppressor.setSuppressed(args.suppressed)
      } else if args.target == "menu" {
        ContextMenuSuppressor.suppressed = args.suppressed
      }
    }
    invoke.resolve()
  }

  @objc public func auth_with_safari(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(SafariAuthRequestArgs.self)
    let authUrl = URL(string: args.authUrl)!
    let callbackScheme = args.callbackScheme ?? "readest"

    authSession = ASWebAuthenticationSession(url: authUrl, callbackURLScheme: callbackScheme) {
      [weak self] callbackURL, error in
      guard let strongSelf = self else { return }

      if let error = error {
        logger.error("Auth session error: \(error.localizedDescription)")
        invoke.reject(error.localizedDescription)
        return
      }

      if let callbackURL = callbackURL {
        strongSelf.authSession?.cancel()
        strongSelf.authSession = nil
        invoke.resolve(["redirectUrl": callbackURL.absoluteString])
      }
    }

    if #available(iOS 13.0, *) {
      authSession?.presentationContextProvider = self
    }

    let started = authSession?.start() ?? false
    logger.log("Auth session start result: \(started)")
  }

  @objc public func set_system_ui_visibility(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(SetSystemUIVisibilityRequestArgs.self)
    let visible = args.visible
    let darkMode = args.darkMode

    DispatchQueue.main.async {
      guard let keyWindow = self.appWindow() else {
        logger.error("No key window found")
        invoke.resolve(["success": false, "error": "No key window found"])
        return
      }
      keyWindow.overrideUserInterfaceStyle = darkMode ? .dark : .light
      let before = keyWindow.safeAreaInsets
      // Apps built with the iOS 27 SDK can no longer hide the status bar with
      // UIApplication.setStatusBarHidden (SDK 26 builds still can), so hide it
      // through the root view controller. tao's TaoUIViewController implements
      // prefersStatusBarHidden and setPrefersStatusBarHidden:, which calls
      // setNeedsStatusBarAppearanceUpdate. Needs
      // UIViewControllerBasedStatusBarAppearance = YES in Info.plist.
      let rootViewController = keyWindow.rootViewController
      let applied = self.setPreference(
        "setPrefersStatusBarHidden:", to: !visible, on: rootViewController)
      // The home indicator hides with the status bar, never on its own: iOS
      // empties the Dynamic Island while an app hides either one, so other
      // apps' Live Activities show wherever the status bar does (#7471).
      _ = self.setPreference(
        "setPrefersHomeIndicatorAutoHidden:", to: !visible, on: rootViewController)
      keyWindow.layoutIfNeeded()
      // The safe area follows the status bar a moment later (iPhone Duo's side
      // strip is an 84pt inset on the inner display). Resolve once it has, so
      // a follow-up get_safe_area_insets reads the insets for the new state.
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) {
        let after = keyWindow.safeAreaInsets
        logger.log(
          "set_system_ui_visibility visible=\(visible) insets before=\(NSCoder.string(for: before), privacy: .public) after=\(NSCoder.string(for: after), privacy: .public)"
        )
        if applied {
          invoke.resolve(["success": true])
        } else {
          invoke.resolve(["success": false, "error": "Root view controller cannot hide the status bar"])
        }
      }
    }
  }

  /// The window that hosts the webview. It exists even before tao's window has
  /// a UIWindowScene (a CarPlay-first launch), so prefer it over the scene
  /// lookup, which is the fallback.
  private func appWindow() -> UIWindow? {
    if let window = webView?.window { return window }
    let windows = UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
      .flatMap { $0.windows }
    return windows.first(where: { $0.isKeyWindow }) ?? windows.first
  }

  /// Calls one of tao's TaoUIViewController setters, such as
  /// `setPrefersStatusBarHidden:`, which also asks UIKit to re-read the
  /// preference. Returns false when the view controller does not respond to
  /// it, so the caller can report the failure.
  private func setPreference(
    _ setterName: String, to value: Bool, on viewController: UIViewController?
  ) -> Bool {
    let selector = NSSelectorFromString(setterName)
    guard let viewController = viewController, viewController.responds(to: selector) else {
      logger.error("Root view controller has no \(setterName): \(String(describing: viewController))")
      return false
    }
    typealias Setter = @convention(c) (AnyObject, Selector, Bool) -> Void
    let setter = unsafeBitCast(viewController.method(for: selector), to: Setter.self)
    setter(viewController, selector, value)
    return true
  }

  @objc public func get_sys_fonts_list(_ invoke: Invoke) throws {
    var fontDict: [String: String] = [:]

    for family in UIFont.familyNames.sorted() {
      if let localized = getLocalizedDisplayName(familyName: family) {
        fontDict[family] = localized
      } else {
        let fontNames = UIFont.fontNames(forFamilyName: family)
        if fontNames.isEmpty {
          fontDict[family] = family
        } else {
          for fontName in fontNames {
            fontDict[fontName] = family
          }
        }
      }
    }

    invoke.resolve(["fonts": fontDict])
  }

  @objc public func intercept_keys(_ invoke: Invoke) {
    do {
      let args = try invoke.parseArgs(InterceptKeysRequestArgs.self)

      if let volumeKeys = args.volumeKeys {
        if volumeKeys {
          self.activateVolumeKeyInterception()
        } else {
          // Stop intercepting but KEEP the handler alive — do NOT nil it. Its
          // ReadestTTSAudioSessionClaimed/Released observers must survive the
          // play/pause cycle. usePagination releases interception the instant TTS
          // starts playing (the `ttsPlaying` gate) — which is exactly when
          // tauri-plugin-native-tts posts "Claimed" — and re-acquires it on
          // pause. If the handler is destroyed here, that fire-once "Claimed" is
          // lost, and the fresh handler built on the next pause has
          // ttsOwnsAudioSession=false, so it reconfigures the TTS-owned session
          // to .mixWithOthers. A mixable session is ineligible for Now Playing,
          // so iOS vacates the slot and AirPods / lock-screen play resumes
          // whatever app played before us. A single long-lived handler catches
          // the claim and leaves the TTS session untouched.
          self.volumeKeyHandler?.stopInterception()
        }
      }

      if let pageTurnerKeys = args.pageTurnerKeys {
        mediaKeyState = pageTurnerKeys ? (mediaKeyState | 1) : (mediaKeyState & ~1)
      }
      if let learnMode = args.learnMode {
        mediaKeyState = learnMode ? (mediaKeyState | 2) : (mediaKeyState & ~2)
      }
      if args.pageTurnerKeys != nil || args.learnMode != nil {
        DispatchQueue.main.async { [weak self] in
          self?.updateMediaKeyHandler()
        }
      }

      invoke.resolve()
    } catch {
      invoke.reject(error.localizedDescription)
    }
  }

  @objc public func lock_screen_orientation(_ invoke: Invoke) throws {
    guard let args = try? invoke.parseArgs(LockScreenOrientationRequestArgs.self) else {
      return invoke.reject("Invalid arguments")
    }

    DispatchQueue.main.async {
      UIDevice.current.beginGeneratingDeviceOrientationNotifications()
      let orientation = args.orientation ?? "auto"
      switch orientation.lowercased() {
      case "portrait":
        self.changeOrientation(.portrait)
      case "landscape":
        self.changeOrientation(.landscape)
      case "auto":
        self.changeOrientation(.all)
      default:
        invoke.reject("Invalid orientation mode")
        return
      }

      invoke.resolve()
    }
  }

  private func changeOrientation(_ orientationMask: UIInterfaceOrientationMask) {
    self.currentOrientationMask = orientationMask
    if #available(iOS 16.0, *) {
      if let windowScene = UIApplication.shared.connectedScenes.first as? UIWindowScene {
        for window in windowScene.windows {
          if let rootVC = window.rootViewController {
            rootVC.setNeedsUpdateOfSupportedInterfaceOrientations()
          }
        }
        // Release any iOS 26 lock first so it can't block this request.
        if #available(iOS 26.0, *) {
          OrientationLock.apply(.all, in: windowScene)
        }
        if orientationMask == .all {
          windowScene.requestGeometryUpdate(.iOS(interfaceOrientations: .all)) { error in
            logger.error("Orientation update error: \(error.localizedDescription)")
            DispatchQueue.main.async {
              UIViewController.attemptRotationToDeviceOrientation()
            }
          }
        } else {
          windowScene.requestGeometryUpdate(.iOS(interfaceOrientations: orientationMask)) { error in
            logger.error("Orientation update error: \(error.localizedDescription)")
            // Resizable scenes refuse the request; lock through the iOS 26
            // preference instead, unless the reader has picked again since.
            if #available(iOS 26.0, *) {
              DispatchQueue.main.async {
                guard self.currentOrientationMask == orientationMask else { return }
                OrientationLock.apply(orientationMask, in: windowScene)
              }
            }
          }
        }
      }
    } else {
      if orientationMask == .all {
        UIViewController.attemptRotationToDeviceOrientation()
      } else {
        let specificOrientation: UIInterfaceOrientation
        if orientationMask.contains(.portrait) {
          specificOrientation = .portrait
        } else if orientationMask.contains(.landscape) {
          let currentOrientation = UIDevice.current.orientation
          if currentOrientation == .landscapeLeft {
            specificOrientation = .landscapeRight
          } else if currentOrientation == .landscapeRight {
            specificOrientation = .landscapeLeft
          } else {
            specificOrientation = .landscapeRight
          }
        } else {
          specificOrientation = .portrait
        }
        UIDevice.current.setValue(specificOrientation.rawValue, forKey: "orientation")
        UIViewController.attemptRotationToDeviceOrientation()
      }
    }
  }

  @objc public func iap_is_available(_ invoke: Invoke) {
    invoke.resolve(["available": true])
  }

  @objc public func iap_initialize(_ invoke: Invoke) {
    StoreKitManager.shared.initialize()
    invoke.resolve(["success": true])
  }

  @objc public func iap_fetch_products(_ invoke: Invoke) {
    do {
      let args = try invoke.parseArgs(FetchProductsRequest.self)

      StoreKitManager.shared.fetchProducts(productIds: args.productIds) { products in
        let productsData: [ProductData] = products.map { product in
          return ProductData(
            id: product.productIdentifier,
            title: product.localizedTitle,
            description: product.localizedDescription,
            price: product.price.stringValue,
            priceCurrencyCode: product.priceLocale.currencyCode,
            priceAmountMicros: Int64(product.price.doubleValue * 1_000_000),
            productType: product.productIdentifier.contains("monthly")
              || product.productIdentifier.contains("yearly") ? "subscription" : "consumable"
          )
        }
        invoke.resolve(["products": productsData])
      }
    } catch {
      invoke.reject("Failed to parse fetch products arguments: \(error.localizedDescription)")
    }
  }

  @objc public func iap_purchase_product(_ invoke: Invoke) {
    do {
      let args = try invoke.parseArgs(PurchaseProductRequest.self)

      StoreKitManager.shared.fetchProducts(productIds: [args.productId]) { products in
        guard let product = products.first else {
          invoke.reject("Product not found")
          return
        }

        StoreKitManager.shared.purchase(
          product: product, appAccountToken: args.appAccountToken
        ) { result in
          switch result {
          case .success(let txn):
            let purchase = PurchaseData(
              productId: txn.payment.productIdentifier,
              transactionId: txn.transactionIdentifier ?? "",
              originalTransactionId: txn.original?.transactionIdentifier ?? txn
                .transactionIdentifier ?? "",
              purchaseDate: ISO8601DateFormatter().string(from: txn.transactionDate ?? Date()),
              purchaseState: "purchased",
              platform: "ios"
            )
            invoke.resolve(["purchase": purchase])
          case .failure(let error):
            invoke.reject("Purchase failed: \(error.localizedDescription)")
          }
        }
      }
    } catch {
      invoke.reject("Failed to parse purchase arguments: \(error.localizedDescription)")
    }
  }

  @objc public func iap_restore_purchases(_ invoke: Invoke) {
    StoreKitManager.shared.restorePurchases { transactions in
      let restored = transactions.map { txn -> PurchaseData in
        return PurchaseData(
          productId: txn.payment.productIdentifier,
          transactionId: txn.transactionIdentifier ?? "",
          originalTransactionId: txn.original?.transactionIdentifier ?? txn.transactionIdentifier
            ?? "",
          purchaseDate: ISO8601DateFormatter().string(from: txn.transactionDate ?? Date()),
          purchaseState: "restored",
          platform: "ios"
        )
      }
      invoke.resolve(["purchases": restored])
    }
  }

  @objc public func get_system_color_scheme(_ invoke: Invoke) {
    DispatchQueue.main.async { [weak self] in
      invoke.resolve(["colorScheme": self?.systemColorScheme() ?? "light"])
    }
  }

  @objc public func set_screen_wake_lock(_ invoke: Invoke) {
    guard let args = try? invoke.parseArgs(SetScreenWakeLockRequestArgs.self) else {
      return invoke.reject("Failed to parse arguments")
    }
    DispatchQueue.main.async {
      UIApplication.shared.isIdleTimerDisabled = args.enabled
      invoke.resolve()
    }
  }

  @objc public func get_screen_brightness(_ invoke: Invoke) {
    let brightness = UIScreen.main.brightness
    invoke.resolve(["brightness": brightness])
  }

  @objc public func set_screen_brightness(_ invoke: Invoke) {
    guard let args = try? invoke.parseArgs(SetScreenBrightnessRequestArgs.self) else {
      return invoke.reject("Failed to parse arguments")
    }

    let brightness = args.brightness ?? 0.5

    if brightness > 1.0 {
      return invoke.reject("Brightness must be between 0.0 and 1.0")
    }

    DispatchQueue.main.async { [weak self] in
      guard let self = self else { return }
      if brightness < 0.0 {
        // A negative value means "release control back to the system", mirroring
        // Android's BRIGHTNESS_OVERRIDE_NONE. Restore the pre-override brightness
        // so iOS resumes ambient auto-brightness.
        self.releaseBrightnessControl()
      } else if args.persist == true {
        self.appDesiredBrightness = nil
        self.systemBrightnessBeforeOverride = nil
        UIScreen.main.brightness = CGFloat(brightness)
      } else {
        if self.systemBrightnessBeforeOverride == nil {
          self.systemBrightnessBeforeOverride = UIScreen.main.brightness
        }
        self.appDesiredBrightness = CGFloat(brightness)
        UIScreen.main.brightness = CGFloat(brightness)
      }
    }
    invoke.resolve(["success": true])
  }

  /// No public ambient-light API on iOS; Ambient Mode is Android-only.
  @objc public func has_ambient_light_sensor(_ invoke: Invoke) {
    invoke.resolve(["available": false])
  }

  @objc public func start_ambient_light_updates(_ invoke: Invoke) {
    invoke.resolve(["success": false, "error": "unsupported"])
  }

  @objc public func stop_ambient_light_updates(_ invoke: Invoke) {
    invoke.resolve(["success": true])
  }

  /// Restore the brightness captured before the app first overrode it so iOS
  /// resumes ambient auto-brightness, then forget our managed state. Must run
  /// on the main thread.
  private func releaseBrightnessControl() {
    if let original = systemBrightnessBeforeOverride {
      UIScreen.main.brightness = original
    }
    appDesiredBrightness = nil
    systemBrightnessBeforeOverride = nil
  }

  @objc public func copy_uri_to_path(_ invoke: Invoke) {
    guard let args = try? invoke.parseArgs(CopyUriToPathRequestArgs.self) else {
      return invoke.reject("Failed to parse arguments")
    }

    guard let uriString = args.uri, let dstPath = args.dst else {
      return invoke.reject("URI and destination path must be provided")
    }

    let uri: URL
    if uriString.hasPrefix("file://") {
      let path = String(uriString.dropFirst("file://".count))
      guard let decodedPath = path.removingPercentEncoding else {
        return invoke.reject("Invalid URI encoding")
      }
      uri = URL(fileURLWithPath: decodedPath)
    } else {
      guard let parsed = URL(string: uriString) else {
        return invoke.reject("Invalid URI")
      }
      uri = parsed
    }

    let fileManager = FileManager.default
    let dstURL = URL(fileURLWithPath: dstPath)

    do {
      let didStartAccessing = uri.startAccessingSecurityScopedResource()
      defer {
        if didStartAccessing {
          uri.stopAccessingSecurityScopedResource()
        }
      }

      var shouldCopy = false

      if fileManager.fileExists(atPath: dstURL.path) {
        let srcAttributes = try fileManager.attributesOfItem(atPath: uri.path)
        let dstAttributes = try fileManager.attributesOfItem(atPath: dstURL.path)

        let srcModDate = srcAttributes[.modificationDate] as? Date ?? Date.distantPast
        let dstModDate = dstAttributes[.modificationDate] as? Date ?? Date.distantPast

        if srcModDate > dstModDate {
          try fileManager.removeItem(at: dstURL)
          shouldCopy = true
        } else {
          shouldCopy = false
        }
      } else {
        shouldCopy = true
      }

      if shouldCopy {
        try fileManager.copyItem(at: uri, to: dstURL)
      }

      invoke.resolve(["success": true])
    } catch {
      invoke.reject("Failed to copy file: \(error.localizedDescription)")
    }
  }

  @objc public func get_storefront_region_code(_ invoke: Invoke) {
    Task {
      if let storefront = await Storefront.current {
        invoke.resolve(["regionCode": storefront.countryCode])
      } else {
        invoke.reject("Failed to get region code")
      }
    }
  }

  // The viewport size cannot identify the device, and UIKit's hinge API is
  // only in the iOS 27.1 SDK, so iPhone Duo is recognized by its model.
  private static let iPhoneDuoModelIdentifiers: Set<String> = ["iPhone19,4"]

  private static let isIPhoneDuo: Bool = {
    let identifier: String
    if let simulated = ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER"] {
      identifier = simulated
    } else {
      var systemInfo = utsname()
      uname(&systemInfo)
      identifier = withUnsafePointer(to: &systemInfo.machine) {
        $0.withMemoryRebound(to: CChar.self, capacity: 1) { String(cString: $0) }
      }
    }
    return iPhoneDuoModelIdentifiers.contains(identifier)
  }()

  #if canImport(UIKit, _version: 9127.0.85)
  @available(iOS 27.1, *)
  private static func hingeStatusName(_ status: UIHinge.Status?) -> String {
    switch status {
    case .closed: return "closed"
    case .partiallyOpen: return "partial"
    case .fullyOpen: return "open"
    default: return "unknown"
    }
  }
  #endif

  private var lastHingeStatus = "unknown"
  private var lastHingeEvent = Date.distantPast
  // The trailing update, cancelled when an update is sent before it runs.
  private var pendingHingeEvent: DispatchWorkItem?

  private func sendHingeEvent() {
    pendingHingeEvent?.cancel()
    pendingHingeEvent = nil
    lastHingeEvent = Date()
    trigger("duo-fold-changed", data: ["status": lastHingeStatus])
  }

  // The iPhone Duo folding region in window points (CSS px in the full-window
  // web view), or nil off the Duo, before iOS 27.1, or on the cover display.
  // Inactive regions are reported too, so the page knows where the crease
  // is while the display is flat.
  private func foldState(in window: UIWindow) -> [String: Any]? {
    #if canImport(UIKit, _version: 9127.0.85)
    guard NativeBridgePlugin.isIPhoneDuo, #available(iOS 27.1, *) else { return nil }
    let regions = window.reservedRegions(kind: .division, options: .includeInactive)
    guard let region = regions.first(where: { $0.isActive }) ?? regions.first else {
      return ["status": lastHingeStatus]
    }
    return [
      "status": lastHingeStatus,
      "regionActive": region.isActive,
      "region": [
        "x": region.frame.origin.x,
        "y": region.frame.origin.y,
        "width": region.frame.size.width,
        "height": region.frame.size.height
      ]
    ]
    #else
    return nil
    #endif
  }

  @objc public func get_safe_area_insets(_ invoke: Invoke) {
    DispatchQueue.main.async {
      if let window = self.appWindow() {
        let insets = window.safeAreaInsets
        // Rounded screen corners are not part of the safe area; report the
        // bottom radius so the reader footer can keep clear of the curve. The
        // window's own effective radius is 0, but a window-sized child with a
        // container-concentric configuration resolves to the display radius.
        var bottomCornerRadius: CGFloat = 0
        if #available(iOS 26.0, *) {
          let probe = UIView(frame: window.bounds)
          probe.cornerConfiguration = .corners(radius: .containerConcentric())
          window.addSubview(probe)
          bottomCornerRadius = probe.effectiveRadius(corner: [.bottomLeft, .bottomRight])
          probe.removeFromSuperview()
        }
        var response: [String: Any] = [
          "top": insets.top,
          "left": insets.left,
          "bottom": insets.bottom,
          "right": insets.right,
          "bottomCornerRadius": bottomCornerRadius,
          "isIPhoneDuo": NativeBridgePlugin.isIPhoneDuo,
          "statusBarHidden": window.rootViewController?.prefersStatusBarHidden ?? false
        ]
        if let fold = self.foldState(in: window) { response["fold"] = fold }
        invoke.resolve(response)
      } else {
        invoke.resolve([
          "error": "No window found",
          "top": 0,
          "left": 0,
          "bottom": 0,
          "right": 0
        ])
      }
    }
  }

  // ── Sync passphrase keychain ──────────────────────────────────────────
  // Backed by the iOS Security framework Keychain. The TS-side
  // CryptoSession reads/writes via these commands so the user's sync
  // passphrase persists across app launches.

  private static let syncKeychainService = "com.bilingify.readest.sync-passphrase"
  private static let syncKeychainAccount = "default"

  private func syncKeychainBaseQuery() -> [String: Any] {
    return [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: NativeBridgePlugin.syncKeychainService,
      kSecAttrAccount as String: NativeBridgePlugin.syncKeychainAccount
    ]
  }

  @objc public func set_sync_passphrase(_ invoke: Invoke) {
    do {
      let args = try invoke.parseArgs(SyncPassphraseSetArgs.self)
      guard let data = args.passphrase.data(using: .utf8) else {
        invoke.resolve(["success": false, "error": "encoding"])
        return
      }
      var query = syncKeychainBaseQuery()
      query[kSecValueData as String] = data
      // Replace any existing entry. Delete-then-add keeps the
      // accessibility class consistent across SDK versions.
      SecItemDelete(query as CFDictionary)
      let status = SecItemAdd(query as CFDictionary, nil)
      if status == errSecSuccess {
        invoke.resolve(["success": true])
      } else {
        invoke.resolve(["success": false, "error": "OSStatus \(status)"])
      }
    } catch {
      invoke.resolve(["success": false, "error": "\(error)"])
    }
  }

  @objc public func get_sync_passphrase(_ invoke: Invoke) {
    var query = syncKeychainBaseQuery()
    query[kSecReturnData as String] = true
    query[kSecMatchLimit as String] = kSecMatchLimitOne
    var item: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &item)
    if status == errSecSuccess, let data = item as? Data, let s = String(data: data, encoding: .utf8) {
      invoke.resolve(["passphrase": s])
    } else if status == errSecItemNotFound {
      // No entry: empty response. The TS layer treats this as "prompt".
      invoke.resolve([:])
    } else {
      invoke.resolve(["error": "OSStatus \(status)"])
    }
  }

  @objc public func clear_sync_passphrase(_ invoke: Invoke) {
    let status = SecItemDelete(syncKeychainBaseQuery() as CFDictionary)
    if status == errSecSuccess || status == errSecItemNotFound {
      invoke.resolve(["success": true])
    } else {
      invoke.resolve(["success": false, "error": "OSStatus \(status)"])
    }
  }

  @objc public func is_sync_keychain_available(_ invoke: Invoke) {
    // The Keychain is always available on iOS; report true and let the
    // TS layer trust it. We probe SecItemCopyMatching anyway so a
    // future sandbox restriction surfaces an explicit error.
    var query = syncKeychainBaseQuery()
    query[kSecMatchLimit as String] = kSecMatchLimitOne
    let status = SecItemCopyMatching(query as CFDictionary, nil)
    if status == errSecSuccess || status == errSecItemNotFound {
      invoke.resolve(["available": true])
    } else {
      invoke.resolve(["available": false, "error": "OSStatus \(status)"])
    }
  }

  // ── Keyed secure key-value store ──────────────────────────────────
  // Same Keychain backing as the sync passphrase, but a generic keyed
  // store: one service, the caller's `key` as the account, so secrets
  // like the Google Drive token set persist the same way.

  private static let secureItemsService = "com.bilingify.readest.secure-items"

  private func secureItemBaseQuery(_ key: String) -> [String: Any] {
    return [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: NativeBridgePlugin.secureItemsService,
      kSecAttrAccount as String: key
    ]
  }

  @objc public func set_secure_item(_ invoke: Invoke) {
    do {
      let args = try invoke.parseArgs(SecureItemSetArgs.self)
      guard let data = args.value.data(using: .utf8) else {
        invoke.resolve(["success": false, "error": "encoding"])
        return
      }
      var query = secureItemBaseQuery(args.key)
      query[kSecValueData as String] = data
      if args.deviceBound == true {
        // Device-bound items never migrate to another device (device-to-device
        // transfer or restore), so their absence proves this app container
        // moved to a new physical device (#7558).
        query[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
      }
      // Replace any existing entry. Delete-then-add keeps the
      // accessibility class consistent across SDK versions.
      SecItemDelete(query as CFDictionary)
      let status = SecItemAdd(query as CFDictionary, nil)
      if status == errSecSuccess {
        invoke.resolve(["success": true])
      } else {
        invoke.resolve(["success": false, "error": "OSStatus \(status)"])
      }
    } catch {
      invoke.resolve(["success": false, "error": "\(error)"])
    }
  }

  @objc public func get_secure_item(_ invoke: Invoke) {
    do {
      let args = try invoke.parseArgs(SecureItemGetArgs.self)
      var query = secureItemBaseQuery(args.key)
      query[kSecReturnData as String] = true
      query[kSecMatchLimit as String] = kSecMatchLimitOne
      var item: CFTypeRef?
      let status = SecItemCopyMatching(query as CFDictionary, &item)
      if status == errSecSuccess, let data = item as? Data, let s = String(data: data, encoding: .utf8) {
        invoke.resolve(["value": s])
      } else if status == errSecItemNotFound {
        // No entry: empty response. The TS layer treats this as "not stored".
        invoke.resolve([:])
      } else {
        invoke.resolve(["error": "OSStatus \(status)"])
      }
    } catch {
      invoke.resolve(["error": "\(error)"])
    }
  }

  @objc public func clear_secure_item(_ invoke: Invoke) {
    do {
      let args = try invoke.parseArgs(SecureItemGetArgs.self)
      let status = SecItemDelete(secureItemBaseQuery(args.key) as CFDictionary)
      if status == errSecSuccess || status == errSecItemNotFound {
        invoke.resolve(["success": true])
      } else {
        invoke.resolve(["success": false, "error": "OSStatus \(status)"])
      }
    } catch {
      invoke.resolve(["success": false, "error": "\(error)"])
    }
  }

  @objc public func show_lookup_popover(_ invoke: Invoke) {
    // Bridge for the system-dictionary "Look Up" surface on iOS.
    // We use `UIReferenceLibraryViewController`, which is the same
    // view UIKit presents for the Look Up callout in editable text
    // views. Two notes:
    //
    //   * The controller refuses to render and `dictionaryHasDefinitionForTerm`
    //     returns false for empty strings, so guard for that explicitly
    //     to keep the rejection path consistent with the Rust models.
    //   * Presentation must happen on the main thread, against a
    //     view controller that's actually in the active window
    //     hierarchy. We reach the foreground scene (matching how
    //     other commands here pick a `keyWindow`) and walk down to
    //     the topmost presented controller so the lookup view sits
    //     above any modal sheet (settings, notebook, etc.) the user
    //     might have open when they tap "dictionary".
    guard let args = try? invoke.parseArgs(ShowLookupPopoverArgs.self) else {
      return invoke.reject("Failed to parse arguments")
    }
    let trimmed = args.word.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty {
      return invoke.reject("empty word")
    }

    DispatchQueue.main.async {
      let windows = UIApplication.shared.connectedScenes
        .compactMap { $0 as? UIWindowScene }
        .flatMap { $0.windows }
      let keyWindow = windows.first(where: { $0.isKeyWindow }) ?? windows.first
      guard let rootVC = keyWindow?.rootViewController else {
        invoke.reject("no root view controller")
        return
      }
      // Drill past any modally-presented stack so the dictionary
      // view appears on top of (not behind) settings dialogs etc.
      var presenter: UIViewController = rootVC
      while let next = presenter.presentedViewController {
        presenter = next
      }

      // `UIReferenceLibraryViewController` itself doesn't expose
      // dictionary availability, but the static
      // `dictionaryHasDefinitionForTerm:` does. We don't surface
      // "no definition" as an error — Apple's view shows its own
      // "No definition found" / download UI in that case, which is
      // the expected UX. Logging it is enough for diagnostics.
      let hasDefinition = UIReferenceLibraryViewController.dictionaryHasDefinition(forTerm: trimmed)
      if !hasDefinition {
        logger.log("[show_lookup_popover] no built-in dictionary entry for '\(trimmed, privacy: .private)'")
      }

      let dictVC = UIReferenceLibraryViewController(term: trimmed)
      // Constrain the lookup to the lower half of the screen so the
      // book content the user just selected from stays visible above
      // it — the full-screen default feels heavyweight for a quick
      // dictionary glance. On iOS 15+ we use a half-detent sheet
      // presentation: medium height by default, but the user can
      // drag-to-expand to full if they want more room. iPad keeps
      // the compact form sheet unless the user opts into full screen.
      var lookupVC: UIViewController = dictVC
      if args.fullScreen == true {
        // The dictionary's view is transparent, and presenting it directly
        // full-screen can lose its light appearance on iPadOS. Keep it in
        // the window hierarchy with an opaque, theme-aware container.
        let container = UIViewController()
        container.modalPresentationStyle = .overFullScreen
        container.view.backgroundColor = .systemBackground
        container.addChild(dictVC)
        dictVC.view.frame = container.view.bounds
        dictVC.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        container.view.addSubview(dictVC.view)
        dictVC.didMove(toParent: container)
        lookupVC = container
      } else if UIDevice.current.userInterfaceIdiom == .pad {
        dictVC.modalPresentationStyle = .formSheet
      } else if #available(iOS 15.0, *) {
        dictVC.modalPresentationStyle = .pageSheet
        if let sheet = dictVC.sheetPresentationController {
          sheet.detents = [.medium(), .large()]
          // Default to medium (lower half). The system handles drag
          // to expand to large; we don't need to track changes.
          sheet.selectedDetentIdentifier = .medium
          // Keep the grabber visible so users discover they can
          // expand or drag down to dismiss.
          sheet.prefersGrabberVisible = true
          // Round only the top corners (the standard iOS sheet look).
          sheet.preferredCornerRadius = 16
        }
      } else {
        // iOS 14 and earlier — sheets/detents API doesn't exist; fall
        // back to a centered form sheet so it at least doesn't take
        // the full screen.
        dictVC.modalPresentationStyle = .formSheet
      }
      presenter.present(lookupVC, animated: true) {
        invoke.resolve(["success": true])
      }
    }
  }

  /// Open a hidden-but-visible WKWebView at `url`, capture
  /// `document.documentElement.outerHTML` after the page settles, and
  /// resolve with `{ html }`. Implements the mobile half of the
  /// `clip_url` command — see `clip_url.rs` for the desktop half and
  /// `ClipUrlController.swift` for the actual lifecycle.
  @objc public func clip_url(_ invoke: Invoke) {
    let args: ClipUrlArgs
    do {
      args = try invoke.parseArgs(ClipUrlArgs.self)
    } catch {
      invoke.reject(error.localizedDescription)
      return
    }
    DispatchQueue.main.async {
      // Find the topmost view controller to present from. The Tauri
      // root WKWebView lives in the app's key window — present over
      // whatever's currently on top of it (e.g., the library page,
      // a settings sheet) so the user keeps their place after the
      // controller dismisses.
      guard let presenter = topmostViewController() else {
        invoke.reject("Could not find a view controller to present from")
        return
      }

      let controller = ClipUrlController(args: args) { result in
        switch result {
        case .success(let html):
          invoke.resolve(["html": html])
        case .failure(let err):
          invoke.reject(err.message)
        }
      }
      if args.backgroundCapture == true && args.interactive != true {
        presenter.addChild(controller)
        controller.view.frame = presenter.view.bounds
        controller.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        controller.view.isUserInteractionEnabled = false
        controller.view.accessibilityElementsHidden = true
        presenter.view.insertSubview(controller.view, at: 0)
        controller.didMove(toParent: presenter)
      } else {
        presenter.present(controller, animated: true)
      }
    }
  }

  /// Present the in-app browser (#5775). Resolves `{ openBookHash? }` when
  /// the user closes it; downloads are forwarded as `web-browser-download`
  /// plugin events while it is open. See `WebBrowserController.swift`.
  @objc public func open_web_browser(_ invoke: Invoke) {
    let args: WebBrowserArgs
    do {
      args = try invoke.parseArgs(WebBrowserArgs.self)
    } catch {
      invoke.reject(error.localizedDescription)
      return
    }
    guard let url = URL(string: args.url), let scheme = url.scheme?.lowercased(),
      scheme == "http" || scheme == "https"
    else {
      invoke.reject("Invalid URL")
      return
    }
    DispatchQueue.main.async {
      guard let presenter = topmostViewController() else {
        invoke.reject("Could not find a view controller to present from")
        return
      }
      let controller = WebBrowserController(args: args)
      controller.onDownload = { [weak self] event in
        var data: JSObject = [
          "url": event.url, "path": event.path, "filename": event.filename,
          "success": event.success,
        ]
        if let error = event.error { data["error"] = error }
        self?.trigger("web-browser-download", data: data)
      }
      controller.onFinish = { [weak self] hash, page, image in
        self?.activeWebBrowser = nil
        var ret = JSObject()
        if let hash = hash { ret["openBookHash"] = hash }
        if let page = page { ret["page"] = ["url": page.url, "html": page.html] }
        if let image = image { ret["image"] = ["url": image.url, "pageUrl": image.pageUrl] }
        invoke.resolve(ret)
      }
      self.activeWebBrowser = controller
      presenter.present(controller, animated: true)
    }
  }

  /// Native-only exchange; session cookies never reach the frontend.
  @objc public func web_browser_cookies(_ invoke: Invoke) {
    struct Args: Decodable { let url: String; let setCookies: [String] }
    let args: Args
    do { args = try invoke.parseArgs(Args.self) }
    catch { invoke.reject(error.localizedDescription); return }
    guard let url = URL(string: args.url), let host = url.host,
      url.scheme == "https" || url.scheme == "http" else { invoke.reject("Invalid URL"); return }
    func matchesDomain(_ domain: String) -> Bool {
      if domain.hasPrefix(".") {
        return host == String(domain.dropFirst()) || host.hasSuffix(domain)
      }
      return domain == host
    }
    DispatchQueue.main.async {
      let store = WKWebsiteDataStore.default().httpCookieStore
      let group = DispatchGroup()
      for header in args.setCookies {
        for cookie in HTTPCookie.cookies(withResponseHeaderFields: ["Set-Cookie": header], for: url) where matchesDomain(cookie.domain) {
          group.enter()
          store.setCookie(cookie) { group.leave() }
        }
      }
      group.notify(queue: .main) {
        store.getAllCookies { cookies in
          let matching = cookies.filter { cookie in
            let path = cookie.path
            let requestPath = url.path.isEmpty ? "/" : url.path
            return matchesDomain(cookie.domain) && (!cookie.isSecure || url.scheme == "https")
              && (cookie.expiresDate == nil || cookie.expiresDate! > Date())
              && (requestPath == path || (requestPath.hasPrefix(path) && (path.hasSuffix("/") || requestPath.dropFirst(path.count).hasPrefix("/"))))
          }.sorted { $0.path.count > $1.path.count }
          invoke.resolve(["cookies": matching.map { "\($0.name)=\($0.value)" }.joined(separator: "; ")])
        }
      }
    }
  }

  /// Push an import status (importing / added / failed / unsupported) into
  /// the open browser's banner. No-op when no browser is presented.
  @objc public func set_web_browser_status(_ invoke: Invoke) {
    let args: WebBrowserStatusArgs
    do {
      args = try invoke.parseArgs(WebBrowserStatusArgs.self)
    } catch {
      invoke.reject(error.localizedDescription)
      return
    }
    DispatchQueue.main.async {
      self.activeWebBrowser?.setStatus(
        state: args.state, filename: args.filename, bookHash: args.bookHash)
    }
    // Acknowledge off the main queue, as `NativeBridgePlugin.kt` does. Resolving
    // from inside the hop deadlocks any caller that is itself on the main thread
    // (`run_mobile_plugin` blocks it), which the iOS watchdog kills after 10s.
    invoke.resolve()
  }

  /// Read + delete a file the Share Extension wrote to App Group
  /// `SharedClips/`: page HTML captured from the user's signed-in Safari
  /// tab, or shared text. Resolves `{ html }` with the file's text, or `{}`
  /// when the file is missing/unreadable — for HTML the JS caller falls
  /// back to the `clip_url` re-fetch.
  @objc public func read_share_clip_html(_ invoke: Invoke) {
    let args: ReadShareClipHtmlArgs
    do {
      args = try invoke.parseArgs(ReadShareClipHtmlArgs.self)
    } catch {
      invoke.reject(error.localizedDescription)
      return
    }
    if let html = AppGroupBridge.takeSharedClipHtml(fileName: args.fileName) {
      invoke.resolve(["html": html])
    } else {
      invoke.resolve([:])
    }
  }

  /// Resolve the default ubiquity container (nil = the first container in the
  /// entitlements, iCloud.com.bilingify.readest) and ensure Documents/ exists.
  /// url(forUbiquityContainerIdentifier:) may block, so hop off the main
  /// thread before touching it.
  @objc public func icloud_container_status(_ invoke: Invoke) {
    DispatchQueue.global(qos: .userInitiated).async {
      guard let container = FileManager.default.url(forUbiquityContainerIdentifier: nil) else {
        invoke.resolve(["available": false])
        return
      }
      let documents = container.appendingPathComponent("Documents", isDirectory: true)
      do {
        try FileManager.default.createDirectory(at: documents, withIntermediateDirectories: true)
      } catch {
        invoke.reject("Failed to create iCloud Documents: \(error.localizedDescription)")
        return
      }
      invoke.resolve(["available": true, "documentsPath": documents.path])
    }
  }

  /// Materialise an evicted item (`.name.icloud` placeholder), then poll for
  /// the real file. "notFound" = neither file nor placeholder exists; the JS
  /// provider maps that to the engine's 404-null contract.
  @objc public func icloud_ensure_downloaded(_ invoke: Invoke) {
    guard let args = try? invoke.parseArgs(ICloudEnsureDownloadedArgs.self) else {
      return invoke.reject("Failed to parse arguments")
    }
    DispatchQueue.global(qos: .userInitiated).async {
      let fm = FileManager.default
      if fm.fileExists(atPath: args.path) {
        invoke.resolve(["status": "ready"])
        return
      }
      let url = URL(fileURLWithPath: args.path)
      let placeholder = url.deletingLastPathComponent()
        .appendingPathComponent(".\(url.lastPathComponent).icloud")
      guard fm.fileExists(atPath: placeholder.path) else {
        invoke.resolve(["status": "notFound"])
        return
      }
      // Either URL form is accepted by the daemon; try the logical path
      // first, then the placeholder, and let the poll loop below decide.
      if (try? fm.startDownloadingUbiquitousItem(at: url)) == nil {
        try? fm.startDownloadingUbiquitousItem(at: placeholder)
      }
      let deadline = Date().addingTimeInterval(Double(args.timeoutMs ?? 60000) / 1000)
      while Date() < deadline {
        if fm.fileExists(atPath: args.path) {
          invoke.resolve(["status": "ready"])
          return
        }
        Thread.sleep(forTimeInterval: 0.25)
      }
      invoke.resolve(["status": "timeout"])
    }
  }

  @objc public func on_device_llm_status(_ invoke: Invoke) {
    invoke.resolve(OnDeviceLLM.status())
  }

  @objc public func on_device_llm_generate(_ invoke: Invoke) {
    guard let args = try? invoke.parseArgs(OnDeviceLLMGenerateArgs.self) else {
      return invoke.reject("Failed to parse arguments")
    }
    OnDeviceLLM.generate(args, invoke: invoke)
  }

  @objc public func on_device_llm_cancel(_ invoke: Invoke) {
    guard let args = try? invoke.parseArgs(OnDeviceLLMCancelArgs.self) else {
      return invoke.reject("Failed to parse arguments")
    }
    OnDeviceLLM.cancel(args.requestId)
    invoke.resolve()
  }

  /// Hold a strong reference to the active folder picker delegate so
  /// it survives until the user dismisses the picker. `present`
  /// only retains the controller; the delegate is `weak` from
  /// `UIDocumentPickerViewController`'s side, so without our retain
  /// it would deallocate immediately and the callbacks would never
  /// fire.
  private var folderPickerDelegate: FolderPickerDelegate?

  /// Bridge for the native-bridge `select_directory` command on iOS.
  /// Mirrors the Android implementation (ACTION_OPEN_DOCUMENT_TREE)
  /// but uses `UIDocumentPickerViewController(forOpeningContentTypes:
  /// [.folder])` — the same picker the system uses for "Files" → choose
  /// folder. Users can navigate into On My iPhone / iCloud Drive /
  /// any third-party file provider and pick a directory there.
  ///
  /// Caveats around iOS sandbox model (callers should be aware):
  ///   * Resolving the returned path on a SUBSEQUENT app launch
  ///     requires a security-scoped bookmark — for now we hold the
  ///     security-scoped resource open for the lifetime of the app
  ///     process so the current session works. v2 should persist a
  ///     bookmark and resolve it on launch; until then a relaunch
  ///     after picking a non-Documents folder may need the user to
  ///     re-pick.
  ///   * The returned `path` is `url.path` — a normal POSIX path.
  ///     Combined with the resource being open, plain Foundation /
  ///     stdlib fs reads work against it.
  @objc public func select_directory(_ invoke: Invoke) {
    DispatchQueue.main.async { [weak self] in
      guard let self = self else {
        invoke.reject("plugin deallocated")
        return
      }
      guard let presenter = topmostViewController() else {
        invoke.reject("Could not find a view controller to present from")
        return
      }

      // `forOpeningContentTypes: [.folder]` tells the picker to surface
      // folders as the selectable entries (you can't pick individual
      // files in this mode). `asCopy: false` keeps it a reference into
      // the original location instead of copying into our sandbox.
      let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.folder], asCopy: false)
      picker.allowsMultipleSelection = false

      let delegate = FolderPickerDelegate(invoke: invoke) { [weak self] in
        // Drop our strong reference once the picker resolves so the
        // delegate (and thus the closure capture chain) can deallocate.
        // The security-scoped URL resource stays open via
        // `FolderBookmarkStore.persist`, which retains the URL
        // for the rest of the process and writes a bookmark to
        // UserDefaults so the next launch can re-acquire access
        // without prompting the user again.
        self?.folderPickerDelegate = nil
      }
      self.folderPickerDelegate = delegate
      picker.delegate = delegate

      presenter.present(picker, animated: true)
    }
  }

  // iOS devices have no e-ink panel; the "Refresh Page" page-turner action is
  // gated to e-ink Android in the UI, so this is only ever reached defensively.
  // Resolve as a soft no-op rather than rejecting.
  @objc public func refresh_eink_screen(_ invoke: Invoke) {
    invoke.resolve(["success": false])
  }

  // iOS has no e-ink panel to drive, so the deep refresh is never supported.
  @objc public func is_eink_refresh_supported(_ invoke: Invoke) {
    invoke.resolve(["supported": false])
  }

  @objc public func update_bookshelf_widget(_ invoke: Invoke) {
    guard let args = try? invoke.parseArgs(UpdateReadingWidgetRequestArgs.self) else {
      return invoke.reject("Failed to parse arguments")
    }
    // The iOS widget shows books only; group tiles are an Android feature.
    let books = args.items.compactMap { item -> UpdateReadingWidgetBookArgs? in
      guard item.type == "book", let hash = item.hash, let coverPath = item.coverPath else {
        return nil
      }
      return UpdateReadingWidgetBookArgs(
        hash: hash, title: item.title ?? "", author: item.author ?? "",
        percent: item.percent ?? 0, coverPath: coverPath)
    }
    DispatchQueue.global(qos: .utility).async {
      for book in books {
        ReadingWidgetWriter.writeThumbnail(hash: book.hash, sourcePath: book.coverPath)
      }
      let snapshot = ReadingWidgetWriter.Snapshot(
        books: books.map {
          .init(hash: $0.hash, title: $0.title, author: $0.author, percent: $0.percent)
        },
        sectionTitle: args.sectionTitle,
        emptyTitle: args.emptyTitle
      )
      ReadingWidgetWriter.write(snapshot: snapshot)
      invoke.resolve()
    }
  }

  // iOS has no per-instance configurable widget yet (one default snapshot,
  // written above); these two resolve as no-ops so a caller gets a clean
  // empty result instead of a bridge "unknown command" failure.
  @objc public func get_bookshelf_widget_instances(_ invoke: Invoke) {
    invoke.resolve(["instances": [] as [Any]])
  }

  @objc public func set_bookshelf_widget_catalog(_ invoke: Invoke) {
    invoke.resolve()
  }

  /// Snapshot a region of the webview for the mesh page-curl texture
  /// (#555). The rect is in CSS pixels of the JS viewport (== points of
  /// the WKWebView). Like Android, the snapshot is capped at 2x CSS
  /// pixels (Pro iPhones render at 3x) and encoded as JPEG — the page is
  /// opaque and JPEG encodes several times faster than PNG, keeping the
  /// dead time between the tap and the first curl frame short. Resolved
  /// as base64 because the plugin boundary is JSON-only; the Rust side
  /// decodes back to bytes.
  @objc public func capture_webview_region(_ invoke: Invoke) {
    guard let args = try? invoke.parseArgs(CaptureWebviewRegionArgs.self) else {
      return invoke.reject("Failed to parse arguments")
    }
    DispatchQueue.main.async { [weak self] in
      guard let webView = self?.webView else {
        return invoke.reject("WebView not available")
      }
      let config = WKSnapshotConfiguration()
      config.rect = CGRect(x: args.x, y: args.y, width: args.width, height: args.height)
      // snapshotWidth is in points and the produced image is snapshotWidth
      // x screen-scale pixels wide, so width x (2 / scale) points yields a
      // 2x-CSS-pixel bitmap on 3x screens and native size elsewhere.
      let scale = webView.window?.screen.scale ?? UIScreen.main.scale
      if scale > 2 {
        config.snapshotWidth = NSNumber(value: args.width * 2.0 / scale)
      }
      webView.takeSnapshot(with: config) { image, error in
        guard let image = image else {
          return invoke.reject(error?.localizedDescription ?? "Snapshot failed")
        }
        // Encode and base64 off the main thread; the completion arrives on
        // main and a full-screen encode is fast but not free.
        DispatchQueue.global(qos: .userInteractive).async {
          guard let data = image.jpegData(compressionQuality: 0.9) else {
            return invoke.reject("JPEG encoding failed")
          }
          invoke.resolve(["data": data.base64EncodedString()])
        }
      }
    }
  }

  /// Freeze the on-screen pixels of a region of the webview (CSS px of the
  /// JS viewport) behind a snapshot of what is currently presented there,
  /// for the two-column page curl (#6106). The snapshot view is a sibling
  /// above the webview: `takeSnapshot` renders the webview's own layer tree,
  /// so the JS side can expose the incoming column underneath, capture it
  /// with `capture_webview_region`, and restore its overlay — all while the
  /// user still sees the frozen old pixels. Resolves a token for
  /// `uncover_webview_region`.
  @objc public func cover_webview_region(_ invoke: Invoke) {
    guard let args = try? invoke.parseArgs(CaptureWebviewRegionArgs.self) else {
      return invoke.reject("Failed to parse arguments")
    }
    DispatchQueue.main.async { [weak self] in
      guard let self, let webView = self.webView, let container = webView.superview else {
        return invoke.reject("WebView not available")
      }
      let rect = CGRect(x: args.x, y: args.y, width: args.width, height: args.height)
      guard
        let cover = webView.resizableSnapshotView(
          from: rect, afterScreenUpdates: false, withCapInsets: .zero)
      else {
        return invoke.reject("Snapshot view unavailable")
      }
      self.turnCoverView?.removeFromSuperview()
      cover.frame = webView.convert(rect, to: container)
      cover.isUserInteractionEnabled = false
      container.addSubview(cover)
      self.turnCoverToken += 1
      self.turnCoverView = cover
      invoke.resolve(["token": self.turnCoverToken])
    }
  }

  /// Native paper curl; see NativePaperTurn. Only page identities, gesture
  /// data and acknowledgements cross this command, never page pixels.
  @objc public func paper_curl(_ invoke: Invoke) {
    guard let args = try? invoke.parseArgs(NativePaperArgs.self) else {
      return invoke.reject("Failed to parse arguments")
    }
    DispatchQueue.main.async { [weak self] in
      guard let self, let webView = self.webView else {
        return invoke.reject("WebView not available")
      }
      let paper = self.nativePaper ?? NativePaperTurn(webView: webView)
      self.nativePaper = paper
      paper.command(args) { result, error in
        if let error { invoke.reject(error) } else { invoke.resolve(result ?? [:]) }
      }
    }
  }

  /// Remove the cover put up by `cover_webview_region`. A token from an
  /// earlier, already replaced cover is ignored.
  @objc public func uncover_webview_region(_ invoke: Invoke) {
    guard let args = try? invoke.parseArgs(UncoverWebviewRegionArgs.self) else {
      return invoke.reject("Failed to parse arguments")
    }
    DispatchQueue.main.async { [weak self] in
      guard let self else { return invoke.resolve() }
      if args.token == self.turnCoverToken {
        self.turnCoverView?.removeFromSuperview()
        self.turnCoverView = nil
      }
      invoke.resolve()
    }
  }
}

/// Persistent store for security-scoped folder bookmarks.
///
/// `UIDocumentPickerViewController(forOpeningContentTypes: [.folder])`
/// hands us a security-scoped URL whose access right is granted only to
/// the running process. To read the same folder on the *next* launch
/// (without making the user re-pick it every time) we have to:
///
///   1. Right after the pick, call `URL.bookmarkData(.withSecurityScope)`
///      and stash the bytes in `UserDefaults` keyed by the POSIX path.
///   2. On every app launch, walk every persisted bookmark, resolve it
///      back into a URL, and call `startAccessingSecurityScopedResource()`.
///      Hold the URL alive for the entire process so subsequent
///      Foundation / POSIX reads against `url.path` succeed.
///
/// The TS-visible `path` is unchanged across launches, so the rest of
/// the app doesn't need to know about bookmarks — they're an iOS
/// sandbox plumbing detail that lives entirely on the Swift side.
///
/// `isStale` recovery: when the source moves (user renamed, system
/// migrated) `URL(resolvingBookmarkData:..., bookmarkDataIsStale:)`
/// sets `isStale=true` and the new URL still works. We re-encode and
/// rewrite. If the bookmark can't be resolved at all (file deleted,
/// provider gone), we drop the entry — the user will need to re-pick.
enum FolderBookmarkStore {
  /// UserDefaults key prefix; the actual key is "<prefix><path>".
  /// Using the path verbatim keeps debugging straightforward (you can
  /// see the registered folders in `defaults read`), and UserDefaults
  /// keys can contain any valid string.
  private static let keyPrefix = "readest.folderBookmark."

  /// Every URL we've successfully `startAccessingSecurityScopedResource`-ed
  /// during this process, indexed by the POSIX path the JS layer uses.
  /// Held forever (until process exit) — calling `stop` would kill any
  /// subsequent fs read against the path.
  private static var liveAccess: [String: URL] = [:]

  /// Persist a bookmark for `url` so it can be resolved on next launch,
  /// and pre-warm `liveAccess` for the current session.
  static func persist(url: URL) {
    let path = url.path
    do {
      let data = try url.bookmarkData(
        options: .minimalBookmark,
        includingResourceValuesForKeys: nil,
        relativeTo: nil)
      UserDefaults.standard.set(data, forKey: keyPrefix + path)
      liveAccess[path] = url
      logger.log(
        "FolderBookmarkStore: persisted bookmark for \(path, privacy: .public)")
    } catch {
      Logger.error(
        "FolderBookmarkStore: failed to encode bookmark for \(path): \(error)")
    }
  }

  /// Resolve every stored bookmark and start accessing its security-
  /// scoped resource. Called once from `NativeBridgePlugin.load(webview:)`
  /// so all previously-registered folders are reachable before
  /// the WebView begins issuing fs reads.
  static func restoreAllPersisted() {
    let defaults = UserDefaults.standard
    let allKeys = defaults.dictionaryRepresentation().keys.filter {
      $0.hasPrefix(keyPrefix)
    }
    var restored = 0
    var dropped = 0
    for key in allKeys {
      guard let data = defaults.data(forKey: key) else { continue }
      let storedPath = String(key.dropFirst(keyPrefix.count))
      var isStale = false
      do {
        let url = try URL(
          resolvingBookmarkData: data,
          options: [],
          relativeTo: nil,
          bookmarkDataIsStale: &isStale)
        let started = url.startAccessingSecurityScopedResource()
        if started {
          liveAccess[url.path] = url
          restored += 1
        } else {
          // The OS denied access (e.g. file provider revoked). Don't
          // delete the entry — the user may reauthorize the provider
          // in Settings; we'll pick it up on the next launch.
          Logger.error(
            "FolderBookmarkStore: startAccessing denied for \(storedPath)")
        }
        if isStale {
          // Re-encode against the resolved URL so the next launch
          // doesn't have to walk the stale path again.
          if let fresh = try? url.bookmarkData(
            options: .minimalBookmark,
            includingResourceValuesForKeys: nil,
            relativeTo: nil)
          {
            defaults.set(fresh, forKey: key)
          }
        }
      } catch {
        // Bookmark is unrecoverable — folder gone, provider uninstalled,
        // disk reformatted. Drop it from UserDefaults so the next launch
        // doesn't re-attempt it.
        defaults.removeObject(forKey: key)
        dropped += 1
        Logger.error(
          "FolderBookmarkStore: dropped unresolvable bookmark for \(storedPath): \(error)")
      }
    }
    logger.log(
      "FolderBookmarkStore: restored \(restored, privacy: .public) folder(s), dropped \(dropped, privacy: .public)"
    )
  }

  /// Stop accessing and forget the bookmark for `path`. Used when the
  /// JS layer removes a folder from `settings.externalLibraryFolders`.
  /// Currently unused — the v1 UI doesn't expose folder removal — but
  /// kept here so the cleanup contract is obvious from one place.
  static func forget(path: String) {
    if let url = liveAccess.removeValue(forKey: path) {
      url.stopAccessingSecurityScopedResource()
    }
    UserDefaults.standard.removeObject(forKey: keyPrefix + path)
  }
}

/// Delegate for `select_directory`'s `UIDocumentPickerViewController`.
/// We split this out into a dedicated class (rather than making
/// `NativeBridgePlugin` itself the delegate) so multiple concurrent
/// picker invocations would each hold their own state — currently we
/// only allow one at a time, but the wiring is cleaner this way and
/// `Invoke` is easier to capture by reference.
///
/// Lifecycle:
///   1. Plugin retains us strongly via `folderPickerDelegate`.
///   2. UIKit holds us as the picker's `delegate` (weak).
///   3. When the user picks or cancels, we call back into `invoke`
///      and then run `onComplete`, which clears the plugin's strong
///      reference. We deallocate at that point.
///   4. The chosen URL retains its security-scoped access for the
///      remainder of the process via `FolderBookmarkStore`,
///      and is also persisted to UserDefaults so the next launch can
///      re-acquire access without prompting the user again.
private final class FolderPickerDelegate: NSObject, UIDocumentPickerDelegate {
  private let invoke: Invoke
  private let onComplete: () -> Void

  init(invoke: Invoke, onComplete: @escaping () -> Void) {
    self.invoke = invoke
    self.onComplete = onComplete
  }

  func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
    defer { onComplete() }
    guard let url = urls.first else {
      invoke.resolve(["cancelled": true])
      return
    }

    // `startAccessingSecurityScopedResource` is required for any URL
    // returned by the picker that lives outside our sandbox (which is
    // the only interesting case — anything inside our sandbox we
    // already have access to without it). Returns false when no scope
    // is needed or the request was denied; in either case we still
    // try to use the URL because (a) sandbox-internal paths work
    // either way, (b) for denied requests `path` access will surface
    // a normal "permission denied" later, which is a clearer error
    // than failing here pre-emptively.
    let started = url.startAccessingSecurityScopedResource()
    if started {
      // Persist a security-scoped bookmark so the same path is
      // reachable on the next launch, without forcing the user to
      // re-pick it. The store also retains the URL so the resource
      // stays accessible for the remainder of this process.
      FolderBookmarkStore.persist(url: url)
    }

    let result: [String: Any] = [
      "cancelled": false,
      "uri": url.absoluteString,
      "path": url.path,
    ]
    invoke.resolve(result)
  }

  func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
    defer { onComplete() }
    invoke.resolve(["cancelled": true])
  }
}

/// Find the visible top-of-stack `UIViewController` so the clip flow
/// can present over whatever the user is looking at. Walks
/// presentedViewController chains and unwraps standard container
/// types (UINavigationController, UITabBarController).
private func topmostViewController() -> UIViewController? {
  let scene =
    UIApplication.shared.connectedScenes
    .compactMap { $0 as? UIWindowScene }
    .first { $0.activationState == .foregroundActive }
    ?? UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
  let window = scene?.windows.first(where: \.isKeyWindow) ?? scene?.windows.first
  var top = window?.rootViewController
  while let presented = top?.presentedViewController {
    top = presented
  }
  if let nav = top as? UINavigationController { top = nav.visibleViewController ?? nav }
  if let tab = top as? UITabBarController { top = tab.selectedViewController ?? tab }
  return top
}

class SyncPassphraseSetArgs: Decodable {
  let passphrase: String
}

class SecureItemSetArgs: Decodable {
  let key: String
  let value: String
  // When true, store with ThisDeviceOnly accessibility so the item does
  // not migrate with the app container to another device (#7558).
  let deviceBound: Bool?
}

class SecureItemGetArgs: Decodable {
  let key: String
}

class ShowLookupPopoverArgs: Decodable {
  let word: String
  let fullScreen: Bool?
}

struct UpdateReadingWidgetBookArgs: Decodable {
  let hash: String
  let title: String
  let author: String
  let percent: Int
  let coverPath: String
}
// One grid tile from JS: a "book" carries the book fields, a "group" other
// fields this platform ignores.
struct UpdateReadingWidgetItemArgs: Decodable {
  let type: String
  let hash: String?
  let title: String?
  let author: String?
  let percent: Int?
  let coverPath: String?
}
struct UpdateReadingWidgetRequestArgs: Decodable {
  let items: [UpdateReadingWidgetItemArgs]
  let sectionTitle: String
  let emptyTitle: String
}

struct CaptureWebviewRegionArgs: Decodable {
  let x: Double
  let y: Double
  let width: Double
  let height: Double
}

struct UncoverWebviewRegionArgs: Decodable {
  let token: Int
}

@_cdecl("init_plugin_native_bridge")
func initPlugin() -> Plugin {
  return NativeBridgePlugin()
}

/// JS → Swift bridge for the share-extension state. Lives in its own
/// class because WKScriptMessageHandler conformance on NativeBridgePlugin
/// would require routing every message type through the plugin's
/// existing @objc method surface, which is noisier than a dedicated
/// handler. We weakly retain the plugin so the WKWebView's
/// WKUserContentController holding the handler doesn't extend the
/// plugin's lifetime.
private final class ShareBridgeMessageHandler: NSObject, WKScriptMessageHandler {
  private weak var owner: NativeBridgePlugin?
  init(owner: NativeBridgePlugin) { self.owner = owner }
  func userContentController(
    _ userContentController: WKUserContentController,
    didReceive message: WKScriptMessage
  ) {
    guard message.name == "readestShareBridge" else { return }
    guard let body = message.body as? [String: Any], let type = body["type"] as? String else {
      return
    }
    if type == "ready" {
      owner?.syncShareExtensionStateFromJS()
    }
  }
}

@available(iOS 13.0, *)
extension NativeBridgePlugin: ASWebAuthenticationPresentationContextProviding {
  func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
    // `UIApplication.shared.windows` is deprecated since iOS 15 and returns
    // every window of every scene in an arbitrary order, so it can hand back a
    // system-owned window: UIRemoteKeyboardWindow and UITextEffectsWindow are
    // both alive whenever the keyboard is up, which is exactly the state the
    // sign-in screen is in when the user taps an OAuth provider. Anchoring the
    // auth sheet to one of those leaves UIKit's remote view controller hosting
    // without a process handle and it aborts the app
    // ("Invalid condition not satisfying: processHandle"). The old
    // `?? UIWindow()` fallback was worse still - a window with no scene can
    // never host a remote view controller. Keyboard and text-effects windows
    // sit above `.normal`, so the window level filters them out.
    let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
    let scene = scenes.first { $0.activationState == .foregroundActive } ?? scenes.first
    let windows = (scene?.windows ?? []).filter { $0.windowLevel == .normal }
    if let anchor = windows.first(where: { $0.isKeyWindow }) ?? windows.first {
      return anchor
    }
    // Unreachable while the WebView is on screen; still keep the fallback
    // attached to a scene so remote view hosting has one.
    return scene.map { UIWindow(windowScene: $0) } ?? UIWindow()
  }
}

extension NativeBridgePlugin: UIApplicationDelegate {
  public func application(
    _ application: UIApplication, supportedInterfaceOrientationsFor window: UIWindow?
  ) -> UIInterfaceOrientationMask {
    return self.currentOrientationMask
  }

  /*
    Proxy all application delegate methods to the original delegate:
      sel!(application:didFinishLaunchingWithOptions:),
      sel!(application:openURL:options:),
      sel!(application:continue:restorationHandler:),
      sel!(applicationDidBecomeActive:),
      sel!(applicationWillResignActive:),
      sel!(applicationWillEnterForeground:),
      sel!(applicationDidEnterBackground:),
      sel!(applicationWillTerminate:),
  */

  public func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    self.originalDelegate?.application?(application, didFinishLaunchingWithOptions: launchOptions)
      ?? false
  }

  public func application(
    _ application: UIApplication, open url: URL,
    options: [UIApplication.OpenURLOptionsKey: Any] = [:]
  ) -> Bool {
    self.originalDelegate?.application?(application, open: url, options: options) ?? false
  }

  public func application(
    _ application: UIApplication, continue continueUserActivity: NSUserActivity,
    restorationHandler: @escaping ([UIUserActivityRestoring]?) -> Void
  ) -> Bool {
    self.originalDelegate?.application?(
      application, continue: continueUserActivity, restorationHandler: restorationHandler) ?? false
  }

  public func applicationDidBecomeActive(_ application: UIApplication) {
    self.originalDelegate?.applicationDidBecomeActive?(application)
  }

  public func applicationWillResignActive(_ application: UIApplication) {
    webViewLifecycleManager?.handleAppWillResignActive()
    self.originalDelegate?.applicationWillResignActive?(application)
  }

  public func applicationWillEnterForeground(_ application: UIApplication) {
    webViewLifecycleManager?.handleAppWillEnterForeground()
    self.originalDelegate?.applicationWillEnterForeground?(application)
  }

  public func applicationDidEnterBackground(_ application: UIApplication) {
    webViewLifecycleManager?.handleAppDidEnterBackground()
    self.originalDelegate?.applicationDidEnterBackground?(application)
  }

  public func applicationWillTerminate(_ application: UIApplication) {
    self.originalDelegate?.applicationWillTerminate?(application)
  }
}
