// @vitest-environment node
import { spawnSync } from 'child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// iPhone Duo has two displays, and UIScreen.main is the cover display even
// while the app is on the inner one (#8987). ScreenBrightness.swift has no
// UIKit in it, so this builds it with the host's swiftc and runs it on two
// stand-in displays. Where there is no swiftc (Linux CI) the suite is skipped.
const SOURCE = resolve(
  process.cwd(),
  'src-tauri/plugins/tauri-plugin-native-bridge/ios/Sources/ScreenBrightness.swift',
);

// Runs the steps given as arguments and prints "<cover> <inner> <value read>".
const DRIVER = `
import CoreGraphics

final class Display: BrightnessDisplay {
  var brightness: CGFloat
  init(_ brightness: CGFloat) { self.brightness = brightness }
}
let cover = Display(0.4)
let inner = Display(0.6)
var current = cover
let screen = ScreenBrightness(current: { current })
for step in CommandLine.arguments.dropFirst() {
  let parts = step.split(separator: "=")
  let number = parts.count > 1 ? CGFloat(Double(parts[1])!) : 0
  switch parts[0] {
  case "unfold": current = inner
  case "fold": current = cover
  case "override": screen.override(number)
  case "persist": screen.persist(number)
  case "release": screen.release()
  case "resign": screen.resignActive()
  case "activate": screen.becomeActive()
  case "moved": screen.displayChanged()
  case "system": current.brightness = number
  default: fatalError("unknown step \\(step)")
  }
}
print(cover.brightness, inner.brightness, screen.value)
`;

const hasSwiftc =
  process.platform === 'darwin' && spawnSync('xcrun', ['--find', 'swiftc']).status === 0;

let dir: string;
let binary: string;

const run = (...steps: string[]) => {
  const result = spawnSync(binary, steps, { encoding: 'utf-8' });
  if (result.status !== 0) throw new Error(result.stderr);
  const [cover, inner, value] = result.stdout.trim().split(' ').map(Number);
  return { cover, inner, value };
};

describe.skipIf(!hasSwiftc)('ScreenBrightness.swift', () => {
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'screen-brightness-'));
    const driver = join(dir, 'main.swift');
    writeFileSync(driver, DRIVER);
    binary = join(dir, 'screen-brightness');
    const build = spawnSync('xcrun', ['swiftc', '-o', binary, SOURCE, driver], {
      encoding: 'utf-8',
    });
    if (build.status !== 0) throw new Error(build.stderr);
  }, 180_000);

  afterAll(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it('sets and reads the display the app is on', () => {
    expect(run('unfold', 'override=0.2')).toEqual({ cover: 0.4, inner: 0.2, value: 0.2 });
    expect(run('unfold', 'persist=0.2')).toEqual({ cover: 0.4, inner: 0.2, value: 0.2 });
    expect(run('unfold')).toEqual({ cover: 0.4, inner: 0.6, value: 0.6 });
  });

  it('gives the system brightness back to the display it was taken from', () => {
    expect(run('unfold', 'override=0.2', 'release')).toMatchObject({ cover: 0.4, inner: 0.6 });
    expect(run('unfold', 'override=0.2', 'resign')).toMatchObject({ cover: 0.4, inner: 0.6 });
    expect(run('unfold', 'override=0.2', 'fold', 'release')).toMatchObject({
      cover: 0.4,
      inner: 0.6,
    });
    expect(run('override=0.2', 'unfold', 'persist=0.7')).toMatchObject({ cover: 0.4, inner: 0.7 });
  });

  it('takes the brightness along when a fold moves the app', () => {
    expect(run('override=0.2', 'unfold', 'moved')).toEqual({ cover: 0.4, inner: 0.2, value: 0.2 });
    expect(run('override=0.2', 'unfold', 'moved', 'fold', 'moved')).toEqual({
      cover: 0.2,
      inner: 0.6,
      value: 0.2,
    });
    // No override to take along.
    expect(run('unfold', 'moved').inner).toBe(0.6);
    expect(run('override=0.2', 'release', 'unfold', 'moved').inner).toBe(0.6);
    expect(run('persist=0.7', 'unfold', 'moved').inner).toBe(0.6);
    // Moved while inactive: applied, and handed back, once active again.
    expect(run('override=0.2', 'resign', 'unfold', 'moved').inner).toBe(0.6);
    expect(run('override=0.2', 'resign', 'unfold', 'moved', 'activate').inner).toBe(0.2);
    expect(run('override=0.2', 'resign', 'unfold', 'moved', 'activate', 'release').inner).toBe(0.6);
  });

  it('works as before on one display', () => {
    expect(run('override=0.2')).toEqual({ cover: 0.2, inner: 0.6, value: 0.2 });
    expect(run('override=0.2', 'override=0.3', 'release').cover).toBe(0.4);
    expect(run('override=0.2', 'resign').cover).toBe(0.4);
    // Control Center changed the system value while the app was inactive.
    expect(run('override=0.2', 'resign', 'system=0.9', 'activate').cover).toBe(0.2);
    expect(run('override=0.2', 'resign', 'system=0.9', 'activate', 'release').cover).toBe(0.9);
    // A persisted value is the system brightness: never handed back (#6374).
    expect(run('override=0.2', 'persist=0.7', 'resign', 'activate', 'release').cover).toBe(0.7);
  });
});
