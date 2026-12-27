// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import AppearanceToggler from '@/app/reader/components/AppearanceToggler';
import { DropdownProvider } from '@/context/DropdownContext';
import { saveViewSettings } from '@/helpers/settings';
import { useSettingsStore } from '@/store/settingsStore';
import type { ViewSettings } from '@/types/book';
import type { SystemSettings } from '@/types/settings';

// A store hook called with a selector, or without one for the whole state.
const { storeHook, theme, reader } = vi.hoisted(() => ({
  storeHook:
    <T extends object>(state: () => T) =>
    (select?: (s: T) => unknown) =>
      select ? select(state()) : state(),
  theme: {
    themeMode: 'light',
    themeColor: 'default',
    isDarkMode: false,
    safeAreaInsets: null,
    navigationBarInsets: null,
    setThemeMode: vi.fn(),
    setThemeColor: vi.fn(),
  },
  reader: {
    viewStates: {},
    viewSettings: {} as Record<string, unknown>,
    isCJK: false,
    isFixedLayout: false,
    setAttribute: vi.fn(),
    setHoveredBookKey: vi.fn(),
  },
}));

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/hooks/useResponsiveSize', () => ({ useResponsiveSize: (n: number) => n }));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: { isMobile: false } }),
}));
vi.mock('@/helpers/settings', () => ({ saveViewSettings: vi.fn(() => Promise.resolve()) }));
vi.mock('@/store/themeStore', () => ({ useThemeStore: storeHook(() => theme) }));
vi.mock('@/store/customFontStore', () => ({
  useCustomFontStore: storeHook(() => ({ getFontFamilies: () => ['My Font'] })),
}));
vi.mock('@/store/bookDataStore', () => ({
  useBookData: () => ({ isFixedLayout: reader.isFixedLayout }),
}));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: storeHook(() => ({
    viewStates: reader.viewStates,
    getView: () => ({
      language: { isCJK: reader.isCJK },
      renderer: { setAttribute: reader.setAttribute },
    }),
    getViewSettings: () => reader.viewSettings as unknown as ViewSettings,
    setHoveredBookKey: reader.setHoveredBookKey,
  })),
}));

const onToggle = vi.fn();

const open = (width = 1280) => {
  Object.defineProperty(window, 'innerWidth', { value: width, configurable: true });
  render(
    <DropdownProvider>
      <AppearanceToggler bookKey='book-1' onToggle={onToggle} />
    </DropdownProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Appearance' }));
};

const saved = () => vi.mocked(saveViewSettings).mock.calls.map(([, , key, value]) => [key, value]);

beforeEach(() => {
  reader.viewSettings = {
    defaultFont: 'Serif',
    serifFont: 'Bitter',
    sansSerifFont: 'Roboto',
    defaultCJKFont: 'LXGW WenKai GB Screen',
    defaultFontSize: 16,
    minimumFontSize: 8,
    lineHeight: 1.4,
    gapPercent: 5,
  };
  useSettingsStore.setState({
    settings: { globalReadSettings: { customThemes: [] } } as unknown as SystemSettings,
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  reader.isCJK = false;
  reader.isFixedLayout = false;
  useSettingsStore.setState({
    requestedPanel: null,
    settingsDialogBookKey: '',
    isSettingsDialogOpen: false,
  });
});

describe('Appearance button in the reader toolbar (#5296)', () => {
  it('opens a menu under the button on a wide window, and holds the toolbar open', () => {
    open(1280);
    expect(document.querySelector('.dropdown-content')).not.toBeNull();
    expect(document.querySelector('dialog')).toBeNull();
    expect(onToggle).toHaveBeenCalledWith(true);
  });

  it('opens a bottom sheet on a phone, with the bars out of the way of the page', () => {
    open(390);
    expect(document.querySelector('.dropdown-content')).toBeNull();
    expect(document.querySelector('dialog')!.getAttribute('aria-label')).toBe('Appearance');
    expect(reader.setHoveredBookKey).toHaveBeenCalledWith('');
  });

  it('steps the font size, line spacing and page margin', () => {
    open();
    const step = (name: string, button: string) =>
      fireEvent.click(
        within(screen.getByRole('group', { name })).getByRole('button', { name: button }),
      );
    step('Font Size', 'Increase');
    step('Line Spacing', 'Decrease');
    step('Page Margin', 'Increase');
    expect(saved()).toEqual([
      ['defaultFontSize', 17],
      ['lineHeight', 1.3],
      ['gapPercent', 6],
    ]);
    expect(reader.setAttribute).toHaveBeenCalledWith('gap', '6%');
  });

  it('does not shrink a font size set above the range in Settings', () => {
    reader.viewSettings['defaultFontSize'] = 60;
    open();
    const group = within(screen.getByRole('group', { name: 'Font Size' }));
    fireEvent.click(group.getByRole('button', { name: 'Increase' }));
    expect(saved()).toEqual([]);
    fireEvent.click(group.getByRole('button', { name: 'Decrease' }));
    expect(saved()).toEqual([['defaultFontSize', 59]]);
  });

  it('switches the font category with the font', async () => {
    open();
    const select = screen.getByRole('combobox', { name: 'Font' }) as HTMLSelectElement;
    expect(select.value).toBe('Bitter');
    fireEvent.change(select, { target: { value: 'Open Sans' } });
    await waitFor(() =>
      expect(saved()).toEqual([
        ['sansSerifFont', 'Open Sans'],
        ['defaultFont', 'Sans-serif'],
      ]),
    );
  });

  it('sets the CJK font of a CJK book', async () => {
    reader.isCJK = true;
    open();
    const select = screen.getByRole('combobox', { name: 'Font' }) as HTMLSelectElement;
    expect(select.value).toBe('LXGW WenKai GB Screen');
    fireEvent.change(select, { target: { value: 'Noto Sans SC' } });
    await waitFor(() => expect(saved()).toEqual([['defaultCJKFont', 'Noto Sans SC']]));
  });

  it('picks a theme color', () => {
    open();
    fireEvent.click(screen.getByRole('radio', { name: 'Sepia' }));
    expect(theme.setThemeColor).toHaveBeenCalledWith('sepia');
  });

  it('leaves out the text settings a fixed layout cannot follow', () => {
    reader.isFixedLayout = true;
    open();
    expect(screen.getByRole('radio', { name: 'Sepia' })).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Font Size' })).toBeNull();
    expect(screen.queryByRole('combobox', { name: 'Font' })).toBeNull();
  });

  it('closes as it opens the full Settings', () => {
    open();
    fireEvent.click(screen.getByRole('button', { name: 'More Settings' }));
    expect(document.querySelector('.dropdown-content')).toBeNull();
    expect(onToggle).toHaveBeenLastCalledWith(false);
    const state = useSettingsStore.getState();
    expect(state.requestedPanel).toBe('Font');
    expect(state.settingsDialogBookKey).toBe('book-1');
    expect(state.isSettingsDialogOpen).toBe(true);
  });
});
