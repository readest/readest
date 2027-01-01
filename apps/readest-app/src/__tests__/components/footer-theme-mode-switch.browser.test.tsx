/**
 * The Theme Mode switch in the phone footer's Color panel. The panel is base-200,
 * the switch's own track color in Settings, and on e-ink `[data-eink='true'] button`
 * forces every icon to the current base-content, whatever is behind it.
 *
 * Assert resolved colors with the real stylesheet, not class strings: the
 * defect is which rule wins the cascade.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import tinycolor from 'tinycolor2';

import { ColorPanel } from '@/app/reader/components/footerbar/ColorPanel';

await import('@/styles/globals.css');

const theme = vi.hoisted(() => ({
  themeMode: 'light',
  themeColor: 'default',
  isDarkMode: false,
  setThemeMode: () => {},
  setThemeColor: () => {},
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string) => s,
}));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: null }),
}));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({
    settings: { screenBrightness: -1, globalReadSettings: { customThemes: [] } },
  }),
}));
vi.mock('@/store/deviceStore', () => ({
  useDeviceControlStore: () => ({
    getScreenBrightness: async () => -1,
    setScreenBrightness: async () => {},
  }),
}));
vi.mock('@/store/themeStore', () => ({
  useThemeStore: () => theme,
}));

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('data-eink');
  document.documentElement.removeAttribute('data-theme');
});

const show = (mode: 'light' | 'dark', eink: boolean) => {
  theme.themeMode = mode;
  theme.isDarkMode = mode === 'dark';
  document.documentElement.setAttribute('data-theme', `default-${mode}`);
  if (eink) document.documentElement.setAttribute('data-eink', 'true');
  const { container } = render(
    <ColorPanel bookKey='book-1' actionTab='color' bottomOffset='0px' forceMobileLayout />,
  );
  const track = container.querySelector<HTMLElement>('[role="radiogroup"]')!;
  return { track, panel: container.firstElementChild! };
};

/** The first color painted behind an element, itself included. */
const backgroundOf = (element: Element): string => {
  const { backgroundColor } = getComputedStyle(element);
  return tinycolor(backgroundColor).getAlpha() > 0
    ? backgroundColor
    : backgroundOf(element.parentElement!);
};

/** The color on screen where the elements' backgrounds lie over each other, some see-through. */
const paint = (...elements: Element[]) => {
  const context = new OffscreenCanvas(1, 1).getContext('2d')!;
  for (const element of elements) {
    context.fillStyle = getComputedStyle(element).backgroundColor;
    context.fillRect(0, 0, 1, 1);
  }
  return [...context.getImageData(0, 0, 1, 1).data];
};

describe('Theme Mode switch in the footer Color panel', () => {
  it.each(['light', 'dark'] as const)('keeps its icons readable on e-ink in %s mode', (mode) => {
    const { track } = show(mode, true);
    const segments = [...track.querySelectorAll('button')];
    expect(segments).toHaveLength(3);
    for (const segment of segments) {
      const icon = getComputedStyle(segment.querySelector('svg')!).color;
      expect(tinycolor.readability(backgroundOf(segment), icon)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it.each(['light', 'dark'] as const)('sets its track off from the panel in %s mode', (mode) => {
    const { track, panel } = show(mode, false);
    const [plain, painted] = [paint(panel), paint(panel, track)];
    const difference = Math.max(...painted.map((channel, i) => Math.abs(channel - plain[i]!)));
    expect(difference).toBeGreaterThan(2); // more than rounding
  });
});
