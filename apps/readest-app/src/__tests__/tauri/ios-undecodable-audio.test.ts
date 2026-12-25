import { spawnSync } from 'child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// AVPlayer calls a file ready whose codec it can't decode, and "plays" it in
// silence (#9511). AVPlayer does the same on macOS, so UndecodableAudio.swift
// compiles and runs there; elsewhere (Linux CI) there is no swiftc and the
// suite is skipped.
const SOURCE = resolve(
  process.cwd(),
  'src-tauri/plugins/tauri-plugin-native-tts/ios/Sources/UndecodableAudio.swift',
);
const AAC = resolve(process.cwd(), 'src/__tests__/fixtures/data/audiobook/chapters-leading.m4b');

const DRIVER = `import AVFoundation
let item = AVPlayerItem(url: URL(fileURLWithPath: CommandLine.arguments[1]))
let observer = item.observe(\\.status, options: [.new]) { item, _ in
  let ready = item.status == .readyToPlay
  print("\\(ready ? "ready" : "failed") \\(UndecodableAudio.isIn(item)) \\(UndecodableAudio.isCause(of: item.error))")
  exit(0)
}
let player = AVPlayer(playerItem: item)
RunLoop.main.run(until: Date().addingTimeInterval(10))
print("timeout")
`;

const hasSwiftc =
  process.platform === 'darwin' && spawnSync('xcrun', ['--find', 'swiftc']).status === 0;

describe.skipIf(!hasSwiftc)('UndecodableAudio.swift', () => {
  let dir = '';

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'undecodable-audio-'));
    writeFileSync(join(dir, 'main.swift'), DRIVER);
    const build = spawnSync(
      'xcrun',
      ['swiftc', SOURCE, join(dir, 'main.swift'), '-o', join(dir, 'driver')],
      { encoding: 'utf8' },
    );
    if (build.status !== 0) throw new Error(build.stderr);
  }, 120_000);

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  // What AVPlayer calls the file, whether its audio can't be decoded, and
  // whether its error says so.
  const open = (name: string, bytes: Buffer) => {
    const path = join(dir, name);
    writeFileSync(path, bytes);
    return spawnSync(join(dir, 'driver'), [path], { encoding: 'utf8' }).stdout.trim();
  };

  it('finds a codec that AVPlayer calls ready and cannot decode', () => {
    const bytes = readFileSync(AAC);
    bytes.write('zz9x', bytes.indexOf('mp4a', bytes.indexOf('stsd')), 'latin1');
    expect(open('unknown-codec.m4b', bytes)).toBe('ready true false');
  }, 20_000);

  it('leaves a file alone that plays', () => {
    expect(open('aac.m4b', readFileSync(AAC))).toBe('ready false false');
  }, 20_000);

  it('knows the error of a file that is not audio', () => {
    expect(open('text.m4b', Buffer.from('not audio'.repeat(100)))).toBe('failed false true');
  }, 20_000);

  it('does not blame the file for one that is missing', () => {
    const run = spawnSync(join(dir, 'driver'), [join(dir, 'gone.m4b')], { encoding: 'utf8' });
    expect(run.stdout.trim()).toBe('failed false false');
  }, 20_000);
});
