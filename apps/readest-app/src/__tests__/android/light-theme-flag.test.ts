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
const themes = new DOMParser().parseFromString(
  readFileSync(
    resolve(process.cwd(), 'src-tauri/gen/android/app/src/main/res/values/themes.xml'),
    'utf8',
  ),
  'application/xml',
);

const style = (name: string) => themes.querySelector(`style[name="${name}"]`);
const lightFlag = (name: string) =>
  style(name)?.querySelector('item[name="android:isLightTheme"]')?.textContent;

describe('Android day theme', () => {
  it('declares itself light instead of inheriting the flag from the platform', () => {
    expect(lightFlag('Theme.readest')).toBe('true');
  });

  it('is what the e-ink launch theme inherits, without overriding the flag', () => {
    expect(style('Theme.readest.Eink')?.getAttribute('parent')).toBe('Theme.readest');
    expect(lightFlag('Theme.readest.Eink')).toBeUndefined();
  });
});
