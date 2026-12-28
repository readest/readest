// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import AppearanceToggler from '@/app/reader/components/AppearanceToggler';
import Dialog from '@/components/Dialog';
import Dropdown from '@/components/Dropdown';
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
    getView: () => ({ language: { isCJK: reader.isCJK } }),
    getViewSettings: () => reader.viewSettings as unknown as ViewSettings,
    setHoveredBookKey: reader.setHoveredBookKey,
  })),
}));

const onToggle = vi.fn();

const toolbar = (hasFooterPanels = false) => (
  <DropdownProvider>
    <AppearanceToggler bookKey='book-1' hasFooterPanels={hasFooterPanels} onToggle={onToggle} />
    <Dropdown label='View Options' toggleButton={<span>⋮</span>}>
      <div>view menu</div>
    </Dropdown>
  </DropdownProvider>
);

const appearanceButton = () => screen.getByRole('button', { name: 'Appearance' });

const open = () => {
  const view = render(toolbar());
  fireEvent.click(appearanceButton());
  return view;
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
  it('opens a menu under the button, and holds the toolbar open', () => {
    open();
    expect(document.querySelector('.dropdown-content')).not.toBeNull();
    expect(onToggle).toHaveBeenCalledWith(true);
  });

  // Its Color and Font & Layout panels have the same settings.
  it('is left out where the phone footer is in use', () => {
    render(toolbar(true));
    expect(screen.queryByRole('button', { name: 'Appearance' })).toBeNull();
  });

  // Gone at once, it would leave the toolbar waiting for the menu to close.
  it('keeps an open menu as a tablet is turned upright, until it closes', () => {
    const { rerender } = open();
    rerender(toolbar(true));
    expect(document.querySelector('.dropdown-content')).not.toBeNull();
    fireEvent.click(appearanceButton());
    expect(onToggle).toHaveBeenLastCalledWith(false);
    expect(screen.queryByRole('button', { name: 'Appearance' })).toBeNull();
  });

  it('is left out after another menu took the place of its own', () => {
    const { rerender } = open();
    fireEvent.click(screen.getByRole('button', { name: 'View Options' }));
    rerender(toolbar(true));
    expect(screen.queryByRole('button', { name: 'Appearance' })).toBeNull();
  });

  // Settings remembers what had the focus as it opens. More Settings is gone by then.
  it('gets the focus back from the Settings its menu opened', () => {
    const SettingsStandIn = () =>
      useSettingsStore((s) => s.isSettingsDialogOpen) ? (
        <Dialog isOpen onClose={vi.fn()}>
          <p>Settings</p>
        </Dialog>
      ) : null;
    render(
      <>
        {toolbar()}
        <SettingsStandIn />
      </>,
    );
    appearanceButton().focus();
    fireEvent.click(appearanceButton());
    const more = screen.getByRole('button', { name: 'More Settings' });
    more.focus();
    fireEvent.click(more);
    document.querySelector('dialog')!.focus();
    act(() => useSettingsStore.setState({ isSettingsDialogOpen: false }));
    expect(document.querySelector('dialog')).toBeNull();
    expect(document.activeElement).toBe(appearanceButton());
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

  it('does not step below a minimum font size between two steps', () => {
    Object.assign(reader.viewSettings, { minimumFontSize: 8.5, defaultFontSize: 9 });
    open();
    const group = within(screen.getByRole('group', { name: 'Font Size' }));
    fireEvent.click(group.getByRole('button', { name: 'Decrease' }));
    expect(saved()).toEqual([['defaultFontSize', 8.5]]);
  });

  // The category saved after a slow save would undo a font picked meanwhile.
  it('saves the font and its category without waiting in between', () => {
    vi.mocked(saveViewSettings).mockReturnValueOnce(new Promise(() => {}));
    open();
    fireEvent.change(screen.getByRole('combobox', { name: 'Font' }), {
      target: { value: 'Open Sans' },
    });
    expect(saved()).toEqual([
      ['sansSerifFont', 'Open Sans'],
      ['defaultFont', 'Sans-serif'],
    ]);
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

  // The browser moves between them with the arrow keys, with one Tab stop.
  it('makes the theme colors one group of radio inputs', () => {
    open();
    const radios = within(
      screen.getByRole('radiogroup', { name: 'Theme Color' }),
    ).getAllByRole<HTMLInputElement>('radio');
    expect(radios.length).toBeGreaterThan(1);
    expect(new Set(radios.map((radio) => `${radio.type} ${radio.name}`)).size).toBe(1);
    expect(radios[0]!.type).toBe('radio');
    expect(radios[0]!.name).not.toBe('');
    expect(radios.filter((radio) => radio.checked)).toHaveLength(1);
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
