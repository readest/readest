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

  it('ships the monochrome book vector in pure black on white', () => {
    expect(existsSync(drawingPath)).toBe(true);
    const [backing, ...ink] = parseXml(drawingPath).getElementsByTagName('path');
    expect(backing!.getAttribute('android:fillColor'), 'backing behind the ink').toBe('#FFFFFF');
    expect(ink.length).toBeGreaterThan(0);
    for (const path of ink) {
      expect(path.getAttribute('android:fillColor')).toBe('#000000');
      expect(path.getAttribute('android:strokeColor')).toBe('#000000');
      expect(path.getAttribute('android:fillType')).toBe('evenOdd');
    }
  });

  // On a dark launcher that adds no plate, black lines alone disappear.
  it('backs the pages and the ribbon with white', () => {
    const backing = parseXml(drawingPath).getElementsByTagName('path')[0]!;
    const data = backing.getAttribute('android:pathData')!;
    expect(data, 'a polygon of absolute points').toMatch(/^M[\d ,]+(L[\d ,]+)+Z$/);
    const points = [...data.matchAll(/(\d+),(\d+)/g)].map(([, x, y]) => [Number(x), Number(y)]);
    const covers = (x: number, y: number) =>
      points.filter(([x1, y1], i) => {
        const [x2, y2] = points.at(i - 1)!;
        return y1! > y !== y2! > y && x < ((x2! - x1!) * (y - y1!)) / (y2! - y1!) + x1!;
      }).length %
        2 ===
      1;
    expect(covers(325, 450), 'left page').toBe(true);
    expect(covers(670, 450), 'turning page').toBe(true);
    expect(covers(655, 820), 'ribbon').toBe(true);
    expect(covers(512, 100), 'above the book').toBe(false);
  });

  // Launchers that frame app icons (BOOX) draw the vector edge to edge.
  it('leaves an even margin around the book', () => {
    const root = parseXml(drawingPath).documentElement;
    const num = (el: Element, name: string, fallback = 0) =>
      Number(el.getAttribute(`android:${name}`) ?? fallback);
    const size = num(root, 'viewportWidth');
    const spans = { X: [] as number[], Y: [] as number[] };
    for (const path of root.getElementsByTagName('path')) {
      const place = (value: number, axis: 'X' | 'Y') => {
        const group = path.parentElement!;
        const pivot = num(group, `pivot${axis}`);
        const scale = num(group, `scale${axis}`, 1);
        const half = (num(path, 'strokeWidth') / 2) * scale;
        const at = (value - pivot) * scale + pivot + num(group, `translate${axis}`);
        spans[axis].push(at - half, at + half);
      };
      for (const [, command, args] of path
        .getAttribute('android:pathData')!
        .matchAll(/([A-Za-z])([^A-Za-z]*)/g)) {
        expect('MLCHVZ').toContain(command);
        (args!.match(/-?[\d.]+/g) ?? []).map(Number).forEach((value, i) => {
          place(value, command === 'V' || (command !== 'H' && i % 2 === 1) ? 'Y' : 'X');
        });
      }
    }
    for (const axis of ['X', 'Y'] as const) {
      const before = Math.min(...spans[axis]) / size;
      const after = 1 - Math.max(...spans[axis]) / size;
      expect(Math.min(before, after), `smallest ${axis} margin`).toBeGreaterThan(0.1);
      expect(Math.abs(before - after), `${axis} margin difference`).toBeLessThan(0.02);
    }
  });
});
