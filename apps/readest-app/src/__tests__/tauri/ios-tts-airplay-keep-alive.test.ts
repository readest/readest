// @vitest-environment node
import { spawnSync } from 'child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Over AirPlay iOS streams one of an app's AVPlayers. Read Aloud's silent player
// was one, so the speaker got the silence instead of the voice (#9574). The code
// sits in the plugin class, which needs iOS, so this builds it, as it is in the
// file, around stand-ins for the iOS players. Where there is no swiftc (Linux CI)
// the suite is skipped.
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

// Runs the steps given as arguments and prints, after each one, which players
// are playing, and how often the silent one was started.
const driver = (swift: string) => `
import Foundation

var starts = 0
class AVPlayer {
  static var playing = 0
  var allowsExternalPlayback = true
  var rate: Float = 0 { didSet { AVPlayer.playing += (rate != 0 ? 1 : 0) - (oldValue != 0 ? 1 : 0) } }
  func play() { rate = 1; starts += 1 }
  func pause() { rate = 0 }
}
final class AVQueuePlayer: AVPlayer {}
final class AVPlayerItem { init(url: URL) {} }
final class AVPlayerLooper {
  init(player: AVQueuePlayer, templateItem: AVPlayerItem) {}
  func disableLooping() {}
}
enum AVFileType { case wav; var rawValue: String { "wav" } }
final class AVAudioPlayer {
  static var playing = 0
  var numberOfLoops = 0
  var isPlaying = false { didSet { AVAudioPlayer.playing += (isPlaying ? 1 : 0) - (oldValue ? 1 : 0) } }
  init(data: Data, fileTypeHint: String?) throws {}
  @discardableResult func prepareToPlay() -> Bool { true }
  // A player that doesn't loop goes quiet after a second.
  @discardableResult func play() -> Bool { isPlaying = numberOfLoops == -1; starts += 1; return true }
  func pause() { isPlaying = false }
  func stop() { isPlaying = false }
}
struct Log { func log(_: String) {} ; func error(_: String) {} }
let keepAliveLog = Log()

final class Plugin {
  var reclaimed = false
  func reassertAudioSessionIfNeeded() -> Bool { reclaimed }

  ${slice(swift, 'private var keepAlivePlayer', '// Publishes to the MPNowPlayingSession')}
  ${slice(swift, '// MARK: - Silent keep-alive', 'private func addRemoteTarget(')}

  func run(_ step: String) {
    switch step {
    case "start": startKeepAlive()
    case "playing": setKeepAlivePlaying(true)
    case "paused": setKeepAlivePlaying(false)
    case "reclaimed": reclaimed = true; setKeepAlivePlaying(true); reclaimed = false
    case "stop": stopKeepAlive()
    default: fatalError("unknown step \\(step)")
    }
  }
}

let plugin = Plugin()
for step in CommandLine.arguments.dropFirst() {
  plugin.run(step)
  print("AVPlayer \\(AVPlayer.playing), AVAudioPlayer \\(AVAudioPlayer.playing), starts \\(starts)")
}
`;

const hasSwiftc =
  process.platform === 'darwin' && spawnSync('xcrun', ['--find', 'swiftc']).status === 0;

let dir: string;
let binary: string;

const run = (...steps: string[]) => {
  const result = spawnSync(binary, steps, { encoding: 'utf-8' });
  if (result.status !== 0) throw new Error(result.stderr);
  return result.stdout.trim().split('\n');
};

describe.skipIf(!hasSwiftc)('the silent player next to the Read Aloud voice', () => {
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'tts-airplay-'));
    const main = join(dir, 'main.swift');
    writeFileSync(main, driver(readFileSync(SOURCE, 'utf-8')));
    binary = join(dir, 'tts-airplay');
    const build = spawnSync('xcrun', ['swiftc', '-o', binary, main], { encoding: 'utf-8' });
    if (build.status !== 0) throw new Error(build.stderr);
  }, 180_000);

  afterAll(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it('is not an AVPlayer, which would take the AirPlay stream from the voice', () => {
    expect(run('start')).toEqual(['AVPlayer 0, AVAudioPlayer 1, starts 1']);
  });

  it('pauses and resumes with the voice, and ends with the session', () => {
    expect(run('start', 'playing', 'paused', 'playing', 'stop')).toEqual([
      'AVPlayer 0, AVAudioPlayer 1, starts 1',
      'AVPlayer 0, AVAudioPlayer 1, starts 1',
      'AVPlayer 0, AVAudioPlayer 0, starts 1',
      'AVPlayer 0, AVAudioPlayer 1, starts 2',
      'AVPlayer 0, AVAudioPlayer 0, starts 2',
    ]);
  });

  it('starts anew once the audio session is won back from WebKit', () => {
    expect(run('start', 'reclaimed')).toEqual([
      'AVPlayer 0, AVAudioPlayer 1, starts 1',
      'AVPlayer 0, AVAudioPlayer 1, starts 2',
    ]);
  });
});
