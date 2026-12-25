// @vitest-environment node
import { spawnSync } from 'child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// A pause, a toggle or an interruption right after Read Aloud claimed the audio
// session was dropped, and the voice read on (#9413). The handlers sit in the
// plugin class, which needs iOS, so this builds them, as they are in the file,
// around stand-ins for the iOS types. Where there is no swiftc (Linux CI) the
// suite is skipped.
const SOURCE = resolve(
  process.cwd(),
  'src-tauri/plugins/tauri-plugin-native-tts/ios/Sources/NativeTTSPlugin.swift',
);

const slice = (swift: string, from: string, to: string) => {
  const start = swift.indexOf(from);
  const end = swift.indexOf(to, start);
  if (start < 0 || end < 0) throw new Error(`NativeTTSPlugin.swift: no "${from}" … "${to}"`);
  return swift.slice(start, end);
};

// Starts a media session with a voice playing, runs the steps given as
// arguments and prints the events the page got.
const driver = (swift: string) => `
import CoreMedia
import Foundation

struct Name { let rawValue = "" ; static let playback = Name(), spokenAudio = Name() }
func != (a: Name, b: Name) -> Bool { false }
struct CategoryOptions: OptionSet { let rawValue: UInt }
final class AVAudioSession {
  enum InterruptionType: UInt { case ended = 0, began = 1 }
  struct InterruptionOptions: OptionSet {
    let rawValue: UInt
    static let shouldResume = InterruptionOptions(rawValue: 1)
  }
  enum RouteChangeReason: UInt { case oldDeviceUnavailable = 2 }
  static let interruptionNotification = Notification.Name("interruption")
  static let routeChangeNotification = Notification.Name("route")
  static let shared = AVAudioSession()
  static func sharedInstance() -> AVAudioSession { shared }
  let category = Name(), mode = Name(), categoryOptions = CategoryOptions()
  func setCategory(_: Name, mode: Name, options: CategoryOptions) throws {}
  func setActive(_: Bool) throws {}
}
let AVAudioSessionInterruptionTypeKey = "type"
let AVAudioSessionInterruptionOptionKey = "option"
let AVAudioSessionRouteChangeReasonKey = "reason"

final class UIApplication {
  static let shared = UIApplication()
  func beginReceivingRemoteControlEvents() {}
}
class MPRemoteCommandEvent {}
final class MPChangePlaybackPositionCommandEvent: MPRemoteCommandEvent { let positionTime = 0.0 }
enum MPRemoteCommandHandlerStatus { case success, commandFailed }
final class MPRemoteCommand {
  var isEnabled = false
  var preferredIntervals: [NSNumber] = []
  var handler: ((MPRemoteCommandEvent) -> MPRemoteCommandHandlerStatus)?
}
final class MPRemoteCommandCenter {
  let playCommand = MPRemoteCommand(), pauseCommand = MPRemoteCommand()
  let togglePlayPauseCommand = MPRemoteCommand()
  let nextTrackCommand = MPRemoteCommand(), previousTrackCommand = MPRemoteCommand()
  let changePlaybackPositionCommand = MPRemoteCommand()
  let skipBackwardCommand = MPRemoteCommand(), skipForwardCommand = MPRemoteCommand()
}
struct Log { func log(_: String) {} ; func error(_: String) {} }
let keepAliveLog = Log()
struct Cold { let isPlaying = false }
struct Synthesizer { let isSpeaking = false ; func stopSpeaking(at: Boundary) {} }
enum Boundary { case immediate }
final class Player {
  let currentItem: Int? = 0
  var rate: Float = 0
  func pause() {}
  func currentTime() -> CMTime { .zero }
}

final class Plugin {
  var events: [String] = []
  let center = MPRemoteCommandCenter()
  var webViewPlaying = true, playoutPlaying = false, playoutStarted = false
  var coldReadAloud: Cold?
  let synthesizer = Synthesizer()
  var playoutPlayer: Player?
  var playoutCurrentIndex = -1, playoutRate: Float = 1
  var mediaSessionActive = false
  var skipBackwardSec = 15.0, skipForwardSec = 15.0
  func activeCommandCenter() -> MPRemoteCommandCenter { center }
  func startKeepAlive() {}
  func setKeepAlivePlaying(_: Bool) {}
  func emitPlayoutEvent(_: String, index: Int, positionMs: Double) {}
  func publishPlaybackState(playing: Bool, position: Double?, duration: Double?) {}
  // The page reports a pause at once, but a play only once the voice is back.
  func triggerMediaSession(_ event: String, data: [String: Double] = [:]) {
    events.append(event)
    if event == "media-session-pause" { webViewPlaying = false }
  }
  func addRemoteTarget(
    _ command: MPRemoteCommand,
    handler: @escaping (MPRemoteCommandEvent) -> MPRemoteCommandHandlerStatus
  ) { command.handler = handler }
  func start() { activateRemoteCommands() }

  ${slice(swift, 'private var audioSessionObservers', '// Silent in-process keep-alive.')}
  ${slice(swift, 'private func claimAudioSession()', '// Single surface (see activeInfoCenter)')}
}

let plugin = Plugin()
plugin.start()
func interruption(_ info: [String: UInt]) {
  NotificationCenter.default.post(
    name: AVAudioSession.interruptionNotification, object: AVAudioSession.shared, userInfo: info)
}
for step in CommandLine.arguments.dropFirst() {
  switch step {
  case "pause": _ = plugin.center.pauseCommand.handler!(MPRemoteCommandEvent())
  case "toggle": _ = plugin.center.togglePlayPauseCommand.handler!(MPRemoteCommandEvent())
  case "interrupt": interruption(["type": 1])
  case "interruption-over": interruption(["type": 0, "option": 1])
  default: fatalError("unknown step \\(step)")
  }
}
print(plugin.events.joined(separator: " "))
`;

