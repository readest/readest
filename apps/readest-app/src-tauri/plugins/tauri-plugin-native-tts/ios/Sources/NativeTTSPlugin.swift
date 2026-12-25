import AVFoundation
import MediaPlayer
import Tauri
import UIKit
import UniformTypeIdentifiers
import WebKit
import os

private let keepAliveLog = Logger(subsystem: "com.bilingify.readest", category: "TTSKeepAlive")

// MARK: - Command arguments (camelCase, decoded from the Rust models)

class SpeakArgs: Decodable {
  let text: String?
  let preload: Bool?
}

class SetRateArgs: Decodable {
  let rate: Float?
}

class SetPitchArgs: Decodable {
  let pitch: Float?
}

class SetVoiceArgs: Decodable {
  let voice: String?
}

class UpdateMediaSessionMetadataArgs: Decodable {
  let title: String?
  let artist: String?
  let album: String?
  let artwork: String?
}

struct UpdateCarPlayStateArgs: Decodable {
  let active: Bool?
  let title: String?
  let author: String?
}

struct TakeColdPlaybackResponse: Encodable {
  let bookHash: String?
  let playing: Bool
}

struct UpdateMediaLibraryArgs: Decodable {
  let booksJson: String
}

class UpdateMediaSessionStateArgs: Decodable {
  let playing: Bool?
  let position: Double?  // milliseconds
  let duration: Double?  // milliseconds
  let playbackRate: Double?
  let skipBackwardSec: Double?
  let skipForwardSec: Double?
}

class SetMediaSessionActiveArgs: Decodable {
  let active: Bool?
  let notificationTitle: String?
  let notificationText: String?
  let foregroundServiceTitle: String?
  let foregroundServiceText: String?
}

struct PlayoutEnqueueArgs: Decodable {
  let session: Int
  let index: Int
  let data: String  // base64 MP3
  let gapMs: Double?
}

struct PlayoutControlArgs: Decodable {
  // 'start-session' | 'end-session' | 'abort' | 'pause' | 'resume' | 'set-rate'
  // | 'load' | 'queue' | 'set-next' | 'seek' | 'set-stream-auth'
  // | 'clear-stream-auth' | 'set-self-signed-streams'
  //
  // 'load' plays a long continuous file (Media Overlay narration) from `path`,
  // optionally seeking to `positionMs`. Unlike enqueue, it does not trim Edge
  // silence and does not delete the file — JS owns the staged temp path.
  // 'queue' adds a file, given as for 'load', to play once the last one ends.
  // 'set-next' sets `paths` to play in turn once the file playing, given as
  // for 'load', ends (audiobook tracks), replacing those set or queued before.
  // 'seek' moves the playhead of the current item to `positionMs`.
  let action: String
  let rate: Double?
  let path: String?
  let positionMs: Double?
  // Byte window [start, end) of `path` to play as the whole track, and its
  // MIME type: a stored audio entry inside the book's zip.
  let start: UInt64?
  let end: UInt64?
  let contentType: String?
  // 'set-stream-auth': the headers to send with every request for a streamed
  // track whose URL starts with `path`, whether that server may present a
  // self-signed certificate, and the sign-in that renews an expired bearer.
  let headers: [String: String]?
  let allowSelfSignedCert: Bool?
  let loginUrl: String?
  let loginBody: String?
  // 'set-next': the files to play next. 'set-self-signed-streams': the URL
  // prefixes whose streams may present a self-signed certificate.
  let paths: [String]?
}

// Serves bytes [start, end) of a local file to AVPlayer as if they were the
// whole file: a stored audio entry inside the book's zip. AVPlayer takes no
// byte window, so the asset gets a private URL scheme and this delegate
// answers its reads from the file, which streams and seeks like a file URL
// without copying the entry out first.
final class FileWindowLoader: NSObject, AVAssetResourceLoaderDelegate {
  static let scheme = "readest-file-window"
  // One read per queue turn, so a cancelled request (a seek) stops within a
  // chunk instead of after everything it asked for.
  private static let chunkSize = 256 * 1024

  let queue = DispatchQueue(label: "com.bilingify.readest.tts.file-window")
  private let handle: FileHandle
  private let start: UInt64
  private let length: Int64
  private let contentType: String

  init?(path: String, start: UInt64, end: UInt64, mimeType: String) {
    guard end > start, let type = UTType(mimeType: mimeType),
      let handle = FileHandle(forReadingAtPath: path)
    else { return nil }
    self.handle = handle
    self.start = start
    self.length = Int64(end - start)
    self.contentType = type.identifier
  }

  deinit {
    try? handle.close()
  }

  func resourceLoader(
    _ resourceLoader: AVAssetResourceLoader,
    shouldWaitForLoadingOfRequestedResource loadingRequest: AVAssetResourceLoadingRequest
  ) -> Bool {
    if let info = loadingRequest.contentInformationRequest {
      info.contentType = contentType
      info.contentLength = length
      info.isByteRangeAccessSupported = true
    }
    if loadingRequest.dataRequest == nil {
      loadingRequest.finishLoading()
    } else {
      serve(loadingRequest)
    }
    return true
  }

  private func serve(_ request: AVAssetResourceLoadingRequest) {
    guard !request.isCancelled, !request.isFinished, let data = request.dataRequest else { return }
    let end =
      data.requestsAllDataToEndOfResource
      ? length : min(length, data.requestedOffset + Int64(data.requestedLength))
    let offset = data.currentOffset
    guard offset < end else {
      request.finishLoading()
      return
    }
    do {
      try handle.seek(toOffset: start + UInt64(offset))
      let count = Int(min(Int64(Self.chunkSize), end - offset))
      guard let bytes = try handle.read(upToCount: count), !bytes.isEmpty else {
        request.finishLoading(with: CocoaError(.fileReadUnknown))
        return
      }
      data.respond(with: bytes)
    } catch {
      request.finishLoading(with: error)
      return
    }
    queue.async { [weak self] in self?.serve(request) }
  }
}

// Streams an http(s) track from a server that authenticates by request header
// (BookOrbit's bearer, a reverse proxy's own auth), which AVPlayer cannot send,
// or that presents a self-signed certificate the user allowed, which AVPlayer
// refuses (an Audiobookshelf server at an IP address, #8998).
// The asset gets a private URL scheme and this delegate answers its reads with
// ranged URLSession requests carrying the granted headers. They are read on
// every request, so a token refreshed mid-track reaches the reads that follow
// without rebuilding the item. A password login's token lasts 15 minutes, and
// the WebView that renews it is suspended while the phone is locked, so a read
// refused with 401 signs in again here and is retried once. Desktop and
// Android do this in the loopback media proxy (src-tauri/src/media_proxy.rs),
// and like it this never follows a redirect, which would take the credentials
// along (#8870).
final class RemoteStreamLoader: NSObject, AVAssetResourceLoaderDelegate, URLSessionDataDelegate {
  static let scheme = "readest-remote-stream"

  struct Grant {
    // Tells a grant from the one replacing it: a sign-in started under this
    // grant never writes its token into the next.
    let id = UUID()
    // Streams whose URL starts with this get the grant.
    let prefix: String
    var headers: [String: String]
    let allowSelfSignedCert: Bool
    // A POST of `body` to `url` answering {"accessToken": …}, the bearer from
    // then on. Nil for a credential that doesn't expire (an API key).
    let login: (url: URL, body: Data)?
  }

  // One server at a time: each grant replaces the last, so a changed server
  // leaves no credentials behind.
  private static var current: Grant?
  private static let lock = NSLock()

  static func grant(_ grant: Grant) {
    lock.lock()
    defer { lock.unlock() }
    current = grant
  }

  // A server the native player can't reach takes no grant, and the last
  // server's must not stay behind.
  static func revoke() {
    lock.lock()
    defer { lock.unlock() }
    current = nil
  }

  // Streams that need no headers but may present a self-signed certificate:
  // an Audiobookshelf track carries its token in the URL. Kept apart from the
  // grant, so neither replaces the other. Each list replaces the last.
  private static var selfSignedPrefixes: [String] = []

  static func allowSelfSigned(_ prefixes: [String]) {
    lock.lock()
    defer { lock.unlock() }
    selfSignedPrefixes = prefixes
  }

  static func grant(for url: String) -> Grant? {
    lock.lock()
    defer { lock.unlock() }
    if let grant = current, url.hasPrefix(grant.prefix) { return grant }
    guard let prefix = selfSignedPrefixes.first(where: { url.hasPrefix($0) }) else { return nil }
    return Grant(prefix: prefix, headers: [:], allowSelfSignedCert: true, login: nil)
  }

  private static func renew(_ id: UUID, token: String) {
    lock.lock()
    defer { lock.unlock() }
    if current?.id == id { current?.headers["Authorization"] = "Bearer \(token)" }
  }

  let queue = DispatchQueue(label: "com.bilingify.readest.tts.remote-stream")
  private let upstream: URL
  private var session: URLSession!
  // Touched only on `queue`: the resource loader and the session both call
  // back there.
  private var loads:
    [Int: (task: URLSessionDataTask, request: AVAssetResourceLoadingRequest, retried: Bool)] = [:]
  // Reads refused while a sign-in is in flight, retried once it lands.
  private var awaitingLogin: [AVAssetResourceLoadingRequest]?
  private var closed = false
  private var received: Int64 = 0
  private var dropped = false

  // The bytes received so far, and whether the last read failed.
  var progress: (received: Int64, dropped: Bool) {
    queue.sync { (received, dropped) }
  }

  init(upstream: URL) {
    self.upstream = upstream
    super.init()
    let callbacks = OperationQueue()
    callbacks.underlyingQueue = queue
    callbacks.maxConcurrentOperationCount = 1
    session = URLSession(configuration: .default, delegate: self, delegateQueue: callbacks)
  }

  // The session keeps its delegate alive until it is invalidated. The item
  // being replaced can still ask for bytes, and an invalidated session throws
  // on a new task, so reads after this are refused instead.
  func close() {
    queue.async {
      self.closed = true
      self.session.invalidateAndCancel()
    }
  }

  func resourceLoader(
    _ resourceLoader: AVAssetResourceLoader,
    shouldWaitForLoadingOfRequestedResource loadingRequest: AVAssetResourceLoadingRequest
  ) -> Bool {
    guard !closed, RemoteStreamLoader.grant(for: upstream.absoluteString) != nil else {
      dropped = true
      return false
    }
    start(loadingRequest, retried: false)
    return true
  }

  private func start(_ loadingRequest: AVAssetResourceLoadingRequest, retried: Bool) {
    guard let grant = RemoteStreamLoader.grant(for: upstream.absoluteString) else {
      fail(loadingRequest, URLError(.userAuthenticationRequired))
      return
    }
    var request = URLRequest(url: upstream)
    for (name, value) in grant.headers {
      request.setValue(value, forHTTPHeaderField: name)
    }
    // A request for the content information alone reads it off two bytes.
    var range = "bytes=0-1"
    if let data = loadingRequest.dataRequest {
      let from = data.requestedOffset
      let to = from + Int64(data.requestedLength) - 1
      range = data.requestsAllDataToEndOfResource ? "bytes=\(from)-" : "bytes=\(from)-\(to)"
    }
    request.setValue(range, forHTTPHeaderField: "Range")
    let task = session.dataTask(with: request)
    loads[task.taskIdentifier] = (task, loadingRequest, retried)
    task.resume()
  }

  private func fail(_ request: AVAssetResourceLoadingRequest, _ error: Error) {
    dropped = true
    request.finishLoading(with: error)
  }

