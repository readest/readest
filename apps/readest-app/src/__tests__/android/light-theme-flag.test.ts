// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

/**
 * WebView answers `prefers-color-scheme` from the activity theme's
 * `android:isLightTheme`, not from the system's night mode. The day theme only
 * inherits that flag from the platform's Theme.Material.Light, and the Xteink S4
 * (Android 11) ships an empty one that falls through to the dark
 * Theme.Material. Readest then opened dark there with night mode off.
 */
const styles = readFileSync(
  resolve(process.cwd(), 'src-tauri/gen/android/app/src/main/res/values/themes.xml'),
  'utf8',
).replace(/<!--[\s\S]*?-->/g, '');

const itemsOf = (name: string): Record<string, string> => {
  const body = styles.match(new RegExp(`<style name="${name}"[^>]*>([\\s\\S]*?)</style>`))?.[1];
  expect(body, `style ${name}`).toBeDefined();
  return Object.fromEntries(
    [...body!.matchAll(/<item name="([^"]+)"[^>]*>([^<]*)<\/item>/g)].map((m) => [m[1], m[2]]),
  );
};

describe('Android day theme', () => {
  it('declares itself light instead of inheriting the flag from the platform', () => {
    expect(itemsOf('Theme.readest')['android:isLightTheme']).toBe('true');
  });

  it('is what the e-ink launch theme inherits, without overriding the flag', () => {
    expect(styles).toMatch(/<style name="Theme\.readest\.Eink" parent="Theme\.readest">/);
    expect(itemsOf('Theme.readest.Eink')).not.toHaveProperty('android:isLightTheme');
  });
});
