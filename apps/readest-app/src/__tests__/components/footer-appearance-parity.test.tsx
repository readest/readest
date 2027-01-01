// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import AppearancePanel from '@/app/reader/components/AppearancePanel';
import { ColorPanel } from '@/app/reader/components/footerbar/ColorPanel';
import { FontLayoutPanel } from '@/app/reader/components/footerbar/FontLayoutPanel';
import MobileFooterBar from '@/app/reader/components/footerbar/MobileFooterBar';
import { saveViewSettings } from '@/helpers/settings';
import { useCustomFontStore } from '@/store/customFontStore';
import { useSettingsStore } from '@/store/settingsStore';
import type { FooterBarChildProps } from '@/app/reader/components/footerbar/types';
import type { CustomFont } from '@/styles/fonts';
import type { SystemSettings } from '@/types/settings';

// A store hook called with a selector, or without one for the whole state.
const { storeHook, theme, book } = vi.hoisted(() => ({
  storeHook:
    <T extends object>(state: () => T) =>
    (select?: (s: T) => unknown) =>
      select ? select(state()) : state(),
  theme: {
    themeMode: 'light',
    themeColor: 'default',
    isDarkMode: false,
    setThemeMode: vi.fn(),
    setThemeColor: vi.fn(),
  },
  book: { isFixedLayout: false, minimumFontSize: 8, book: { format: 'EPUB' } },
}));

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({
    envConfig: {},
    appService: { hasAmbientLightSensor: true, supportsCanvasContext2DFilter: true },
  }),
}));
vi.mock('@/helpers/settings', () => ({ saveViewSettings: vi.fn(() => Promise.resolve()) }));
vi.mock('@/store/themeStore', () => ({ useThemeStore: storeHook(() => theme) }));
vi.mock('@/store/bookDataStore', () => ({
  useBookData: () => book,
  useBookDataStore: storeHook(() => ({ getBookData: () => book })),
}));
vi.mock('@/app/reader/components/footerbar/NavigationPanel', () => ({
  NavigationPanel: () => null,
}));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: storeHook(() => ({
    viewStates: {},
    getView: () => null,
    getViewState: () => null,
    getViewSettings: () => ({
      defaultFont: 'Serif',
      serifFont: 'Bitter',
      sansSerifFont: 'Roboto',
      defaultFontSize: 16,
      minimumFontSize: book.minimumFontSize,
      lineHeight: 1.4,
      gapPercent: 5,
      contrast: 100,
      applyThemeToPDF: false,
    }),
    setHoveredBookKey: vi.fn(),
  })),
}));

const paper = {
  name: 'a1b2c3',
  label: 'Paper',
  colors: {
    light: { bg: '#f4ecd8', fg: '#3b3024', primary: '#8a5a2b' },
    dark: { bg: '#1e1b16', fg: '#d8cbb0', primary: '#c08a4a' },
  },
};

const footerPanels = () => (
  <>
    <ColorPanel bookKey='book-1' actionTab='color' bottomOffset='0px' forceMobileLayout />
    <FontLayoutPanel bookKey='book-1' actionTab='font' bottomOffset='0px' forceMobileLayout />
  </>
);

/** Every control by the group it is in and its name, whatever element it is. */
const controls = () =>
  [...document.querySelectorAll('button, select, input')].map((control) => {
    const group = control.closest('[role="group"]')?.getAttribute('aria-label');
    const name =
      control.getAttribute('aria-label') ??
      control.closest('label')?.querySelector('[dir="auto"]')?.textContent ??
      control.closest('label')?.textContent ??
      control.textContent;
    return group ? `${group}: ${name}` : name;
  });

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  Object.assign(book, { isFixedLayout: false, minimumFontSize: 8, book: { format: 'EPUB' } });
  useCustomFontStore.setState({ fonts: [] });
});

