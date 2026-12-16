/**
 * Colored buttons on e-ink (#8698).
 *
 * E-ink paints only `btn-primary`, `btn-outline`, `btn-contrast` and
 * `eink-contrast` in ink, while every button's label turns ink. The other
 * daisyUI colors kept their fill under an ink label: the update dialog's
 * yellow "DOWNLOAD & INSTALL" read light grey on yellow in dark themes.
 * They are paper with an ink rule now, and the update dialog's one action
 * is solid ink. Off e-ink, that button's label was the theme's paper, white
 * on yellow in light themes.
 *
 * Assert resolved colors in Chromium with the real stylesheet.
 */

import { act, cleanup, render } from '@testing-library/react';
import tinycolor from 'tinycolor2';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string) => s,
}));
vi.mock('@/hooks/useTranslator', () => ({
  useTranslator: () => ({ translate: async (input: string[]) => input }),
}));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: { hasUpdater: true } }),
}));
vi.mock('next/navigation', () => ({
  useSearchParams: () => ({ get: () => null }),
}));
vi.mock('next/image', () => ({ __esModule: true, default: () => null }));
vi.mock('@/components/Dialog', () => ({ default: () => null }));
vi.mock('@/components/Link', () => ({ default: () => null }));
vi.mock('@/utils/version', () => ({ getAppVersion: () => '0.12.26' }));
vi.mock('@/helpers/updater', () => ({
  getAndroidPlatformKey: () => 'android-arm64',
  setLastShownReleaseNotesVersion: vi.fn(),
}));
vi.mock('@tauri-apps/plugin-os', () => ({ type: () => 'linux', arch: () => 'x86_64' }));
vi.mock('@tauri-apps/plugin-updater', () => ({
  check: async () => ({ currentVersion: '0.12.26', version: '0.12.27' }),
  Update: class {},
}));
vi.mock('@tauri-apps/plugin-process', () => ({ relaunch: vi.fn(), exit: vi.fn() }));
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: vi.fn() }));
vi.mock('@tauri-apps/plugin-shell', () => ({ Command: { create: vi.fn() } }));
vi.mock('@/utils/transfer', () => ({ tauriDownload: vi.fn() }));
vi.mock('@/utils/bridge', () => ({
  installPackage: vi.fn(),
  verifyUpdateSignature: vi.fn(),
  installNightlyUpdate: vi.fn(),
}));

const { UpdaterContent } = await import('@/components/UpdaterWindow');
await import('@/styles/globals.css');

beforeAll(() => {
  // daisyUI eases a button's fill, so read colors without waiting on it.
  const noTransitions = document.createElement('style');
  noTransitions.textContent = '* { transition: none !important; }';
  document.head.appendChild(noTransitions);
  // The changelog isn't under test; keep it off the network.
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: true, json: async () => ({ releases: {} }) })),
  );
});
afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('data-eink');
  document.documentElement.removeAttribute('data-theme');
});

const COLORS = ['secondary', 'accent', 'info', 'success', 'warning', 'error'];
// daisyUI emits only the button colors the app uses; accent and info aren't.
const USED_COLORS = ['secondary', 'success', 'warning', 'error'];
const THEMES = ['default-light', 'default-dark'];

const setMode = (theme: string, eink: boolean) => {
  document.documentElement.setAttribute('data-theme', theme);
  if (eink) document.documentElement.setAttribute('data-eink', 'true');
};

// A theme color as the browser resolves it. Tailwind emits only the classes the
// app uses, so read the theme variables rather than `bg-info` and friends.
const resolve = (variable: string) => {
  const { container, unmount } = render(
    <div style={{ backgroundColor: `var(--color-${variable})` }} />,
  );
  const color = getComputedStyle(container.firstElementChild!).backgroundColor;
  unmount();
  return color;
};

// tinycolor can't parse oklch(), the form daisyUI's state colors compute to.
const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
const toRgb = (color: string) => {
  canvas.fillStyle = color;
  canvas.fillRect(0, 0, 1, 1);
  const [r, g, b] = canvas.getImageData(0, 0, 1, 1).data;
  return tinycolor({ r: r!, g: g!, b: b! });
};

const renderButton = (className: string, disabled = false) =>
  render(
    <button className={`btn ${className}`} disabled={disabled}>
      Label
    </button>,
  ).container.querySelector('button')!;

describe.each(THEMES)('colored buttons on e-ink in %s (#8698)', (theme) => {
  const fill = (button: Element) => getComputedStyle(button).backgroundColor;

  it.each(COLORS)('draws btn-%s as paper with an ink rule and label', (color) => {
    setMode(theme, true);
    const [paper, ink] = [resolve('base-100'), resolve('base-content')];
    const button = getComputedStyle(renderButton(`btn-${color}`));

    expect(button.backgroundColor).toBe(paper);
    expect(button.color).toBe(ink);
    expect(button.borderTopColor).toBe(ink);
    expect(button.borderTopWidth).toBe('1px');
  });

  it.each(COLORS)('draws btn-%s in solid ink with eink-contrast or btn-outline', (color) => {
    setMode(theme, true);
    const [paper, ink] = [resolve('base-100'), resolve('base-content')];

    for (const button of [
      renderButton(`btn-${color} eink-contrast`),
      renderButton(`btn-${color} btn-outline`),
    ]) {
      expect(fill(button)).toBe(ink);
      expect(getComputedStyle(button).color).toBe(paper);
    }
  });

  it.each(COLORS)('keeps the disabled look of btn-%s', (color) => {
    setMode(theme, true);
    const disabled = fill(renderButton('btn-disabled'));

    expect(fill(renderButton(`btn-${color}`, true))).toBe(disabled);
    expect(fill(renderButton(`btn-${color} btn-disabled`))).toBe(disabled);
  });

  it('leaves btn-primary in ink and btn-neutral in its color', () => {
    setMode(theme, true);

    expect(fill(renderButton('btn-primary'))).toBe(resolve('base-content'));
    expect(fill(renderButton('btn-neutral'))).toBe(resolve('neutral'));
  });

  it.each(USED_COLORS)('keeps btn-%s in its color off e-ink', (color) => {
    setMode(theme, false);

    expect(fill(renderButton(`btn-${color}`))).toBe(resolve(color));
  });
});

describe.each([
  ['default-light', false],
  ['default-dark', false],
  ['default-light', true],
  ['default-dark', true],
] as const)('the update dialog in %s (e-ink: %s)', (theme, eink) => {
  it('has a readable DOWNLOAD & INSTALL button', async () => {
    setMode(theme, eink);
    await act(async () => {
      render(<UpdaterContent latestVersion='0.12.27' />);
    });
    const button = [...document.querySelectorAll('button')].find(
      (b) => b.textContent === 'DOWNLOAD & INSTALL',
    )!;
    // Enabled: the update was found.
    expect(button.className).not.toContain('btn-disabled');
    const { backgroundColor, color } = getComputedStyle(button);

    expect(tinycolor.readability(toRgb(backgroundColor), toRgb(color))).toBeGreaterThanOrEqual(4.5);
    if (eink) expect(backgroundColor).toBe(resolve('base-content'));
  });
});
