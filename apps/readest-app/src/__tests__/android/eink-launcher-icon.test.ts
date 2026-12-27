// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'fs';
import { resolve } from 'path';

/**
 * E-ink Android devices switch the launcher entry to `.LauncherEink` at runtime
 * (MainActivity.syncEinkLauncherAlias), which points at the monochrome book
 * vector. `src-tauri/gen` is ignored by git, so the new drawable has to be
 * force-added or the alias cannot resolve at build time.
 */

const appRoot = process.cwd();
const manifestPath = resolve(appRoot, 'src-tauri/gen/android/app/src/main/AndroidManifest.xml');
const resRoot = resolve(appRoot, 'src-tauri/gen/android/app/src/main/res');
const drawingPath = resolve(resRoot, 'drawable-hdpi/splash_icon_eink.xml');
const parseXml = (path: string) =>
  new DOMParser().parseFromString(readFileSync(path, 'utf8'), 'application/xml');

const findComponent = (doc: Document, tag: string, name: string) =>
  [...doc.getElementsByTagName(tag)].find((el) => el.getAttribute('android:name') === name);

const hasLauncherFilter = (component: Element) =>
  [...component.getElementsByTagName('intent-filter')].some((filter) => {
    const actions = [...filter.getElementsByTagName('action')].map((el) =>
      el.getAttribute('android:name'),
    );
    const categories = [...filter.getElementsByTagName('category')].map((el) =>
      el.getAttribute('android:name'),
    );
    return (
      actions.includes('android.intent.action.MAIN') &&
      categories.includes('android.intent.category.LAUNCHER') &&
      categories.includes('android.intent.category.LEANBACK_LAUNCHER')
    );
  });

describe('Android e-ink monochrome launcher icon', () => {
  it('moves the launcher intent filter from MainActivity to two aliases', () => {
    const manifest = parseXml(manifestPath);
    const mainActivity = findComponent(manifest, 'activity', '.MainActivity');
    expect(mainActivity, 'MainActivity declaration').toBeDefined();
    expect(hasLauncherFilter(mainActivity!)).toBe(false);
    const mainCategories = [...mainActivity!.getElementsByTagName('category')].map((category) =>
      category.getAttribute('android:name'),
    );
    expect(mainCategories).not.toContain('android.intent.category.LAUNCHER');
    expect(mainCategories).not.toContain('android.intent.category.LEANBACK_LAUNCHER');

    const defaultAlias = findComponent(manifest, 'activity-alias', '.LauncherDefault');
    expect(defaultAlias, 'LauncherDefault alias').toBeDefined();
    expect(defaultAlias!.getAttribute('android:enabled')).toBe('true');
    expect(defaultAlias!.getAttribute('android:targetActivity')).toBe('.MainActivity');
    expect(hasLauncherFilter(defaultAlias!)).toBe(true);

    const einkAlias = findComponent(manifest, 'activity-alias', '.LauncherEink');
    expect(einkAlias, 'LauncherEink alias').toBeDefined();
    expect(einkAlias!.getAttribute('android:enabled')).toBe('false');
    expect(einkAlias!.getAttribute('android:icon')).toBe('@drawable/splash_icon_eink');
    expect(einkAlias!.getAttribute('android:roundIcon')).toBe('@drawable/splash_icon_eink');
    expect(einkAlias!.getAttribute('android:targetActivity')).toBe('.MainActivity');
    expect(hasLauncherFilter(einkAlias!)).toBe(true);
  });

  it('reuses the thick drawing of #9398 on low-resolution screens', () => {
    const drawing = parseXml(resolve(resRoot, 'drawable-tvdpi/splash_icon_eink.xml'));
    expect(drawing.documentElement.getAttribute('android:drawable')).toBe(
      '@mipmap/ic_launcher_foreground',
    );
    // drawable/ counts as 160 dpi, so ~300 dpi screens would prefer the tvdpi one.
    expect(existsSync(resolve(resRoot, 'drawable/splash_icon_eink.xml'))).toBe(false);
  });

  it('ships the monochrome book vector in the e-ink neutral black', () => {
    expect(existsSync(drawingPath)).toBe(true);
    const drawing = parseXml(drawingPath);
    const colors = [...drawing.getElementsByTagName('path')].flatMap((path) =>
      ['android:fillColor', 'android:strokeColor'].flatMap((name) => {
        const value = path.getAttribute(name);
        return value ? [value] : [];
      }),
    );
    expect(colors.length).toBeGreaterThan(0);
    expect(new Set(colors)).toEqual(new Set(['#171717', '#FFFFFF']));
  });
});
