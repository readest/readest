import { useRef } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { page, userEvent } from 'vitest/browser';
import { afterEach, expect, it, vi } from 'vitest';

import AppearancePanel from '@/app/reader/components/AppearancePanel';
import { ColorPanel } from '@/app/reader/components/footerbar/ColorPanel';
import { FontLayoutPanel } from '@/app/reader/components/footerbar/FontLayoutPanel';
import { useSpatialNavigation } from '@/app/reader/hooks/useSpatialNavigation';
import { useThemeStore } from '@/store/themeStore';

await import('@/styles/globals.css');

// A store hook called with a selector, or without one for the whole state.
const { storeHook } = vi.hoisted(() => ({
  storeHook:
    <T extends object>(state: () => T) =>
    (select?: (s: T) => unknown) =>
      select ? select(state()) : state(),
}));

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: { hasScreenBrightness: true } }),
}));
vi.mock('@/helpers/settings', () => ({ saveViewSettings: vi.fn(), saveSysSettings: vi.fn() }));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: storeHook(() => ({
    settings: { screenBrightness: 50, globalReadSettings: { customThemes: [] } },
  })),
}));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: storeHook(() => ({
    viewStates: {},
    getView: () => null,
    getViewSettings: () => ({
      defaultFont: 'Serif',
      serifFont: 'Bitter',
      defaultFontSize: 16,
      minimumFontSize: 8,
      lineHeight: 1.4,
      gapPercent: 5,
    }),
  })),
}));

const HEADER_HEIGHT = 44;

const footer = (panel: React.ReactNode) => (
  <div style={{ position: 'fixed', bottom: 0, width: '100%' }}>
    {panel}
    <div style={{ height: 64 }} />
  </div>
);
const colorPanel = () => (
  <ColorPanel bookKey='book-1' actionTab='color' bottomOffset='64px' forceMobileLayout={false} />
);
const fontPanel = () => (
  <FontLayoutPanel
    bookKey='book-1'
    actionTab='font'
    bottomOffset='64px'
    forceMobileLayout={false}
  />
);

afterEach(cleanup);

// A small phone on its side, or half of a split screen.
it.each([
  ['Color', colorPanel],
  ['Font & Layout', fontPanel],
])('keeps the %s panel under the toolbar of a short window, and scrolls it', async (_name, panel) => {
  await page.viewport(568, 320);
  const { container } = render(footer(panel()));
  const element = container.querySelector<HTMLElement>('[class*="footerbar-"]')!;
  expect(element.getBoundingClientRect().top).toBeGreaterThanOrEqual(HEADER_HEIGHT);
  expect(element.scrollHeight).toBeGreaterThan(element.clientHeight);
  element.scrollTop = element.scrollHeight;
  expect(element.scrollTop).toBeGreaterThan(0);
});

it('does not scroll the Font & Layout panel of a phone', async () => {
  await page.viewport(390, 844);
  const { container } = render(footer(fontPanel()));
  const element = container.querySelector<HTMLElement>('.footerbar-font-mobile')!;
  expect(element.scrollHeight).toBe(element.clientHeight);
});

const focusFontList = () => {
  const fonts = screen.getByRole('combobox', { name: 'Font' });
  // Focus from a script counts as focus by keyboard, as in WebKit after a font is picked.
  fonts.focus();
  expect(fonts.matches(':focus-visible')).toBe(true);
  return getComputedStyle(fonts.parentElement!.parentElement!).boxShadow;
};

it('draws no focus ring around the font row of the phone', async () => {
  await page.viewport(390, 844);
  render(footer(fontPanel()));
  expect(focusFontList()).toBe('none');
});

it('shows where the keyboard is on the font list of the Appearance menu', () => {
  render(<AppearancePanel bookKey='book-1' onClose={() => {}} />);
  expect(focusFontList()).not.toBe('none');
});

const FooterBarWithKeys = ({ children }: { children: React.ReactNode }) => {
  const ref = useRef<HTMLDivElement>(null);
  useSpatialNavigation(ref, true);
  return (
    <div ref={ref} className='footer-bar'>
      {children}
      <button type='button'>Contents</button>
    </div>
  );
};

it('leaves the arrow keys to the font list', async () => {
  await page.viewport(390, 844);
  render(<FooterBarWithKeys>{footer(fontPanel())}</FooterBarWithKeys>);
  const fonts = screen.getByRole('combobox', { name: 'Font' });
  fonts.focus();
  await userEvent.keyboard('{ArrowDown}');
  expect(fonts.contains(document.activeElement)).toBe(true);
  // The open list has the focus on an option.
  const first = document.activeElement;
  await userEvent.keyboard('{ArrowDown}');
  expect(fonts.contains(document.activeElement)).toBe(true);
  expect(document.activeElement).not.toBe(first);
});

// The words at their ends are cut off by the knob in a narrow one.
it.each([
  ['side by side on a phone', 390, true],
  ['on rows of their own on a narrow one', 320, false],
])('sets Page Margin and Line Spacing %s', async (_name, width, sideBySide) => {
  await page.viewport(width, 844);
  render(footer(fontPanel()));
  const top = (name: string) => screen.getByRole('slider', { name }).getBoundingClientRect().top;
  expect(top('Page Margin') === top('Line Spacing')).toBe(sideBySide);
});

// An e-ink screen starts with Contrast, far down the row (#7447).
it.each(['ltr', 'rtl'])('shows the selected color when the Color panel opens, %s', async (dir) => {
  await page.viewport(390, 844);
  useThemeStore.setState({ themeColor: 'contrast' });
  const panel = (actionTab: string) => (
    <div dir={dir}>
      {footer(
        <ColorPanel
          bookKey='book-1'
          actionTab={actionTab}
          bottomOffset='64px'
          forceMobileLayout={false}
        />,
      )}
    </div>
  );
  const { rerender } = render(panel(''));
  rerender(panel('color'));
  const card = screen.getByRole('button', { name: 'Contrast' }).getBoundingClientRect();
  expect(card.left).toBeGreaterThanOrEqual(0);
  expect(card.right).toBeLessThanOrEqual(390);
});

it('keeps the row of colors where it is when one is picked', async () => {
  await page.viewport(390, 844);
  useThemeStore.setState({ themeColor: 'default' });
  render(footer(colorPanel()));
  const sepia = screen.getByRole('button', { name: 'Sepia' });
  const { left } = sepia.getBoundingClientRect();
  act(() => useThemeStore.setState({ themeColor: 'sepia' }));
  expect(sepia.getBoundingClientRect().left).toBe(left);
});

it('has an edge around every color on e-ink, and a ring in ink around the selected one', async () => {
  await page.viewport(390, 844);
  useThemeStore.setState({ themeColor: 'sepia' });
  document.documentElement.setAttribute('data-eink', 'true');
  try {
    render(footer(colorPanel()));
    const card = screen.getByRole('button', { name: 'Default' });
    const { borderTopWidth, borderTopColor: ink } = getComputedStyle(card);
    expect(borderTopWidth).toBe('1px');
    const selected = screen.getByRole('button', { name: 'Sepia' });
    expect(getComputedStyle(selected).boxShadow).toContain(`${ink} 0px 0px 0px 4px`);
  } finally {
    document.documentElement.removeAttribute('data-eink');
  }
});
