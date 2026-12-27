// @vitest-environment node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * #9661: the deb and rpm packages use our own desktop entry template, because
 * the CEF bundler's default has no field code on its Exec line. The template
 * replaces that default whole, so it has to keep the default's other keys.
 */

const read = (path: string) => readFileSync(resolve(process.cwd(), 'src-tauri', path), 'utf-8');
const { linux } = (
  JSON.parse(read('tauri.conf.json')) as {
    bundle: { linux: Record<'deb' | 'rpm', { desktopTemplate: string }> };
  }
).bundle;

describe.each(['deb', 'rpm'] as const)('%s desktop entry', (target) => {
  const entry = read(linux[target].desktopTemplate).split('\n');

  it('takes the files and links it is opened with', () => {
    expect(entry).toContain('Exec={{exec}} %U');
  });

  it('names the window class, so the desktop shows the window under the app icon', () => {
    expect(entry).toContain('StartupWMClass={{exec}}');
  });
});