const hasSwiftc =
  process.platform === 'darwin' && spawnSync('xcrun', ['--find', 'swiftc']).status === 0;

let dir: string;
let binary: string;

const run = (...steps: string[]) => {
  const result = spawnSync(binary, steps, { encoding: 'utf-8' });
  if (result.status !== 0) throw new Error(result.stderr);
  return result.stdout.trim().split(' ').filter(Boolean);
};

describe.skipIf(!hasSwiftc)('a pause right after Read Aloud claims the audio session', () => {
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'tts-remote-pause-'));
    const main = join(dir, 'main.swift');
    writeFileSync(main, driver(readFileSync(SOURCE, 'utf-8')));
    binary = join(dir, 'tts-remote-pause');
    const build = spawnSync('xcrun', ['swiftc', '-o', binary, main], { encoding: 'utf-8' });
    if (build.status !== 0) throw new Error(build.stderr);
  }, 180_000);

  afterAll(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it('pauses from the lock screen as the voice starts', () => {
    expect(run('pause')).toEqual(['media-session-pause']);
  });

  it('toggles from a headset as the voice starts', () => {
    expect(run('toggle')).toEqual(['media-session-toggle']);
  });

  it('pauses for an interruption as the voice starts, and resumes after it', () => {
    expect(run('interrupt', 'interruption-over')).toEqual([
      'media-session-pause',
      'media-session-play',
    ]);
  });

  it('resumes after a second interruption that began as the voice was coming back', () => {
    expect(run('interrupt', 'interruption-over', 'interrupt', 'interruption-over')).toEqual([
      'media-session-pause',
      'media-session-play',
      'media-session-pause',
      'media-session-play',
    ]);
  });

  it('pauses from the lock screen as the voice resumes after an interruption', () => {
    expect(run('interrupt', 'interruption-over', 'pause').slice(-1)).toEqual([
      'media-session-pause',
    ]);
  });
});