describe('phone footer panels and the Appearance menu (#5296)', () => {
  it('has every setting of the menu in the Color and Font & Layout panels', () => {
    useSettingsStore.setState({
      settings: { globalReadSettings: { customThemes: [paper] } } as unknown as SystemSettings,
    });
    render(<AppearancePanel bookKey='book-1' onClose={vi.fn()} />);
    const inMenu = controls();
    cleanup();
    expect(inMenu).toEqual(
      expect.arrayContaining(['Ambient Mode', 'Sepia', 'Paper', 'Font', 'Font Size']),
    );

    render(footerPanels());
    expect(controls()).toEqual(expect.arrayContaining(inMenu));
  });

  // Both were in the View menu, away from the other colors (#10217).
  it.each([
    ['a PDF', 'PDF', true, ['Contrast', 'Apply Theme Colors']],
    ['a comic', 'CBZ', true, ['Contrast']],
    ['a novel', 'EPUB', false, []],
  ])('has the page colors of %s in the menu and in the Color panel', (_name, format, isFixedLayout, expected) => {
    Object.assign(book, { isFixedLayout, book: { format } });
    const pageColors = () =>
      ['Contrast', 'Apply Theme Colors'].filter(
        (name) =>
          screen.queryByRole('slider', { name }) ?? screen.queryByRole('checkbox', { name }),
      );
    render(<AppearancePanel bookKey='book-1' onClose={vi.fn()} />);
    expect(pageColors()).toEqual(expected);
    const inMenu = controls().filter((name) => name !== 'More Settings');
    cleanup();

    render(<ColorPanel bookKey='book-1' actionTab='color' bottomOffset='0px' forceMobileLayout />);
    expect(pageColors()).toEqual(expected);
    if (isFixedLayout) expect(controls()).toEqual(expect.arrayContaining(inMenu));
  });

  it('leaves the text settings out of the menu for a PDF', () => {
    book.isFixedLayout = true;
    render(<AppearancePanel bookKey='book-1' onClose={vi.fn()} />);
    expect(screen.getByRole('radio', { name: 'Dark Mode' })).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: 'Font' })).toBeNull();
    expect(screen.queryByRole('slider', { name: 'Font Size' })).toBeNull();
    expect(screen.getByRole('button', { name: 'More Settings' })).toBeTruthy();
  });

  it.each([
    ['a novel', false],
    ['a PDF', true],
  ])('has the Font & Layout tab and panel for a novel only: %s', (_name, isFixedLayout) => {
    book.isFixedLayout = isFixedLayout;
    // The tab stays open from the last book.
    render(
      <MobileFooterBar
        bookKey='book-1'
        gridInsets={{ top: 0, right: 0, bottom: 0, left: 0 }}
        actionTab='font'
        progressValid
        progressFraction={0}
        navigationHandlers={{} as FooterBarChildProps['navigationHandlers']}
        forceMobileLayout
        onSetActionTab={vi.fn()}
        onSpeakText={vi.fn()}
      />,
    );
    const shown = isFixedLayout ? 0 : 1;
    expect(screen.queryAllByRole('button', { name: 'Font & Layout' })).toHaveLength(shown);
    expect(screen.queryAllByRole('combobox', { name: 'Font' })).toHaveLength(shown);
    expect(screen.queryAllByRole('button', { name: 'More Settings' })).toHaveLength(shown);
    expect(screen.getByRole('button', { name: 'Color' })).toBeTruthy();
  });

  // Settings can raise the minimum above the font size, and past the slider's own range.
  it('shows the size of the page when the minimum is above the font size', () => {
    book.minimumFontSize = 40;
    render(footerPanels());
    const slider = screen.getByRole<HTMLInputElement>('slider', { name: 'Font Size' });
    expect([slider.value, slider.getAttribute('aria-valuetext')]).toEqual(['40', '40']);
  });

  it('sets the theme mode from the Color panel', () => {
    render(footerPanels());
    const modes = within(screen.getByRole('radiogroup', { name: 'Theme Mode' }));
    expect(modes.getByRole('radio', { name: 'Light Mode' }).getAttribute('aria-checked')).toBe(
      'true',
    );
    fireEvent.click(modes.getByRole('radio', { name: 'Dark Mode' }));
    expect(theme.setThemeMode).toHaveBeenCalledWith('dark');
  });

  it('sets the font and the page margin from the Font & Layout panel', () => {
    render(footerPanels());
    fireEvent.change(screen.getByRole('combobox', { name: 'Font' }), {
      target: { value: 'Literata' },
    });
    fireEvent.change(screen.getByRole('slider', { name: 'Page Margin' }), {
      target: { value: 10 },
    });
    expect(vi.mocked(saveViewSettings).mock.calls.map(([, , key, value]) => [key, value])).toEqual([
      ['serifFont', 'Literata'],
      ['gapPercent', 10],
    ]);
  });

  // Unlike the menu, the panel is there before the fonts of the reader have loaded.
  it('lists a custom font that loads after the panel', async () => {
    render(footerPanels());
    expect(screen.queryByRole('option', { name: 'My Font' })).toBeNull();
    useCustomFontStore.setState({
      fonts: [{ id: 'f', name: 'My Font', path: 'f.ttf', loaded: true } as CustomFont],
    });
    expect(await screen.findByRole('option', { name: 'My Font' })).toBeTruthy();
  });
});