  // Signs in again and retries `request` with the new bearer. Reads refused
  // meanwhile wait for the same sign-in.
  private func signInAgain(then request: AVAssetResourceLoadingRequest) {
    if awaitingLogin != nil {
      awaitingLogin?.append(request)
      return
    }
    guard !closed, let grant = RemoteStreamLoader.grant(for: upstream.absoluteString),
      let login = grant.login
    else {
      fail(request, URLError(.userAuthenticationRequired))
      return
    }
    awaitingLogin = [request]
    var post = URLRequest(url: login.url)
    post.httpMethod = "POST"
    post.httpBody = login.body
    for (name, value) in grant.headers where name.lowercased() != "authorization" {
      post.setValue(value, forHTTPHeaderField: name)
    }
    post.setValue("application/json", forHTTPHeaderField: "Content-Type")
    post.setValue("application/json", forHTTPHeaderField: "Accept")
    // Read whole through a completion handler, which runs on `queue` too.
    session.dataTask(with: post) { [weak self] data, response, _ in
      guard let self = self else { return }
      let waiting = self.awaitingLogin ?? []
      self.awaitingLogin = nil
      let status = (response as? HTTPURLResponse)?.statusCode ?? 0
      let reply = data.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]
      guard (200..<300).contains(status), let token = reply?["accessToken"] as? String,
        !self.closed
      else {
        for request in waiting {
          self.fail(request, URLError(.userAuthenticationRequired))
        }
        return
      }
      // A read retried under a grant that replaced this one carries that
      // grant's own bearer.
      RemoteStreamLoader.renew(grant.id, token: token)
      for request in waiting {
        self.start(request, retried: true)
      }
    }.resume()
  }

  func resourceLoader(
    _ resourceLoader: AVAssetResourceLoader, didCancel loadingRequest: AVAssetResourceLoadingRequest
  ) {
    awaitingLogin?.removeAll { $0 === loadingRequest }
    guard let id = loads.first(where: { $0.value.request === loadingRequest })?.key else { return }
    loads.removeValue(forKey: id)?.task.cancel()
  }

  func urlSession(
    _ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
  ) {
    guard let load = loads[dataTask.taskIdentifier] else {
      completionHandler(.cancel)
      return
    }
    let http = response as? HTTPURLResponse
    if http?.statusCode == 401, !load.retried {
      loads[dataTask.taskIdentifier] = nil
      completionHandler(.cancel)
      signInAgain(then: load.request)
      return
    }
    // Every read asks for a range, so anything but a 206 (a 401 after
    // signing in again, a redirect, a whole-file 200) cannot be played from.
    let range = http?.value(forHTTPHeaderField: "Content-Range")
    guard http?.statusCode == 206,
      let total = range?.split(separator: "/").last.flatMap({ Int64($0) })
    else {
      loads[dataTask.taskIdentifier] = nil
      fail(load.request, URLError(.badServerResponse))
      completionHandler(.cancel)
      return
    }
    if let info = load.request.contentInformationRequest {
      info.contentType =
        UTType(mimeType: response.mimeType ?? "")?.identifier ?? UTType.audio.identifier
      info.contentLength = total
      info.isByteRangeAccessSupported = true
    }
    completionHandler(.allow)
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    guard let load = loads[dataTask.taskIdentifier] else { return }
    received += Int64(data.count)
    dropped = false
    load.request.dataRequest?.respond(with: data)
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    guard let request = loads.removeValue(forKey: task.taskIdentifier)?.request else { return }
    if let error = error {
      fail(request, error)
    } else {
      request.finishLoading()
    }
  }

  func urlSession(
    _ session: URLSession, task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) {
    completionHandler(nil)
  }

  func urlSession(
    _ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
  ) {
    if challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
      let trust = challenge.protectionSpace.serverTrust,
      RemoteStreamLoader.grant(for: upstream.absoluteString)?.allowSelfSignedCert == true
    {
      completionHandler(.useCredential, URLCredential(trust: trust))
    } else {
      completionHandler(.performDefaultHandling, nil)
    }
  }
}

struct PlayoutEnqueueResponse: Encodable {
  // Audible duration, i.e. up to where playback stops after the trailing
  // silence is cut, not the whole file.
  let durationMs: Double
}

struct PlayoutControlResponse: Encodable {
  let session: Int?
  // 'set-next': whether `path` was still playing, so the files were set.
  var armed: Bool? = nil
}

struct PlayoutPositionResponse: Encodable {
  let session: Int
  let index: Int
  let positionMs: Double
  let playing: Bool
  // The item the playlist ended on, once nothing is current.
  let endedIndex: Int?
  // The item that failed, once nothing is current.
  let failedIndex: Int?
  // It failed because it can't be decoded.
  let undecodable: Bool?
  // The bytes that have come in for the item, while it waits for data.
  let receivedBytes: Int64?
}

// MARK: - Command responses (camelCase, re-decoded by the Rust models)

struct InitResponse: Encodable {
  let success: Bool
}

struct SpeakResponse: Encodable {
  let utteranceId: String
}

struct VoiceData: Encodable {
  let id: String
  let name: String
  let lang: String
  let disabled: Bool
  // "female" / "male"; omitted when the voice does not say.
  let gender: String?
}

struct GetVoicesResponse: Encodable {
  let voices: [VoiceData]
}

/// Native iOS Text-to-Speech backed by `AVSpeechSynthesizer`, mirroring the
/// Android `NativeTTSPlugin` (Android `TextToSpeech`). The shared TypeScript
/// `NativeTTSClient` drives both platforms through the same plugin command and
/// `tts_events` channel contract.
class NativeTTSPlugin: Plugin, AVSpeechSynthesizerDelegate {
  override func load(webview: WKWebView) {
    DispatchQueue.main.async {
      let scenes = UIApplication.shared.connectedScenes
      guard scenes.contains(where: {
        $0.session.role.rawValue == "CPTemplateApplicationSceneSessionRoleApplication"
      }), !scenes.contains(where: { $0 is UIWindowScene }), webview.bounds.isEmpty else { return }
      // A car-only launch has no phone scene to size the reader. Pagination
      // still needs a viewport before it can initialize the book for TTS.
      let frame = UIScreen.main.bounds
      webview.window?.frame = frame
      webview.superview?.frame = frame
      webview.frame = frame
      webview.layoutIfNeeded()
    }
  }

  private let synthesizer = AVSpeechSynthesizer()

  // App-level controls. `rate` arrives pre-curved by the JS client (see
  // `avRate(from:)`); `pitch` is a direct multiplier (1.0 == normal).
  private var currentRate: Float = 1.0
  private var currentPitch: Float = 1.0
  private var currentVoiceId: String = ""

  // Maps a live utterance to the UUID the JS client awaits, so delegate
  // callbacks can route `tts_events` to the right async iterator.
  private var utteranceIds = [ObjectIdentifier: String]()

  // Remote command targets we registered. The lock-screen command center
  // (`MPRemoteCommandCenter.shared()`) is app-global and also used by
  // native-bridge's hardware media-key page-turn handler, so we keep the exact
  // tokens and remove only our own on teardown.
  private var remoteCommandTargets: [(MPRemoteCommand, Any)] = []
  private var mediaSessionActive = false
  // Rate at which ElapsedPlaybackTime advances while playing (1.0 for
  // rate-scaled TTS timelines, actual speed for unscaled audiobooks).
  private var mediaPlaybackRate: Double = 1.0
  // The seconds the skip buttons show: an audiobook's real skips, or
  // defaultSkipSec where a skip is a sentence (Read Aloud, CarPlay).
  private static let defaultSkipSec: Double = 10
  private var skipBackwardSec = NativeTTSPlugin.defaultSkipSec
  private var skipForwardSec = NativeTTSPlugin.defaultSkipSec

  // Audio-session interruption + route-change observers (registered while the
  // media session is active). .spokenAudio is a two-way contract: navigation
  // prompts PAUSE us instead of ducking, and the interruption-ended
  // notification's .shouldResume flag is our cue to resume — iOS never
  // restarts the audio itself.
  private var audioSessionObservers: [NSObjectProtocol] = []

  // Rate limit for the category tug-of-war with WebKit.
  private var lastReclaimTime = Date.distantPast
  // .ended is only acted on when its .began was actually forwarded to JS —
  // an interruption can outlast any time window (a phone call), so the pair
  // is matched by this flag, not by time.
  private var interruptionForwarded = false


  // Silent in-process keep-alive. TTS audio renders inside WebKit's media
  // process, so the app's own audio session never carries sound and MediaRemote
  // keeps the client's playback state at Paused — which makes the lock screen
  // drop the now-playing card entirely (CarPlay's template UI still renders).
  // A looping silent player in the app process, played/paused in lockstep with
  // TTS, keeps the app's audio session genuinely active — the same trick the
  // Android MediaPlaybackService uses with its silence.mp3 keep-alive. The
  // Playing/Paused DECLARATION happens separately via setSystemPlaybackState
  // (audio activity alone provably does not flip the MediaRemote client).
  private var keepAlivePlayer: AVAudioPlayer?
  private var keepAliveQueuePlayer: AVQueuePlayer?
  private var keepAliveLooper: AnyObject?

