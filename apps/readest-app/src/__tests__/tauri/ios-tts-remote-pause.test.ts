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

// The skips iOS has an icon with a number for. Any other is drawn as a bare
// arrow with − or +, and 0 greys the button out.
const IOS_NUMBERED_SKIPS = [5, 10, 15, 30, 45, 60, 75, 90];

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
struct Cold { var isPlaying = false }
struct Synthesizer { let isSpeaking = false, isPaused = false ; func stopSpeaking(at: Boundary) {} }
enum Boundary { case immediate }
final class Player {
  let currentItem: Int? = 0
  var rate: Float = 0
  func pause() { rate = 0 }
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
  var isPageAsleep = false
  func activeCommandCenter() -> MPRemoteCommandCenter { center }
  func startKeepAlive() {}
  func setKeepAlivePlaying(_: Bool) {}
  func emitPlayoutEvent(_ type: String, index: Int, positionMs: Double) {
    events.append("playout-\\(type)")
  }
  func publishPlaybackState(playing: Bool, position: Double?, duration: Double?) {}
  // The page reports a pause at once, but a play only once the voice is back.
  // Asleep under the screen lock it does neither.
  func triggerMediaSession(_ event: String, data: [String: Double] = [:]) {
    events.append(event)
    if event == "media-session-pause" && !isPageAsleep {
      webViewPlaying = false
      playoutStarted = false
    }
  }
  func addRemoteTarget(
    _ command: MPRemoteCommand,
    handler: @escaping (MPRemoteCommandEvent) -> MPRemoteCommandHandlerStatus
  ) { command.handler = handler }
  func start() { activateRemoteCommands() }

  ${slice(swift, 'private static let defaultSkipSec', '// Audio-session interruption + route-change')}
  ${slice(swift, 'private var audioSessionObservers', '// Silent in-process keep-alive.')}
  ${slice(swift, 'private func claimAudioSession()', '// Single surface (see activeInfoCenter)')}
}

typealias NativeTTSPlugin = Plugin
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
  case "play-file":
    plugin.playoutPlayer = Player()
    plugin.playoutPlayer!.rate = 1
    plugin.playoutCurrentIndex = 0
    plugin.playoutPlaying = true
    plugin.playoutStarted = true
  case "play-carplay": plugin.coldReadAloud = Cold(isPlaying: true)
  case "sleep": plugin.isPageAsleep = true
  case "interrupt":
    plugin.playoutPlayer?.pause()
    interruption(["type": 1])
  case "interruption-over": interruption(["type": 0, "option": 1])
  case "interruption-over-for-good": interruption(["type": 0])
  case "unplug":
    NotificationCenter.default.post(
      name: AVAudioSession.routeChangeNotification, object: AVAudioSession.shared,
      userInfo: ["reason": UInt(2)])
  case "is-playing": plugin.events.append((plugin.playoutPlayer?.rate ?? 0) == 0 ? "silent" : "playing")
  case "skip-seconds":
    for command in [plugin.center.skipBackwardCommand, plugin.center.skipForwardCommand] {
      plugin.events.append("\\(command.preferredIntervals[0])")
    }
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

describe.skipIf(!hasSwiftc)('iOS media controls as Read Aloud claims the audio session', () => {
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

  // Under the screen lock the page sleeps and never gets to pause (#10104).
  describe('with the page asleep', () => {
    it('plays on after an interruption that asks to resume', () => {
      expect(run('play-file', 'sleep', 'interrupt', 'interruption-over', 'is-playing')).toEqual([
        'media-session-pause',
        'media-session-play',
        'playing',
      ]);
    });

    it('stays silent after a second one, when the first ended without resuming', () => {
      const first = ['play-file', 'sleep', 'interrupt', 'interruption-over-for-good'];
      const events = run(...first, 'interrupt', 'interruption-over', 'is-playing');
      expect(events).not.toContain('media-session-play');
      expect(events.at(-1)).toBe('silent');
    });

    it('tells the page where the sound stopped, as when the headphones are lost', () => {
      expect(run('play-file', 'sleep', 'interrupt', 'interruption-over-for-good')).toEqual([
        'media-session-pause',
        'playout-paused',
        'media-session-pause',
      ]);
    });

    it('stops when the headphones are unplugged, and stays silent after an interruption', () => {
      expect(run('play-file', 'sleep', 'unplug')).toEqual([
        'playout-paused',
        'media-session-pause',
      ]);
      const events = run('play-file', 'sleep', 'unplug', 'interrupt', 'interruption-over');
      expect(events).not.toContain('media-session-play');
    });

    it('leaves what was started again during the interruption alone', () => {
      const events = run(
        ...['play-file', 'sleep', 'interrupt', 'play-file'],
        ...['interruption-over-for-good', 'is-playing'],
      );
      expect(events).toEqual(['media-session-pause', 'playing']);
    });

    it("leaves CarPlay's own reader alone, which has a voice of its own", () => {
      const events = run('interrupt', 'play-carplay', 'interruption-over-for-good');
      expect(events).toEqual(['media-session-pause']);
    });
  });

  // The buttons step a sentence until an audiobook sends its own seconds (#9369).
  it('shows no number of seconds on the skip buttons', () => {
    const seconds = run('skip-seconds').map(Number);
    expect(seconds).toHaveLength(2);
    for (const sec of seconds) {
      expect(sec).toBeGreaterThan(0);
      expect(IOS_NUMBERED_SKIPS).not.toContain(sec);
    }
  });
});