  // Publishes to the MPNowPlayingSession's centers once the session is bound
  // to the real playout AVPlayer (see bindNowPlayingSession), falling back to
  // the default center before that / pre-iOS-16. Info, commands, and player
  // state must all live on ONE MediaRemote player surface — splitting them
  // renders a card without transport buttons.
  private func activeInfoCenter() -> MPNowPlayingInfoCenter {
    if #available(iOS 16.0, *), let session = nowPlayingSession as? MPNowPlayingSession {
      return session.nowPlayingInfoCenter
    }
    return MPNowPlayingInfoCenter.default()
  }

  // Explicitly declare Playing/Paused to MediaRemote. The playbackState
  // property is macOS-only in the SDK headers, but the accessor exists in the
  // iOS runtime — and it is the ONLY lever that flips the client's playback
  // state here: audio activity (a playing in-process AVQueuePlayer), rate-1
  // nowPlayingInfo, an active MPNowPlayingSession, and remote-control
  // registration all provably leave the client Paused, and a Paused client
  // never gets a lock-screen card. Guarded by responds(to:) so a runtime that
  // drops the accessor degrades to the old (card-less) behavior, not a crash.
  // MPNowPlayingPlaybackState: playing = 1, paused = 2, stopped = 3.
  private func setSystemPlaybackState(playing: Bool) {
    setSystemPlaybackStateRaw(playing ? 1 : 2)
  }

  private func setSystemPlaybackStateRaw(_ state: Int) {
    // SIMULATOR ONLY. On the sim the KVC playbackState write is THE lever
    // that flips the MediaRemote client to Playing (nothing else does). On a
    // REAL device it is inert for Playing (state is inferred from session
    // audio) but NOT inert for Paused: writing paused/stopped momentarily
    // flips CanBeNowPlayingPlayer to false, which vacates the
    // ActiveNowPlayingClient slot — the card dismissed on pause and AirPod
    // play fell through to another app (device log 2026-07-13 10:21:18).
    #if targetEnvironment(simulator)
      let center = activeInfoCenter()
      guard center.responds(to: NSSelectorFromString("setPlaybackState:")) else { return }
      center.setValue(NSNumber(value: state), forKey: "playbackState")
    #endif
  }

  override init() {
    super.init()
    synthesizer.delegate = self
    NotificationCenter.default.addObserver(
      self, selector: #selector(carPlayPlayBook(_:)),
      name: Notification.Name("readestCarPlayPlayBook"), object: nil)
  }

  // MARK: - Lifecycle

  // The "init" command maps to the Objective-C selector `init:`; `init` is a
  // Swift reserved word, so the method is named `initialize` and exposed under
  // the expected selector.
  @objc(init:)
  public func initialize(_ invoke: Invoke) {
    // AVSpeechSynthesizer and its voice list are available synchronously; there
    // is no engine handshake to await as there is on Android.
    invoke.resolve(InitResponse(success: true))
  }

  // MARK: - Speech

  @objc public func speak(_ invoke: Invoke) {
    do {
      let args = try invoke.parseArgs(SpeakArgs.self)
      let text = args.text ?? ""
      if text.isEmpty {
        invoke.reject("Text cannot be empty")
        return
      }

      let utteranceId = UUID().uuidString
      let rate = currentRate
      let pitch = currentPitch
      let voiceId = currentVoiceId

      // Resolve immediately with the id; events stream over `tts_events`.
      invoke.resolve(SpeakResponse(utteranceId: utteranceId))

      DispatchQueue.main.async {
        let utterance = AVSpeechUtterance(string: text)
        utterance.rate = self.avRate(from: rate)
        utterance.pitchMultiplier = self.avPitch(from: pitch)
        // Each sentence is a separate utterance spoken after a gap, so the audio
        // route goes cold between them and the first word can be clipped. A small
        // pre-utterance delay plays silence first to warm the route. See #4676.
        utterance.preUtteranceDelay = 0.1
        if !voiceId.isEmpty, let voice = AVSpeechSynthesisVoice(identifier: voiceId) {
          utterance.voice = voice
        }
        self.utteranceIds[ObjectIdentifier(utterance)] = utteranceId
        self.synthesizer.speak(utterance)
      }
    } catch {
      invoke.reject("Failed to start speaking: \(error.localizedDescription)")
    }
  }

  @objc public func pause(_ invoke: Invoke) {
    // Mirror Android: pause is implemented as stop. The JS client returns
    // `false` from pause(), so the controller stops and re-speaks the current
    // sentence on resume.
    DispatchQueue.main.async {
      self.synthesizer.stopSpeaking(at: .immediate)
    }
    invoke.resolve()
  }

  @objc public func resume(_ invoke: Invoke) {
    // No-op, mirroring Android; the controller re-speaks on resume.
    invoke.resolve()
  }

  @objc public func stop(_ invoke: Invoke) {
    DispatchQueue.main.async {
      self.synthesizer.stopSpeaking(at: .immediate)
      self.utteranceIds.removeAll()
    }
    invoke.resolve()
  }

  @objc public func set_rate(_ invoke: Invoke) {
    do {
      let args = try invoke.parseArgs(SetRateArgs.self)
      currentRate = args.rate ?? 1.0
      invoke.resolve()
    } catch {
      invoke.reject("Exception setting rate: \(error.localizedDescription)")
    }
  }

  @objc public func set_pitch(_ invoke: Invoke) {
    do {
      let args = try invoke.parseArgs(SetPitchArgs.self)
      currentPitch = args.pitch ?? 1.0
      invoke.resolve()
    } catch {
      invoke.reject("Exception setting pitch: \(error.localizedDescription)")
    }
  }

  @objc public func set_voice(_ invoke: Invoke) {
    do {
      let args = try invoke.parseArgs(SetVoiceArgs.self)
      currentVoiceId = args.voice ?? ""
      invoke.resolve()
    } catch {
      invoke.reject("Exception setting voice: \(error.localizedDescription)")
    }
  }

  @objc public func get_all_voices(_ invoke: Invoke) {
    let systemVoices = AVSpeechSynthesisVoice.speechVoices()

    // The JS layer groups voices by primary language (isSameLang), so the same
    // display name can appear twice in one "System TTS" list when a voice exists
    // in multiple regions of the same language (e.g. the Eloquence "Rocko" in
    // both en-US and en-GB). Count (primaryLanguage, displayName) pairs and, for
    // any that collide, append the region so users can tell them apart.
    var nameCounts: [String: Int] = [:]
    for voice in systemVoices {
      let key = "\(primaryLanguage(voice.language))|\(displayName(for: voice))"
      nameCounts[key, default: 0] += 1
    }

    let voices = systemVoices.map { voice -> VoiceData in
      let baseName = displayName(for: voice)
      let key = "\(primaryLanguage(voice.language))|\(baseName)"
      let name =
        (nameCounts[key] ?? 0) > 1
        ? "\(baseName) (\(regionDescription(for: voice.language)))"
        : baseName
      return VoiceData(
        id: voice.identifier,
        name: name,
        lang: voice.language,
        disabled: false,
        gender: voice.gender == .female ? "female" : voice.gender == .male ? "male" : nil
      )
    }
    invoke.resolve(GetVoicesResponse(voices: voices))
  }

  // MARK: - AVSpeechSynthesizerDelegate

  func speechSynthesizer(
    _ synthesizer: AVSpeechSynthesizer, didStart utterance: AVSpeechUtterance
  ) {
    if let id = utteranceIds[ObjectIdentifier(utterance)] {
      sendEvent(utteranceId: id, code: "boundary", message: "start")
    }
  }

  func speechSynthesizer(
    _ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance
  ) {
    if let id = utteranceIds.removeValue(forKey: ObjectIdentifier(utterance)) {
      sendEvent(utteranceId: id, code: "end")
    }
  }

  func speechSynthesizer(
    _ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance
  ) {
    // Cancellation comes from stop()/pause(). Do NOT emit "end": the controller
    // treats a finished utterance as a cue to advance, which must not happen on
    // a manual stop or pause (mirrors Android, where stop() emits no onDone).
    utteranceIds.removeValue(forKey: ObjectIdentifier(utterance))
  }

  // MARK: - Media session (lock screen / now playing)

  @objc public func set_media_session_active(_ invoke: Invoke) {
    do {
      let args = try invoke.parseArgs(SetMediaSessionActiveArgs.self)
      let active = args.active ?? true
      DispatchQueue.main.async {
        if active {
          // Read Aloud started in the reader takes over from CarPlay's.
          self.stopColdReadAloud(keepMediaSession: true)
          self.activateRemoteCommands()
          self.activeCommandCenter().changePlaybackPositionCommand.isEnabled = true
        } else if self.coldReadAloud == nil {
          // A reader waking up ends its own old session, not CarPlay's.
          self.deactivateRemoteCommands()
        }
        self.webViewPlaying = false
      }
      invoke.resolve()
    } catch {
      invoke.reject("Failed to set media session active state: \(error.localizedDescription)")
    }
  }

  @objc public func update_media_session_state(_ invoke: Invoke) {
    do {
      let args = try invoke.parseArgs(UpdateMediaSessionStateArgs.self)
      let playing = args.playing ?? false
      let position = args.position
      let duration = args.duration
      let playbackRate = args.playbackRate
      let skipBackwardSec = args.skipBackwardSec
      let skipForwardSec = args.skipForwardSec
      DispatchQueue.main.async {
        guard self.coldReadAloud == nil else { return }
        self.webViewPlaying = playing
        if let rate = playbackRate, rate > 0 {
          self.mediaPlaybackRate = rate
        }
        if let back = skipBackwardSec, let forward = skipForwardSec {
          self.skipBackwardSec = back
          self.skipForwardSec = forward
          self.applySkipIntervals(on: self.activeCommandCenter())
        }
        // DIAGNOSTIC (remove before release): per-push session snapshot, to
        // see when WebKit steals the category back and what state we run in.
        let snap = AVAudioSession.sharedInstance()
        keepAliveLog.log(
          "state push: playing=\(playing) cat=\(snap.category.rawValue) opts=\(snap.categoryOptions.rawValue) rate=\(self.keepAliveQueuePlayer?.rate ?? -1)"
        )
        self.publishPlaybackState(playing: playing, position: position, duration: duration)
      }
      invoke.resolve()
    } catch {
      invoke.reject("Failed to update playback state: \(error.localizedDescription)")
    }
  }

  private func publishPlaybackState(playing: Bool, position: Double?, duration: Double?) {
    // The keep-alive must mirror play/pause: MediaRemote derives the
    // client's Playing/Paused from the app's actual audio activity, and
    // the lock screen only surfaces a Playing client.
    setKeepAlivePlaying(playing)
    let center = activeInfoCenter()
    var info = center.nowPlayingInfo ?? [String: Any]()
    info[MPNowPlayingInfoPropertyPlaybackRate] = playing ? mediaPlaybackRate : 0.0
    // Declare pausable audio content: live streams are the documented case
    // where the lock-screen card OMITS the play/pause button entirely, so
    // both keys are set explicitly rather than left to defaults.
    info[MPNowPlayingInfoPropertyMediaType] = MPNowPlayingInfoMediaType.audio.rawValue
    info[MPNowPlayingInfoPropertyIsLiveStream] = false
    if let position = position {
      info[MPNowPlayingInfoPropertyElapsedPlaybackTime] = position / 1000.0
    }
    if let duration = duration, duration > 0 {
      info[MPMediaItemPropertyPlaybackDuration] = duration / 1000.0
    }
    center.nowPlayingInfo = info
    setSystemPlaybackState(playing: playing)
  }

  @objc public func update_media_session_metadata(_ invoke: Invoke) {
    do {
      let args = try invoke.parseArgs(UpdateMediaSessionMetadataArgs.self)
      let title = args.title ?? ""
      let artist = args.artist ?? ""
      let album = args.album ?? ""
      let artwork = args.artwork

      DispatchQueue.main.async {
        guard self.coldReadAloud == nil else { return }
        let center = self.activeInfoCenter()
        var info = center.nowPlayingInfo ?? [String: Any]()
        info[MPMediaItemPropertyTitle] = title
        info[MPMediaItemPropertyArtist] = artist
        info[MPMediaItemPropertyAlbumTitle] = album
        center.nowPlayingInfo = info
      }

      // Artwork usually arrives as a base64 data URI; decode off the main thread
      // and apply it once ready so it does not block command handling. Empty
      // strings must not clear existing artwork (JS used to send artwork: ""
      // on every speak-mark, which raced a failed decode against the cover).
      if let artwork = artwork, !artwork.isEmpty {
        DispatchQueue.global(qos: .userInitiated).async {
          guard let image = self.loadImage(from: artwork) else { return }
          let mpArtwork = MPMediaItemArtwork(boundsSize: image.size) { _ in image }
          DispatchQueue.main.async {
            guard self.coldReadAloud == nil else { return }
            let center = self.activeInfoCenter()
            var info = center.nowPlayingInfo ?? [String: Any]()
            info[MPMediaItemPropertyArtwork] = mpArtwork
            center.nowPlayingInfo = info
          }
        }
      }

      invoke.resolve()
    } catch {
      invoke.reject("Failed to update metadata: \(error.localizedDescription)")
    }
  }

  @objc public func update_media_library(_ invoke: Invoke) {
    do {
      let args = try invoke.parseArgs(UpdateMediaLibraryArgs.self)
      let data = Data(args.booksJson.utf8)
      guard try JSONSerialization.jsonObject(with: data) is [[String: Any]] else {
        invoke.reject("Invalid car media library")
        return
      }
      UserDefaults.standard.set(data, forKey: "readest.carplay.books")
      DispatchQueue.main.async {
        NotificationCenter.default.post(
          name: Notification.Name("readestCarPlayStateChanged"), object: nil)
      }
      invoke.resolve()
    } catch {
      invoke.reject("Failed to update CarPlay library: \(error.localizedDescription)")
    }
  }

  // CarPlay-only signal. Deliberately does NOT touch MPRemoteCommandCenter,
  // the audio session, or MPNowPlayingInfoCenter (those stay owned by the
  // WebView navigator.mediaSession path, see #4676). It only records the
  // current now-reading state for the CarPlay scene delegate and pings it to
  // refresh its root list.
  @objc public func update_carplay_state(_ invoke: Invoke) {
    do {
      let args = try invoke.parseArgs(UpdateCarPlayStateArgs.self)
      let active = args.active ?? false
      let defaults = UserDefaults.standard
      defaults.set(active, forKey: "readest.carplay.active")
      defaults.set(args.title ?? "", forKey: "readest.carplay.title")
      defaults.set(args.author ?? "", forKey: "readest.carplay.author")
      DispatchQueue.main.async {
        NotificationCenter.default.post(
          name: Notification.Name("readestCarPlayStateChanged"), object: nil)
      }
      invoke.resolve()
    } catch {
      invoke.reject("Failed to update CarPlay state: \(error.localizedDescription)")
    }
  }

  // MARK: - Permissions

  // iOS lock-screen / now-playing needs no runtime permission. Resolve the
  // Android-style postNotification permission as granted so the shared JS media
  // session code does not try to prompt.
  @objc public override func checkPermissions(_ invoke: Invoke) {
    invoke.resolve(["postNotification": "granted"])
  }

  @objc public override func requestPermissions(_ invoke: Invoke) {
    invoke.resolve(["postNotification": "granted"])
  }

  // MARK: - Helpers

  private func sendEvent(
    utteranceId: String, code: String, message: String? = nil, mark: String? = nil
  ) {
    var data: JSObject = ["utteranceId": utteranceId, "code": code]
    if let message = message {
      data["message"] = message
    }
    if let mark = mark {
      data["mark"] = mark
    }
    trigger("tts_events", data: data)
  }

  // Claim the shared audio session as NON-mixable .playback — the documented
  // shape of a media app. This is sound now because the TTS audio genuinely
  // renders in the app process (native playout AVPlayer for Edge voices,
  // AVSpeechSynthesizer for system voices): the session that owns Now Playing
  // is the session carrying the audio, so election, pause-hold, AirPods
  // routing, and mute-switch immunity all behave like any music app. (The
  // WebAudio era needed mixable + navigator.audioSession games because the
  // audio lived in WebKit's GPU process — see git history of this comment.)
  private func claimAudioSession() {
    let session = AVAudioSession.sharedInstance()
    keepAliveLog.log(
      "audio session before claim: category=\(session.category.rawValue) options=\(session.categoryOptions.rawValue) mode=\(session.mode.rawValue)"
    )
    do {
      try session.setCategory(.playback, mode: .spokenAudio, options: [])
      try session.setActive(true)
    } catch {
      keepAliveLog.error("audio session claim failed: \(error.localizedDescription)")
    }
    keepAliveLog.log(
      "audio session after claim: category=\(session.category.rawValue) options=\(session.categoryOptions.rawValue)"
    )
    // Tell native-bridge's VolumeKeyHandler we own the shared session, so its
    // interception rides it as-is instead of flipping it to .mixWithOthers
    // (which would vacate the Now Playing slot).
    NotificationCenter.default.post(
      name: Notification.Name("ReadestTTSAudioSessionClaimed"), object: nil)
  }

  // WebKit may re-grab the shared session for unrelated web audio (dict
  // pronunciation); cheap re-assert on every state push. Returns whether a
  // re-claim happened so the caller can kick a re-election.
  @discardableResult
  private func reassertAudioSessionIfNeeded() -> Bool {
    let session = AVAudioSession.sharedInstance()
    guard session.category != .playback || !session.categoryOptions.isEmpty else {
      return false
    }
    // Rate-limit the tug-of-war: if WebKit persistently re-grabs, reclaiming
    // on every state push would churn the session once per sentence.
    guard Date().timeIntervalSince(lastReclaimTime) >= 10.0 else {
      return false
    }
    lastReclaimTime = Date()
    claimAudioSession()
    return true
  }

  // Interruptions and route changes are forwarded through the SAME plugin
  // events as lock-screen taps, so pause/resume runs the full TTSController
  // path in JS (WebAudio suspend/resume, position, card state) instead of a
  // native side channel the webview would drift from.
  private func addAudioSessionObservers() {
    if !audioSessionObservers.isEmpty { return }
    let nc = NotificationCenter.default
    let session = AVAudioSession.sharedInstance()
    audioSessionObservers.append(
      nc.addObserver(
        forName: AVAudioSession.interruptionNotification, object: session, queue: .main
      ) { [weak self] note in
        self?.handleAudioSessionInterruption(note)
      })
    audioSessionObservers.append(
      nc.addObserver(
        forName: AVAudioSession.routeChangeNotification, object: session, queue: .main
      ) { [weak self] note in
        self?.handleAudioRouteChange(note)
      })
  }

  private func removeAudioSessionObservers() {
    for observer in audioSessionObservers {
      NotificationCenter.default.removeObserver(observer)
    }
    audioSessionObservers.removeAll()
  }

  private var isPlaybackActive: Bool {
    coldReadAloud?.isPlaying ?? (webViewPlaying || playoutStarted || synthesizer.isSpeaking)
  }

  private func handleAudioSessionInterruption(_ note: Notification) {
    guard let info = note.userInfo,
      let typeRaw = info[AVAudioSessionInterruptionTypeKey] as? UInt,
      let type = AVAudioSession.InterruptionType(rawValue: typeRaw)
    else { return }
    switch type {
    case .began:
      // A paused player has nothing to resume when the interruption ends.
      let wasPlaying = isPlaybackActive
      interruptionForwarded = wasPlaying
      keepAliveLog.log("interruption began playing=\(wasPlaying)")
      triggerMediaSession("media-session-pause")
    case .ended:
      let optionsRaw = info[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0
      let shouldResume = AVAudioSession.InterruptionOptions(rawValue: optionsRaw)
        .contains(.shouldResume)
      let wasForwarded = interruptionForwarded
      interruptionForwarded = false
      // The system paused the playout player while it was playing, and JS
      // never paused it: the webview never ran the forwarded pause because
      // its content process is suspended while the native player alone
      // carries the audio (an audiobook in CarPlay with the phone locked,
      // #6444). The play event below would sit in the same queue, so the
      // player has to be restarted here. Index -1 means the item already ended
      // (inter-sentence gap); restarting it would replay its end and advance
      // twice.
      let resumeNatively =
        playoutStarted && playoutCurrentIndex != -1 && playoutPlayer?.currentItem != nil
        && playoutPlayer?.rate == 0
      keepAliveLog.log(
        "interruption ended shouldResume=\(shouldResume) forwarded=\(wasForwarded) native=\(resumeNatively)"
      )
      guard shouldResume, wasForwarded || resumeNatively else { return }
      // The interruption deactivated our session; reclaim before resuming.
      claimAudioSession()
      if resumeNatively {
        playoutPlayer?.rate = playoutRate
        setKeepAlivePlaying(true)
      }
      if wasForwarded {
        // Until the page reports it: another interruption may begin first.
        if coldReadAloud == nil { webViewPlaying = true }
        triggerMediaSession("media-session-play")
      }
    @unknown default:
      break
    }
  }

  private func handleAudioRouteChange(_ note: Notification) {
    guard let info = note.userInfo,
      let reasonRaw = info[AVAudioSessionRouteChangeReasonKey] as? UInt,
      let reason = AVAudioSession.RouteChangeReason(rawValue: reasonRaw),
      reason == .oldDeviceUnavailable
    else { return }
    // Headphones unplugged / Bluetooth dropped: pause natively right away
    // because the WebView may be suspended while the screen is locked, and
    // never auto-resume - otherwise spoken audio leaks through the speaker.
    keepAliveLog.log("route lost (oldDeviceUnavailable)")
    interruptionForwarded = false
    if coldReadAloud == nil {
      let wasPlayoutActive =
        playoutPlaying || playoutStarted || (playoutPlayer?.rate ?? 0) != 0
      let wasPlaying = wasPlayoutActive || synthesizer.isSpeaking || webViewPlaying
      playoutPlaying = false
      playoutStarted = false
      playoutPlayer?.pause()
      if wasPlayoutActive, playoutCurrentIndex >= 0 {
        let seconds = playoutPlayer.map { CMTimeGetSeconds($0.currentTime()) } ?? 0
        let positionMs = seconds.isFinite ? max(0, seconds * 1000.0) : 0
        emitPlayoutEvent("paused", index: playoutCurrentIndex, positionMs: positionMs)
      }
      if synthesizer.isSpeaking {
        synthesizer.stopSpeaking(at: .immediate)
      }
      if wasPlaying {
        webViewPlaying = false
        publishPlaybackState(playing: false, position: nil, duration: nil)
      }
    }
    triggerMediaSession("media-session-pause")
  }

  private func activateRemoteCommands() {
    if mediaSessionActive {
      return
    }
    mediaSessionActive = true
    // Classic registration for the system now-playing surfaces; without it
    // some iOS versions never consider the app a remote-control candidate.
    UIApplication.shared.beginReceivingRemoteControlEvents()
    claimAudioSession()
    addAudioSessionObservers()
    startKeepAlive()
    registerRemoteCommands(on: activeCommandCenter())
  }

  private func registerRemoteCommands(on center: MPRemoteCommandCenter) {

    center.playCommand.isEnabled = true
    addRemoteTarget(center.playCommand) { [weak self] _ in
      keepAliveLog.log("playCommand")
      self?.triggerMediaSession("media-session-play")
      return .success
    }
    center.pauseCommand.isEnabled = true
    addRemoteTarget(center.pauseCommand) { [weak self] _ in
      guard let self = self else { return .success }
      keepAliveLog.log("pauseCommand")
      // The driver's Pause cancels an interruption's pending resume.
      if self.coldReadAloud != nil { self.interruptionForwarded = false }
      self.triggerMediaSession("media-session-pause")
      return .success
    }
    // The lock screen shows a single play/pause button; it gets its own event
    // because JS 'play'/'pause' are directional (audio-focus events reuse
    // them) while this one genuinely toggles.
    center.togglePlayPauseCommand.isEnabled = true
    addRemoteTarget(center.togglePlayPauseCommand) { [weak self] _ in
      guard let self = self else { return .success }
      keepAliveLog.log("toggleCommand")
      if self.coldReadAloud?.isPlaying == true { self.interruptionForwarded = false }
      self.triggerMediaSession("media-session-toggle")
      return .success
    }
    center.nextTrackCommand.isEnabled = true
    addRemoteTarget(center.nextTrackCommand) { [weak self] _ in
      self?.triggerMediaSession("media-session-next")
      return .success
    }
    center.previousTrackCommand.isEnabled = true
    addRemoteTarget(center.previousTrackCommand) { [weak self] _ in
      self?.triggerMediaSession("media-session-previous")
      return .success
    }
    center.changePlaybackPositionCommand.isEnabled = coldReadAloud == nil
    addRemoteTarget(center.changePlaybackPositionCommand) { [weak self] event in
      guard let self = self,
        let posEvent = event as? MPChangePlaybackPositionCommandEvent
      else { return .commandFailed }
      keepAliveLog.log("changePlaybackPositionCommand position=\(posEvent.positionTime)")
      self.triggerMediaSession(
        "media-session-seek", data: ["position": posEvent.positionTime * 1000.0])
      return .success
    }
    // Skip-interval commands are what the lock-screen card actually renders as
    // side-button ICONS (track prev/next alone left the button row blank while
    // still hit-testable); they are also the audiobook-style UX (Apple Books
    // shows the same). Routed to the sentence-level seek handlers in JS.
    center.skipBackwardCommand.isEnabled = true
    addRemoteTarget(center.skipBackwardCommand) { [weak self] _ in
      self?.triggerMediaSession("media-session-seek-backward")
      return .success
    }
    center.skipForwardCommand.isEnabled = true
    addRemoteTarget(center.skipForwardCommand) { [weak self] _ in
      self?.triggerMediaSession("media-session-seek-forward")
      return .success
    }
    applySkipIntervals(on: center)
  }

  private func applySkipIntervals(on center: MPRemoteCommandCenter) {
    center.skipBackwardCommand.preferredIntervals = [NSNumber(value: skipBackwardSec)]
    center.skipForwardCommand.preferredIntervals = [NSNumber(value: skipForwardSec)]
  }

  // Single surface (see activeInfoCenter): commands live on the shared center,
  // same client surface as the default info center's player.
  private func activeCommandCenter() -> MPRemoteCommandCenter {
    if #available(iOS 16.0, *), let session = nowPlayingSession as? MPNowPlayingSession {
      return session.remoteCommandCenter
    }
    return MPRemoteCommandCenter.shared()
  }

  // MPNowPlayingSession bound to the REAL playout AVPlayer (iOS 16+). The
  // system observes the player and reports EXPLICIT Playing/Paused to
  // MediaRemote — an inferred-only client evaporates from the Now Playing
  // slot the moment its audio pauses (device log 2026-07-13: pause nulled
  // inferredNowPlayingClient and the slot fell to another app). The earlier
  // sim-era attempt split item/commands across two MediaRemote players
  // because there was NO real player; binding the actual audio player keeps
  // one coherent surface. Stored as AnyObject: iOS 16 API, pre-16 fallback
  // stays on the default center.
  private var nowPlayingSession: AnyObject?

  private func bindNowPlayingSession(to player: AVPlayer) {
    guard #available(iOS 16.0, *) else { return }
    guard nowPlayingSession == nil, mediaSessionActive else { return }
    let session = MPNowPlayingSession(players: [player])
    session.automaticallyPublishesNowPlayingInfo = false
    // Carry already-published metadata over from the default center, then
    // move the command targets to the session's center.
    session.nowPlayingInfoCenter.nowPlayingInfo = MPNowPlayingInfoCenter.default().nowPlayingInfo
    nowPlayingSession = session
    for (command, token) in remoteCommandTargets {
      command.removeTarget(token)
    }
    remoteCommandTargets.removeAll()
    registerRemoteCommands(on: session.remoteCommandCenter)
    session.becomeActiveIfPossible()
    keepAliveLog.log("now-playing session bound to playout player")
  }

  private func deactivateRemoteCommands() {
    for (command, token) in remoteCommandTargets {
      command.removeTarget(token)
    }
    remoteCommandTargets.removeAll()
    // Clear the SESSION's info center before tearing the session down, then
    // the default one too (pre-iOS-16 path / belt and braces).
    setSystemPlaybackStateRaw(3)  // stopped
    activeInfoCenter().nowPlayingInfo = nil
    removeAudioSessionObservers()
    stopKeepAlive()
    MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
    // Release the claimed session so interrupted apps get their resume signal;
    // best-effort (WebKit re-activates on demand for other in-app web audio).
    try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    // Counterpart to the Claimed post in claimAudioSession: a live volume-key
    // interception re-owns the session (mixable) when it hears this.
    NotificationCenter.default.post(
      name: Notification.Name("ReadestTTSAudioSessionReleased"), object: nil)
    UIApplication.shared.endReceivingRemoteControlEvents()
    nowPlayingSession = nil
    mediaPlaybackRate = 1.0
    skipBackwardSec = NativeTTSPlugin.defaultSkipSec
    skipForwardSec = NativeTTSPlugin.defaultSkipSec
    interruptionForwarded = false
    mediaSessionActive = false
  }

  // MARK: - Silent keep-alive (see keepAlivePlayer)

  // One second of 16-bit mono audio as an in-memory WAV — no bundled asset
  // needed, and the players loop it forever. amplitude 0 = silence.
  // DIAGNOSTIC: a non-zero amplitude renders an audible 440 Hz tone, used to
  // test whether the device's now-playing inference requires AUDIBLE session
  // output (Apple discounts silent output as an anti-fake-now-playing
  // heuristic). Must be 0 in any shipping build.
  private func makeSilentWavData(sampleRate: Int = 8000, amplitude: Double = 0) -> Data {
    let frames = sampleRate
    let dataSize = frames * 2
    func le32(_ v: Int) -> [UInt8] {
      [UInt8(v & 0xff), UInt8((v >> 8) & 0xff), UInt8((v >> 16) & 0xff), UInt8((v >> 24) & 0xff)]
    }
    func le16(_ v: Int) -> [UInt8] {
      [UInt8(v & 0xff), UInt8((v >> 8) & 0xff)]
    }
    var d = Data()
    d.append(contentsOf: Array("RIFF".utf8))
    d.append(contentsOf: le32(36 + dataSize))
    d.append(contentsOf: Array("WAVE".utf8))
    d.append(contentsOf: Array("fmt ".utf8))
    d.append(contentsOf: le32(16))
    d.append(contentsOf: le16(1)) // PCM
    d.append(contentsOf: le16(1)) // mono
    d.append(contentsOf: le32(sampleRate))
    d.append(contentsOf: le32(sampleRate * 2)) // byte rate
    d.append(contentsOf: le16(2)) // block align
    d.append(contentsOf: le16(16)) // bits per sample
    d.append(contentsOf: Array("data".utf8))
    d.append(contentsOf: le32(dataSize))
    if amplitude > 0 {
      var samples = [UInt8]()
      samples.reserveCapacity(dataSize)
      for i in 0..<frames {
        let v = Int16(amplitude * 32767.0 * sin(2.0 * Double.pi * 440.0 * Double(i) / Double(sampleRate)))
        samples.append(UInt8(truncatingIfNeeded: Int(v) & 0xff))
        samples.append(UInt8(truncatingIfNeeded: (Int(v) >> 8) & 0xff))
      }
      d.append(contentsOf: samples)
    } else {
      d.append(Data(count: dataSize))
    }
    return d
  }

  // DIAGNOSTIC KNOB: 0 = silence (shipping value). Non-zero renders a quiet
  // 440 Hz tone from the keep-alive player, used on-device to prove the
  // now-playing election does NOT hinge on audible output (2026-07-12: tone
  // audible, still no lock card; the gate was the mixable audio session).
  private let keepAliveAmplitude: Double = 0

  // The silent WAV as a temp file: AVPlayer (unlike AVAudioPlayer) needs a URL.
  private func silentWavURL() -> URL? {
    let name = keepAliveAmplitude > 0 ? "tts-keepalive-tone.wav" : "tts-keepalive.wav"
    let url = FileManager.default.temporaryDirectory.appendingPathComponent(name)
    if !FileManager.default.fileExists(atPath: url.path) {
      do {
        try makeSilentWavData(amplitude: keepAliveAmplitude).write(to: url)
      } catch {
        keepAliveLog.error("wav write failed: \(error.localizedDescription)")
        return nil
      }
    }
    return url
  }

  private func startKeepAlive() {
    if #available(iOS 16.0, *) {
      if keepAliveQueuePlayer == nil, let url = silentWavURL() {
        let player = AVQueuePlayer()
        // Never route the silence to AirPlay-style external UIs.
        player.allowsExternalPlayback = false
        keepAliveLooper = AVPlayerLooper(player: player, templateItem: AVPlayerItem(url: url))
        keepAliveQueuePlayer = player
      }
      keepAliveQueuePlayer?.play()
      keepAliveLog.log("start: rate=\(self.keepAliveQueuePlayer?.rate ?? -1)")
    } else {
      if keepAlivePlayer == nil {
        do {
          keepAlivePlayer = try AVAudioPlayer(
            data: makeSilentWavData(amplitude: keepAliveAmplitude),
            fileTypeHint: AVFileType.wav.rawValue)
          keepAlivePlayer?.numberOfLoops = -1
          keepAlivePlayer?.prepareToPlay()
        } catch {
          keepAliveLog.error("init failed: \(error.localizedDescription)")
          return
        }
      }
      keepAlivePlayer?.play()
    }
  }

  private func stopKeepAlive() {
    if #available(iOS 16.0, *) {
      keepAliveQueuePlayer?.pause()
      (keepAliveLooper as? AVPlayerLooper)?.disableLooping()
      keepAliveQueuePlayer = nil
      keepAliveLooper = nil
    }
    keepAlivePlayer?.stop()
    keepAlivePlayer = nil
    keepAliveLog.log("stopped")
  }

  private func setKeepAlivePlaying(_ playing: Bool) {
    var reclaimed = false
    if playing {
      reclaimed = reassertAudioSessionIfNeeded()
    }
    if let player = keepAliveQueuePlayer {
      if playing {
        if player.rate == 0 {
          player.play()
          keepAliveLog.log("resume (session path)")
        } else if reclaimed {
          // The now-playing election runs on session-audio TRANSITIONS: after
          // winning the category back from WebKit, a continuously-running
          // keep-alive never re-triggers it and the card stays gone. Bounce
          // the player to produce a fresh starts-playing edge.
          player.pause()
          player.play()
          keepAliveLog.log("bounced after reclaim")
        }
      } else if player.rate != 0 {
        // playing == false: pause in lockstep. With MPNowPlayingSession bound
        // to the playout player the paused state is reported EXPLICITLY, so
        // the inferred-from-audio fallback no longer needs silence to keep
        // the slot — and a still-running silent player contradicts the
        // session-observed paused player, which mediaremoted resolves by
        // vacating the client from the Now Playing slot.
        player.pause()
        keepAliveLog.log("paused (session path)")
      }
      return
    }
    guard let player = keepAlivePlayer else { return }
    if playing {
      if !player.isPlaying { player.play() }
    } else if player.isPlaying {
      player.pause()
    }
  }

  private func addRemoteTarget(
    _ command: MPRemoteCommand,
    handler: @escaping (MPRemoteCommandEvent) -> MPRemoteCommandHandlerStatus
  ) {
    let token = command.addTarget(handler: handler)
    remoteCommandTargets.append((command, token))
  }

  private func triggerMediaSession(_ event: String, data: JSObject = JSObject()) {
    guard let cold = coldReadAloud else {
      trigger(event, data: data)
      return
    }
    switch event {
    case "media-session-play": cold.play()
    case "media-session-pause": cold.pause()
    case "media-session-toggle": cold.isPlaying ? cold.pause() : cold.play()
    case "media-session-next", "media-session-seek-forward": cold.skip(1)
    case "media-session-previous", "media-session-seek-backward": cold.skip(-1)
    default: break
    }
  }

  // MARK: - CarPlay Read Aloud with the phone locked (#7566)
  //
  // A book picked in CarPlay normally opens in the reader, which starts Read
  // Aloud. iOS suspends the reader's WebView while the phone app is off screen
  // (the phone locked), so nothing played until the phone was unlocked. Then
  // the book is read here instead, and the reader takes over once it is back
  // on screen (take_cold_playback).

  private var coldReadAloud: ColdReadAloud?
  // The reader reported playing: its WebView is running and can take the pick.
  private var webViewPlaying = false

  private static var phoneAppOnScreen: Bool {
    UIApplication.shared.connectedScenes.contains {
      $0 is UIWindowScene && [.foregroundActive, .foregroundInactive].contains($0.activationState)
    }
  }

  // Posted by CarPlaySceneDelegate with an NSMutableDictionary; "handled"
  // tells it not to open the book in the reader as well.
  @objc private func carPlayPlayBook(_ note: Notification) {
    guard let request = note.object as? NSMutableDictionary, let hash = request["hash"] as? String
    else { return }
    guard !(request["isAudiobook"] as? Bool ?? false), !webViewPlaying, !Self.phoneAppOnScreen,
      let cold = ColdReadAloud(
        bookHash: hash, title: request["title"] as? String ?? "",
        author: request["author"] as? String ?? "")
    else {
      // The reader plays this pick; a book read here must not go on over it.
      stopColdReadAloud(keepMediaSession: false)
      return
    }
    request["handled"] = true
    if coldReadAloud != nil {
      stopColdReadAloud(keepMediaSession: true)
    } else if mediaSessionActive {
      // The reader's paused session may be bound to its own player; this
      // player gets a session of its own.
      deactivateRemoteCommands()
    }
    coldReadAloud = cold
    cold.onChange = { [weak self, weak cold] in
      guard let self = self, let cold = cold, self.coldReadAloud === cold else { return }
      self.publishPlaybackState(playing: cold.isPlaying, position: nil, duration: nil)
    }
    cold.onEnd = { [weak self, weak cold] toReader, playing in
      guard let self = self, let cold = cold, self.coldReadAloud === cold else { return }
      self.stopColdReadAloud(keepMediaSession: false)
      // A book left to the reader opens there once it can run, as before;
      // it starts reading only if it wasn't paused meanwhile.
      let query = playing ? "?autoplay=tts" : ""
      guard toReader, let url = URL(string: "readest://book/\(cold.bookHash)\(query)") else { return }
      _ = UIApplication.shared.delegate?.application?(UIApplication.shared, open: url, options: [:])
    }
    activateRemoteCommands()
    var info: [String: Any] = [MPMediaItemPropertyTitle: cold.title, MPMediaItemPropertyArtist: cold.author]
    if let cover = UIImage(contentsOfFile: cold.coverURL.path) {
      info[MPMediaItemPropertyArtwork] = MPMediaItemArtwork(boundsSize: cover.size) { _ in cover }
    }
    activeInfoCenter().nowPlayingInfo = info
    setCarPlayNowReading(title: cold.title, author: cold.author)
    cold.start()
  }

  private func stopColdReadAloud(keepMediaSession: Bool) {
    guard let cold = coldReadAloud else { return }
    coldReadAloud = nil
    cold.stop()
    if !keepMediaSession { deactivateRemoteCommands() }
    setCarPlayNowReading(title: nil, author: nil)
  }

  private func setCarPlayNowReading(title: String?, author: String?) {
    let defaults = UserDefaults.standard
    defaults.set(title != nil, forKey: "readest.carplay.active")
    defaults.set(title ?? "", forKey: "readest.carplay.title")
    defaults.set(author ?? "", forKey: "readest.carplay.author")
    NotificationCenter.default.post(name: Notification.Name("readestCarPlayStateChanged"), object: nil)
  }

  // The reader, back on screen, takes the book CarPlay is reading: the player
  // stops with its position saved to the book's config, and the reader opens
  // the book there, reading on if it was playing. While the phone app is off
  // screen the reader can't run, so the player keeps going.
  @objc public func take_cold_playback(_ invoke: Invoke) {
    DispatchQueue.main.async {
      guard let cold = self.coldReadAloud, Self.phoneAppOnScreen else {
        invoke.resolve(TakeColdPlaybackResponse(bookHash: nil, playing: false))
        return
      }
      let playing = cold.isPlaying
      // Playing on, the session is kept for the reader's Read Aloud, so other
      // audio isn't handed the car for the moment in between; it shows paused,
      // with the silent keep-alive stopped, until the reader plays. Paused, it ends.
      self.stopColdReadAloud(keepMediaSession: playing)
      if playing { self.publishPlaybackState(playing: false, position: nil, duration: nil) }
      invoke.resolve(TakeColdPlaybackResponse(bookHash: cold.bookHash, playing: playing))
    }
  }

  // MARK: - Native audio playout (Edge TTS)
  //
  // Plays the Edge TTS MP3 utterances with an in-process AVPlayer instead of
  // WebAudio. WebAudio renders in WebKit's GPU process under a session the
  // app cannot own, which made every system media behavior a fight (lock
  // card, pause-hold, AirPods routing, mute switch). With the audio in the
  // app's own non-mixable .playback session, all of them are textbook.
  // The player is deliberately dumb: enqueue/play/pause/rate/position. All
  // orchestration (word boundaries, highlighting, timeline) stays in JS.

  // A continuous file, or with `window` a byte window of one. `key` names what
  // is loaded: one book file holds many audio entries.
  private struct PlayoutFile {
    let path: String
    let key: String
    let window: FileWindowLoader?
  }

  private struct PlayoutItem {
    let index: Int
    let url: URL
    let gapSec: Double
    // Where speech ends; playback stops there instead of at the file end.
    // 0 means "play the whole file" (bounds could not be determined).
    let endSec: Double
    // Edge writes its own temp MP3s and must delete them; Media Overlay stages
    // files from JS and retains them across seeks / paragraph handovers.
    let owned: Bool
  }

  // Edge bakes silence into every utterance MP3 - measured at ~0.18s leading
  // and ~0.8s trailing, so ~1s of dead air between sentences if the file is
  // played whole. That swamps the configured inter-sentence gap and cannot be
  // turned off from the settings, which is exactly what #5414 reported. Only
  // the trailing silence is cut here: leaving the head intact keeps the item
  // clock in the same frame as the word boundaries, with no offset to plumb
  // back. Threshold and pad mirror pcm.ts (findSpeechBounds) - keep in sync.
  private static let speechSilenceThreshold: Float = 0.005
  private static let speechTailPadSec = 0.05

  // Decoding + scanning runs off the main thread (a few ms per sentence, but
  // it would land mid-playback). Serial, so queue order still follows enqueue
  // order even if the caller ever stops awaiting each chunk in turn.
  private let playoutAnalysisQueue = DispatchQueue(label: "com.bilingify.readest.tts.playout")

  private var playoutSession = 0
  private var playoutQueue: [PlayoutItem] = []
  private var playoutPlayer: AVPlayer?
  private var playoutCurrentIndex = -1
  private var playoutRate: Float = 1.0
  private var playoutPlaying = false
  // Playback was actually started by us (resume / Edge advance) and not paused
  // since. playoutPlaying alone is set up front by start-session, before a
  // continuous item has ever been played. A system interruption pauses the
  // player without touching this, so it means "playing when interrupted".
  private var playoutStarted = false
  private var playoutSessionEnded = false
  private var playoutPendingAdvance = false
  private var playoutGapTimer: Timer?
  private var playoutItemEndObserver: NSObjectProtocol?
  // Path of the continuous file currently loaded via "load" (Media Overlay),
  // with its byte window when it plays one.
  private var playoutLoadedPath: String?
  // The resource loader holds its delegate weakly; this keeps the window's
  // delegate (and its open file) alive while the item plays.
  private var playoutFileWindow: FileWindowLoader?
  // The same for a track streamed with headers; closed once replaced.
  private var playoutRemoteStream: RemoteStreamLoader? {
    didSet {
      if oldValue !== playoutRemoteStream { oldValue?.close() }
    }
  }
  private var playoutItemFailedObserver: NSObjectProtocol?
  private var playoutItemStatusObserver: NSKeyValueObservation?
  // Files to play in turn after the continuous one, without JS: the WebView
  // is suspended under the screen lock while this player plays (#8686, #9414).
  // Item indices count files since the last load, which is 0.
  private var playoutNextFiles: [PlayoutFile] = []
  // The item the playlist ended on.
  private var playoutEndedIndex = -1
  // The item that failed: JS may wake to it some tracks on.
  private var playoutFailedIndex = -1
  private var playoutUndecodable = false

  @objc public func playout_control(_ invoke: Invoke) {
    do {
      let args = try invoke.parseArgs(PlayoutControlArgs.self)
      DispatchQueue.main.async {
        switch args.action {
        case "start-session":
          self.abortPlayout()
          self.playoutSession += 1
          self.playoutPlaying = true
          invoke.resolve(PlayoutControlResponse(session: self.playoutSession))
        case "end-session":
          self.playoutSessionEnded = true
          // Everything may already have been skipped or finished.
          if self.playoutCurrentIndex == -1 && self.playoutQueue.isEmpty {
            self.emitPlayoutEvent("session-end")
          }
          invoke.resolve(PlayoutControlResponse(session: nil))
        case "abort":
          self.abortPlayout()
          invoke.resolve(PlayoutControlResponse(session: nil))
        case "pause":
          self.playoutPlaying = false
          self.playoutStarted = false
          self.playoutPlayer?.pause()
          invoke.resolve(PlayoutControlResponse(session: nil))
        case "resume":
          self.playoutPlaying = true
          self.playoutStarted = true
          if self.playoutPendingAdvance {
            self.playoutPendingAdvance = false
            self.playoutAdvance()
          } else if self.playoutPlayer?.currentItem != nil {
            self.playoutPlayer?.rate = self.playoutRate
          } else if !self.playoutQueue.isEmpty {
            self.playoutAdvance()
          }
          invoke.resolve(PlayoutControlResponse(session: nil))
        case "set-rate":
          self.playoutRate = Float(args.rate ?? 1.0)
          // Live only while audio is actually playing: setting AVPlayer.rate
          // starts playback, and start-session sets playoutPlaying before any
          // Play, so an audiobook track loaded by a seek before Play would
          // start on its own. Resume and the Edge advance apply playoutRate.
          if self.playoutStarted, self.playoutPlayer?.currentItem != nil {
            self.playoutPlayer?.rate = self.playoutRate
          }
          invoke.resolve(PlayoutControlResponse(session: nil))
        case "load":
          guard let path = args.path, !path.isEmpty else {
            invoke.reject("playout load requires path")
            return
          }
          guard let file = self.playoutFile(path: path, args: args) else {
            invoke.reject("playout load: cannot open the file window")
            return
          }
          guard self.loadContinuousFile(file, startMs: args.positionMs ?? 0) else {
            invoke.reject("playout load: invalid URL")
            return
          }
          invoke.resolve(PlayoutControlResponse(session: self.playoutSession))
        case "queue":
          guard let path = args.path, !path.isEmpty else {
            invoke.reject("playout queue requires path")
            return
          }
          guard self.playoutLoadedPath != nil else {
            invoke.reject("playout queue: nothing loaded to queue after")
            return
          }
          guard let file = self.playoutFile(path: path, args: args) else {
            invoke.reject("playout queue: cannot open the file window")
            return
          }
          self.queueContinuousFile(file)
          invoke.resolve(PlayoutControlResponse(session: self.playoutSession))
        case "set-next":
          // Only after the file JS knows of: the player may have moved on.
          let current =
            self.playoutCurrentIndex >= 0
            && self.playoutLoadedPath
              == args.path.map { self.playoutKey($0, args.start, args.end) }
          if current {
            self.playoutNextFiles = (args.paths ?? []).map {
              PlayoutFile(path: $0, key: $0, window: nil)
            }
          }
          invoke.resolve(PlayoutControlResponse(session: nil, armed: current))
        case "seek":
          let positionMs = args.positionMs ?? 0
          self.seekPlayout(toMs: positionMs)
          invoke.resolve(PlayoutControlResponse(session: nil))
        case "set-stream-auth":
          guard let prefix = args.path, !prefix.isEmpty else {
            invoke.reject("set-stream-auth requires path")
            return
          }
          var login: (url: URL, body: Data)?
          if let url = args.loginUrl.flatMap({ URL(string: $0) }),
            let body = args.loginBody?.data(using: .utf8)
          {
            login = (url, body)
          }
          RemoteStreamLoader.grant(
            RemoteStreamLoader.Grant(
              prefix: prefix, headers: args.headers ?? [:],
              allowSelfSignedCert: args.allowSelfSignedCert ?? false, login: login))
          invoke.resolve(PlayoutControlResponse(session: nil))
        case "clear-stream-auth":
          RemoteStreamLoader.revoke()
          invoke.resolve(PlayoutControlResponse(session: nil))
        case "set-self-signed-streams":
          RemoteStreamLoader.allowSelfSigned(args.paths ?? [])
          invoke.resolve(PlayoutControlResponse(session: nil))
        default:
          invoke.reject("Unknown playout action: \(args.action)")
        }
      }
    } catch {
      invoke.reject("Failed to parse playout control: \(error.localizedDescription)")
    }
  }

  @objc public func playout_enqueue(_ invoke: Invoke) {
    do {
      let args = try invoke.parseArgs(PlayoutEnqueueArgs.self)
      guard let data = Data(base64Encoded: args.data) else {
        invoke.reject("Invalid base64 audio data")
        return
      }
      DispatchQueue.main.async {
        guard args.session == self.playoutSession else {
          invoke.resolve(PlayoutEnqueueResponse(durationMs: 0))
          return
        }
        self.playoutAnalysisQueue.async {
          // AVURLAsset picks its decoder by extension; custom speech services
          // may answer in WAV.
          let ext = data.starts(with: Data("RIFF".utf8)) ? "wav" : "mp3"
          let url = FileManager.default.temporaryDirectory.appendingPathComponent(
            "tts-playout-\(args.session)-\(args.index).\(ext)")
          do {
            try data.write(to: url)
          } catch {
            invoke.reject("Failed to write audio file: \(error.localizedDescription)")
            return
          }
          // Local file; the synchronous duration load is effectively instant.
          let asset = AVURLAsset(url: url)
          let total = CMTimeGetSeconds(asset.duration)
          let fullEnd = total.isFinite ? total : 0
          let endSec = self.speechEndSec(of: asset) ?? fullEnd
          DispatchQueue.main.async {
            // The session can turn over while the decode runs; drop the file
            // rather than leaving it in the temp dir for a dead session.
            guard args.session == self.playoutSession else {
              try? FileManager.default.removeItem(at: url)
              invoke.resolve(PlayoutEnqueueResponse(durationMs: 0))
              return
            }
            self.playoutQueue.append(
              PlayoutItem(
                index: args.index, url: url, gapSec: (args.gapMs ?? 0) / 1000.0,
                endSec: endSec, owned: true))
            if self.playoutPlaying && self.playoutCurrentIndex == -1
              && self.playoutGapTimer == nil
            {
              self.playoutAdvance()
            }
            invoke.resolve(PlayoutEnqueueResponse(durationMs: endSec * 1000.0))
          }
        }
      }
    } catch {
      invoke.reject("Failed to parse playout enqueue: \(error.localizedDescription)")
    }
  }

  // Continuous long-file playout for Media Overlay and streamed audiobooks.
  // Reuses the Edge playout AVPlayer so Now Playing / session ownership stay
  // in-process; skips silence trimming and never deletes the staged path (JS
  // owns it). `path` is either a local file path (Media Overlay chapter
  // blobs, paired local audiobooks) or a remote http(s) URL (Audiobookshelf
  // streaming) — AVPlayer streams HTTP URLs natively, and the `?token=`
  // query needs no header injection. A URL under a 'set-stream-auth' prefix
  // (BookOrbit) does, and streams through RemoteStreamLoader, as does one
  // under a 'set-self-signed-streams' prefix. With `window`,
  // AVPlayer reads that byte window of the local file instead. Returns false
  // if `path` is a malformed remote URL; callers must invoke.reject in that
  // case.
  private func loadContinuousFile(_ file: PlayoutFile, startMs: Double) -> Bool {
    // A prior Edge queue would fight continuous playback; clear it without
    // tearing down the session id the JS side is bound to.
    playoutGapTimer?.invalidate()
    playoutGapTimer = nil
    playoutPendingAdvance = false
    for item in playoutQueue where item.owned {
      try? FileManager.default.removeItem(at: item.url)
    }
    playoutQueue.removeAll()
    playoutSessionEnded = false
    playoutNextFiles.removeAll()
    playoutEndedIndex = -1
    playoutFailedIndex = -1
    playoutUndecodable = false

    // Same path already loaded: seek in place so paragraph handovers and
    // discontinuity seeks don't rebuild the item (audible glitch). Playback
    // stays under JS control (play/pause) — do not auto-resume here.
    let alreadyLoaded =
      playoutLoadedPath == file.key && playoutPlayer?.currentItem != nil
      && playoutCurrentIndex == 0
    playoutLoadedPath = file.key
    if alreadyLoaded {
      seekPlayout(toMs: startMs)
      return true
    }
    guard replaceContinuousItem(file) else { return false }
    playoutCurrentIndex = 0
    let startSec = max(0, startMs / 1000.0)
    if startSec > 0 {
      let time = CMTime(seconds: startSec, preferredTimescale: 600)
      playoutPlayer?.seek(to: time, toleranceBefore: .zero, toleranceAfter: .zero)
    }
    // Intentionally not auto-playing: Media Overlay JS calls resume after seek,
    // matching HTMLAudioElement where load and play are separate steps.
    emitPlayoutEvent("chunk-start", index: 0)
    return true
  }

  private func playoutKey(_ path: String, _ start: UInt64?, _ end: UInt64?) -> String {
    guard let start = start, let end = end else { return path }
    return "\(path)#\(start)-\(end)"
  }

  // Nil if the byte window `args` asks for can't be opened.
  private func playoutFile(path: String, args: PlayoutControlArgs) -> PlayoutFile? {
    let key = playoutKey(path, args.start, args.end)
    guard let start = args.start, let end = args.end else {
      return PlayoutFile(path: path, key: key, window: nil)
    }
    guard
      let window = FileWindowLoader(
        path: path, start: start, end: end, mimeType: args.contentType ?? "")
    else { return nil }
    return PlayoutFile(path: path, key: key, window: window)
  }

  // Append a file to play once the last one ends, as Android's 'queue' does:
  // only the file it follows is kept, so the file playing becomes item 0.
  private func queueContinuousFile(_ file: PlayoutFile) {
    guard file.key != playoutLoadedPath,
      !playoutNextFiles.contains(where: { $0.key == file.key })
    else { return }
    if playoutCurrentIndex > 0 { playoutCurrentIndex = 0 }
    if playoutEndedIndex > 0 { playoutEndedIndex = 0 }
    playoutNextFiles.append(file)
  }

  // Makes `file` the current item, with its end and failure observers.
  // Returns false if its path is a malformed remote URL.
  private func replaceContinuousItem(_ file: PlayoutFile) -> Bool {
    let path = file.path
    let window = file.window
    if playoutPlayer == nil {
      let player = AVPlayer()
      player.allowsExternalPlayback = false
      playoutPlayer = player
    }
    bindNowPlayingSession(to: playoutPlayer!)
    let playerItem: AVPlayerItem
    var stream: RemoteStreamLoader?
    if let window = window {
      // The URL only routes reads to the delegate; the window is in `window`.
      guard let url = URL(string: "\(FileWindowLoader.scheme)://window/\(UUID().uuidString)")
      else { return false }
      let asset = AVURLAsset(url: url)
      asset.resourceLoader.setDelegate(window, queue: window.queue)
      playerItem = AVPlayerItem(asset: asset)
    } else if path.range(of: "^https?://", options: [.regularExpression, .caseInsensitive]) != nil {
      // Case-insensitive: a server address saved as "HTTPS://…" is still remote.
      guard let remote = URL(string: path) else { return false }
      if RemoteStreamLoader.grant(for: path) != nil,
        let routed = URL(string: "\(RemoteStreamLoader.scheme)://stream/\(UUID().uuidString)")
      {
        // The URL only routes reads to the loader, which fetches `remote`.
        let loader = RemoteStreamLoader(upstream: remote)
        let asset = AVURLAsset(url: routed)
        asset.resourceLoader.setDelegate(loader, queue: loader.queue)
        playerItem = AVPlayerItem(asset: asset)
        stream = loader
      } else {
        playerItem = AVPlayerItem(url: remote)
      }
    } else {
      playerItem = AVPlayerItem(url: URL(fileURLWithPath: path))
    }
    playoutFileWindow = window
    playoutRemoteStream = stream
    playerItem.audioTimePitchAlgorithm = .timeDomain
    if let observer = playoutItemEndObserver {
      NotificationCenter.default.removeObserver(observer)
    }
    clearContinuousObservers()
    playoutItemEndObserver = NotificationCenter.default.addObserver(
      forName: .AVPlayerItemDidPlayToEndTime, object: playerItem, queue: .main
    ) { [weak self] _ in
      self?.playoutContinuousEnded()
    }
    // A staged file that cannot be decoded (or has gone missing) never moves
    // the clock, and JS has no other way to learn: without this its waitUntil
    // sits on a dead item forever instead of surfacing a playback error.
    playoutItemFailedObserver = NotificationCenter.default.addObserver(
      forName: .AVPlayerItemFailedToPlayToEndTime, object: playerItem, queue: .main
    ) { [weak self, weak playerItem] note in
      // Not for an item that a load has replaced since
      guard let self = self, self.playoutPlayer?.currentItem === playerItem else { return }
      self.playoutContinuousFailed(
        note.userInfo?[AVPlayerItemFailedToPlayToEndTimeErrorKey] as? Error)
    }
    playoutItemStatusObserver = playerItem.observe(\.status, options: [.new]) {
      [weak self] item, _ in
      let silent = item.status == .readyToPlay && UndecodableAudio.isIn(item)
      guard silent || item.status == .failed else { return }
      let error = silent ? AVError(.decoderNotFound) : item.error
      DispatchQueue.main.async {
        guard let self = self, self.playoutPlayer?.currentItem === item else { return }
        self.playoutContinuousFailed(error)
        // Or a resume still on its way would run through it in silence
        if silent { self.playoutPlayer?.replaceCurrentItem(with: nil) }
      }
    }
    playoutPlayer?.replaceCurrentItem(with: playerItem)
    return true
  }

  private func seekPlayout(toMs positionMs: Double) {
    let seconds = max(0, positionMs / 1000.0)
    let time = CMTime(seconds: seconds, preferredTimescale: 600)
    playoutPlayer?.seek(
      to: time, toleranceBefore: .zero, toleranceAfter: .zero)
  }

  private func playoutContinuousEnded() {
    // An MP3 "ends" where its data does when the connection drops. Playing on into
    // the next file from there would lose the listener's place (#9437).
    if playoutRemoteStream?.progress.dropped == true {
      playoutContinuousFailed()
      return
    }
    let ended = playoutCurrentIndex
    if !playoutNextFiles.isEmpty {
      // Play on into the next file here: JS may not run until the phone is
      // unlocked, and reads where the player got to then.
      let next = playoutNextFiles.removeFirst()
      playoutLoadedPath = next.key
      playoutCurrentIndex = ended + 1
      guard replaceContinuousItem(next) else {
        playoutContinuousFailed()
        return
      }
      if playoutStarted {
        playoutPlayer?.rate = playoutRate
      }
      emitPlayoutEvent("item-ended", index: ended)
      return
    }
    playoutEndedIndex = ended
    playoutCurrentIndex = -1
    // File exhausted; JS's waitUntil maps this to the 'ended' outcome.
    emitPlayoutEvent("ended", index: 0)
  }

  private func playoutContinuousFailed(_ error: Error? = nil) {
    guard playoutLoadedPath != nil else { return }
    // Told twice of one failure, keep what the first said
    if playoutCurrentIndex >= 0 { playoutUndecodable = UndecodableAudio.isCause(of: error) }
    if playoutCurrentIndex >= 0 { playoutFailedIndex = playoutCurrentIndex }
    playoutCurrentIndex = -1
    playoutPlayer?.pause()
    emitPlayoutEvent("error", index: 0)
  }

  // The continuous item's failure observers. Torn down whenever the current
  // item is replaced — including by an Edge advance, which brings its own end
  // observer but must not inherit these.
  private func clearContinuousObservers() {
    if let observer = playoutItemFailedObserver {
      NotificationCenter.default.removeObserver(observer)
      playoutItemFailedObserver = nil
    }
    playoutItemStatusObserver?.invalidate()
    playoutItemStatusObserver = nil
  }

  @objc public func playout_position(_ invoke: Invoke) {
    DispatchQueue.main.async {
      let time = self.playoutPlayer?.currentTime()
      let seconds = time.map { CMTimeGetSeconds($0) } ?? 0
      invoke.resolve(
        PlayoutPositionResponse(
          session: self.playoutSession,
          index: self.playoutCurrentIndex,
          positionMs: seconds.isFinite ? seconds * 1000.0 : 0,
          // Not `rate != 0`: the rate is set while a new item is still
          // opening, and a clock run from there gets ahead of the audio.
          playing: self.playoutPlayer?.timeControlStatus == .playing,
          endedIndex: self.playoutCurrentIndex < 0 && self.playoutEndedIndex >= 0
            ? self.playoutEndedIndex : nil,
          failedIndex: self.playoutCurrentIndex < 0 && self.playoutFailedIndex >= 0
            ? self.playoutFailedIndex : nil,
          undecodable: self.playoutCurrentIndex < 0 && self.playoutUndecodable ? true : nil,
          receivedBytes: self.playoutReceivedBytes()
        ))
    }
  }

  // Nil unless playback waits for data. AVPlayer reports no error for a dropped
  // connection and waits for good, so JS watches this for a stream that stops
  // coming (#9437). Bytes, not loaded ranges: on the way to a resume position
  // the player reads what comes before it, which shows in no range. An item
  // still opening has no access log yet.
  private func playoutReceivedBytes() -> Int64? {
    guard playoutCurrentIndex >= 0, let player = playoutPlayer,
      player.timeControlStatus == .waitingToPlayAtSpecifiedRate,
      let item = player.currentItem, item.status == .readyToPlay
    else { return nil }
    if let stream = playoutRemoteStream { return stream.progress.received }
    let counts = item.accessLog()?.events.map(\.numberOfBytesTransferred) ?? []
    // A negative count is an unknown one.
    return counts.isEmpty || counts.contains { $0 < 0 } ? nil : counts.reduce(0, +)
  }

  // End of the last sample above the speech threshold, plus a pad for a natural
  // release. Decoded silence is dithered ringing rather than zeros, so this is
  // an amplitude test, not an exact-zero one. Returns nil when the asset can't
  // be read or holds no speech at all - callers then play it whole rather than
  // cutting it to nothing.
  private func speechEndSec(of asset: AVAsset) -> Double? {
    guard let track = asset.tracks(withMediaType: .audio).first,
      let reader = try? AVAssetReader(asset: asset)
    else { return nil }
    let output = AVAssetReaderTrackOutput(
      track: track,
      outputSettings: [
        AVFormatIDKey: kAudioFormatLinearPCM,
        AVLinearPCMBitDepthKey: 32,
        AVLinearPCMIsFloatKey: true,
        AVLinearPCMIsBigEndianKey: false,
        AVLinearPCMIsNonInterleaved: false,
      ])
    output.alwaysCopiesSampleData = false
    guard reader.canAdd(output) else { return nil }
    reader.add(output)
    guard reader.startReading() else { return nil }

    var sampleRate = 0.0
    var channels = 1
    var frames = 0
    var lastFrame = -1

    while let buffer = output.copyNextSampleBuffer() {
      if sampleRate == 0,
        let desc = CMSampleBufferGetFormatDescription(buffer),
        let asbd = CMAudioFormatDescriptionGetStreamBasicDescription(desc)?.pointee
      {
        sampleRate = asbd.mSampleRate
        channels = max(1, Int(asbd.mChannelsPerFrame))
      }
      guard let block = CMSampleBufferGetDataBuffer(buffer) else { continue }
      var length = 0
      var pointer: UnsafeMutablePointer<Int8>?
      guard
        CMBlockBufferGetDataPointer(
          block, atOffset: 0, lengthAtOffsetOut: nil, totalLengthOut: &length,
          dataPointerOut: &pointer) == kCMBlockBufferNoErr,
        let raw = pointer
      else { continue }
      let count = length / MemoryLayout<Float>.size
      raw.withMemoryRebound(to: Float.self, capacity: count) { samples in
        for i in 0..<count where abs(samples[i]) > Self.speechSilenceThreshold {
          lastFrame = frames + i / channels
        }
      }
      frames += count / channels
      CMSampleBufferInvalidate(buffer)
    }
    reader.cancelReading()

    guard sampleRate > 0, lastFrame >= 0 else { return nil }
    let total = Double(frames) / sampleRate
    let end = min(total, Double(lastFrame + 1) / sampleRate + Self.speechTailPadSec)
    return end > 0 ? end : nil
  }

  private func playoutAdvance() {
    playoutGapTimer?.invalidate()
    playoutGapTimer = nil
    guard !playoutQueue.isEmpty else {
      playoutCurrentIndex = -1
      if playoutSessionEnded {
        emitPlayoutEvent("session-end")
      }
      return
    }
    let item = playoutQueue.removeFirst()
    playoutCurrentIndex = item.index
    if playoutPlayer == nil {
      let player = AVPlayer()
      player.allowsExternalPlayback = false
      playoutPlayer = player
    }
    bindNowPlayingSession(to: playoutPlayer!)
    let playerItem = AVPlayerItem(url: item.url)
    // Pitch-preserving time stretch tuned for voice.
    playerItem.audioTimePitchAlgorithm = .timeDomain
    // Stop at the end of speech rather than the end of the file, which cuts
    // Edge's ~0.8s of baked-in trailing silence. The item still posts
    // AVPlayerItemDidPlayToEndTime here, so the gap timer and advance below
    // are unchanged, and item time stays the untrimmed original.
    if item.endSec > 0 {
      playerItem.forwardPlaybackEndTime = CMTime(seconds: item.endSec, preferredTimescale: 600)
    }
    if let observer = playoutItemEndObserver {
      NotificationCenter.default.removeObserver(observer)
    }
    clearContinuousObservers()
    playoutLoadedPath = nil
    playoutItemEndObserver = NotificationCenter.default.addObserver(
      forName: .AVPlayerItemDidPlayToEndTime, object: playerItem, queue: .main
    ) { [weak self] _ in
      self?.playoutItemEnded(item)
    }
    playoutPlayer?.replaceCurrentItem(with: playerItem)
    if playoutPlaying {
      playoutPlayer?.playImmediately(atRate: playoutRate)
      playoutStarted = true
    }
    emitPlayoutEvent("chunk-start", index: item.index)
  }

  private func playoutItemEnded(_ item: PlayoutItem) {
    if item.owned {
      try? FileManager.default.removeItem(at: item.url)
    }
    playoutCurrentIndex = -1
    // Inter-sentence gap runs on a native timer so it keeps ticking when the
    // webview's JS timers are throttled in the background.
    if item.gapSec > 0 {
      playoutGapTimer = Timer.scheduledTimer(withTimeInterval: item.gapSec, repeats: false) {
        [weak self] _ in
        guard let self = self else { return }
        self.playoutGapTimer = nil
        if self.playoutPlaying {
          self.playoutAdvance()
        } else {
          self.playoutPendingAdvance = true
        }
      }
    } else if playoutPlaying {
      playoutAdvance()
    } else {
      playoutPendingAdvance = true
    }
  }

  private func abortPlayout() {
    playoutGapTimer?.invalidate()
    playoutGapTimer = nil
    if let observer = playoutItemEndObserver {
      NotificationCenter.default.removeObserver(observer)
      playoutItemEndObserver = nil
    }
    clearContinuousObservers()
    playoutPlayer?.pause()
    playoutPlayer?.replaceCurrentItem(with: nil)
    for item in playoutQueue where item.owned {
      try? FileManager.default.removeItem(at: item.url)
    }
    playoutQueue.removeAll()
    playoutNextFiles.removeAll()
    playoutEndedIndex = -1
    playoutFailedIndex = -1
    playoutUndecodable = false
    playoutCurrentIndex = -1
    playoutSessionEnded = false
    playoutPendingAdvance = false
    playoutPlaying = false
    playoutStarted = false
    playoutLoadedPath = nil
    playoutFileWindow = nil
    playoutRemoteStream = nil
  }

  private func emitPlayoutEvent(_ type: String, index: Int? = nil, positionMs: Double? = nil) {
    var data: JSObject = ["type": type, "session": playoutSession]
    if let index = index {
      data["index"] = index
    }
    if let positionMs = positionMs {
      data["positionMs"] = positionMs
    }
    trigger("playout_events", data: data)
  }

  private func displayName(for voice: AVSpeechSynthesisVoice) -> String {
    switch voice.quality {
    case .enhanced:
      return "\(voice.name) (Enhanced)"
    case .premium:
      return "\(voice.name) (Premium)"
    default:
      return voice.name
    }
  }

  private func primaryLanguage(_ language: String) -> String {
    return String(language.split(separator: "-").first ?? "")
  }

  /// A human-readable region for disambiguating duplicate voice names, e.g.
  /// "en-US" -> "United States". Falls back to the raw subtag, then the full tag.
  private func regionDescription(for language: String) -> String {
    let parts = language.split(separator: "-")
    if parts.count > 1, let regionPart = parts.last {
      let region = String(regionPart)
      return Locale.current.localizedString(forRegionCode: region) ?? region
    }
    return language
  }

  /// Loads artwork from a base64 data URI, a remote URL, or a bundled asset.
  private func loadImage(from urlString: String) -> UIImage? {
    if urlString.hasPrefix("data:image") {
      guard let commaIndex = urlString.firstIndex(of: ",") else {
        return nil
      }
      let base64 = String(urlString[urlString.index(after: commaIndex)...])
      guard let data = Data(base64Encoded: base64) else {
        return nil
      }
      return UIImage(data: data)
    } else if urlString.hasPrefix("http") {
      guard let url = URL(string: urlString), let data = try? Data(contentsOf: url) else {
        return nil
      }
      return UIImage(data: data)
    } else {
      return UIImage(named: urlString)
    }
  }

  /// AVSpeechUtterance rate runs 0...1 with ~0.5 as normal, while the JS client
  /// sends an Android-tuned `pow(userMultiplier, 2.5)` value where 1.0 is
  /// normal. Recover the multiplier and rescale onto the AVSpeechUtterance range.
  private func avRate(from jsRate: Float) -> Float {
    let userMultiplier = pow(max(jsRate, 0.0001), 1.0 / 2.5)
    let mapped = AVSpeechUtteranceDefaultSpeechRate * userMultiplier
    return min(
      max(mapped, AVSpeechUtteranceMinimumSpeechRate), AVSpeechUtteranceMaximumSpeechRate)
  }

  /// AVSpeechUtterance pitchMultiplier is clamped to [0.5, 2.0] (1.0 normal).
  private func avPitch(from jsPitch: Float) -> Float {
    return min(max(jsPitch, 0.5), 2.0)
  }
}

@_cdecl("init_plugin_native_tts")
func initPlugin() -> Plugin {
  return NativeTTSPlugin()
}
