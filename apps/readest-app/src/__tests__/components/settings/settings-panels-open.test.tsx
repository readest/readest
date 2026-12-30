// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { FC } from 'react';
import type { Book, BookConfig, ViewSettings } from '@/types/book';
import type { SystemSettings } from '@/types/settings';

// Settings opened over two books side by side, all of it real but the app service.

const saveSettings = vi.fn(async (_settings: SystemSettings) => {});
const appService = {
  saveSettings,
  saveBookConfig: vi.fn(async () => {}),
  saveLibraryBooks: vi.fn(async () => {}),
};
const envConfig = { getAppService: async () => appService };
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig, appService }) }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: null, token: null }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));
vi.mock('@/styles/fonts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/styles/fonts')>()),
  mountAdditionalFonts: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));

import AIPanel from '@/components/settings/AIPanel';
import ControlPanel from '@/components/settings/ControlPanel';
import FontPanel from '@/components/settings/FontPanel';
import LangPanel from '@/components/settings/LangPanel';
import LayoutPanel from '@/components/settings/LayoutPanel';
import MiscPanel from '@/components/settings/MiscPanel';
import PageTurnerSettings from '@/components/settings/PageTurnerSettings';
import type { SettingsPanelPanelProp } from '@/components/settings/SettingsDialog';
import ThemePanel from '@/components/settings/ThemePanel';
import TTSPanel from '@/components/settings/TTSPanel';
import WordLensPanel from '@/components/settings/WordLensPanel';
import { DEFAULT_AI_SETTINGS } from '@/services/ai/constants';
import { DEFAULT_READSETTINGS, DEFAULT_SYSTEM_SETTINGS } from '@/services/constants';
import { getDefaultViewSettings } from '@/services/settingsService';
import { useBookDataStore, type BookData } from '@/store/bookDataStore';
import { useReaderStore, type ViewState } from '@/store/readerStore';
import { useSettingsStore } from '@/store/settingsStore';

const defaults = getDefaultViewSettings({} as Parameters<typeof getDefaultViewSettings>[0]);

/** Another value than `value`, of its kind. */
const other = (value: unknown) => {
  if (typeof value === 'boolean') return !value;
  if (typeof value === 'number') return value + 1;
  return value;
};
// The settings for all books, changed in every number and switch after the books were opened.
const changedDefaults = Object.fromEntries(
  Object.entries({ ...defaults, uiLanguage: '' }).map(([name, value]) => [name, other(value)]),
) as unknown as ViewSettings;

const openBook = (id: string, own: Partial<ViewSettings> = {}) => {
  const viewSettings = { ...defaults, ...own };
  const config = { updatedAt: 1, viewSettings: { ...viewSettings } } as BookConfig;
  const book = { hash: id, format: 'EPUB' } as Book;
  useBookDataStore.setState((state) => ({
    booksData: { ...state.booksData, [id]: { id, book, config } as BookData },
  }));
  useReaderStore.setState((state) => ({
    bookKeys: [...state.bookKeys, `${id}-1`],
    viewStates: {
      ...state.viewStates,
      [`${id}-1`]: { key: `${id}-1`, isPrimary: true, viewSettings } as ViewState,
    },
  }));
};
const shown = (id: string) => useReaderStore.getState().getViewSettings(`${id}-1`)!;
const forAllBooks = () => useSettingsStore.getState().settings.globalViewSettings;
/** What of `settings` is no longer as it was `before`. */
const changes = (settings: ViewSettings, before: ViewSettings) =>
  Object.fromEntries(
    Object.entries(settings).filter(
      ([name, value]) => value !== before[name as keyof ViewSettings],
    ),
  );

const row = (id: string) => document.querySelector<HTMLElement>(`[data-setting-id="${id}"]`)!;

const panels: [string, FC<SettingsPanelPanelProp>][] = [
  ['Font', FontPanel],
  ['Layout', LayoutPanel],
  ['Theme', ThemePanel],
  ['Behavior', ControlPanel],
  ['Page Turner', PageTurnerSettings],
  ['TTS', TTSPanel],
  ['Language', LangPanel],
  ['Word Lens', ({ bookKey }) => <WordLensPanel bookKey={bookKey} onBack={vi.fn()} />],
  ['AI Assistant', () => <AIPanel />],
  ['Custom', MiscPanel],
];

describe('opening a Settings panel over a book', () => {
  beforeEach(() => {
    useReaderStore.setState({ viewStates: {}, bookKeys: [] });
    useBookDataStore.setState({ booksData: {} });
    useSettingsStore.setState({
      settings: {
        ...DEFAULT_SYSTEM_SETTINGS,
        globalReadSettings: DEFAULT_READSETTINGS,
        globalViewSettings: changedDefaults,
        aiSettings: DEFAULT_AI_SETTINGS,
      } as SystemSettings,
    });
    saveSettings.mockClear();
    openBook('book');
    openBook('beside', { isGlobal: false, defaultFontSize: 30, lineHeight: 2 });
  });
  afterEach(cleanup);

  test.each(panels)('%s: changes nothing', async (_name, Panel) => {
    const beside = { ...shown('beside') };

    render(<Panel bookKey='book-1' onRegisterReset={vi.fn()} />);
    // A save waits for the app service first.
    await act(async () => {});

    expect(changes(forAllBooks(), changedDefaults)).toEqual({});
    expect(changes(shown('book'), defaults)).toEqual({});
    expect(changes(shown('beside'), beside)).toEqual({});
    expect(saveSettings).not.toHaveBeenCalled();
  });

  test('a change there still reaches all books, and only that one', () => {
    render(<FontPanel bookKey='book-1' onRegisterReset={vi.fn()} />);
    const increase = within(row('settings.font.defaultFontSize')).getByLabelText('Increase');

    fireEvent.click(increase);
    fireEvent.click(increase);

    const defaultFontSize = defaults.defaultFontSize + 2;
    expect(changes(forAllBooks(), changedDefaults)).toEqual({ defaultFontSize });
    expect(shown('book').defaultFontSize).toBe(defaultFontSize);
    expect(shown('beside').lineHeight).toBe(2);
  });

  test('a switch goes on and off again', () => {
    render(<FontPanel bookKey='book-1' onRegisterReset={vi.fn()} />);
    const override = within(row('settings.font.overrideBookFont')).getByRole('checkbox');

    fireEvent.click(override);
    expect(forAllBooks().overrideFont).toBe(!defaults.overrideFont);
    fireEvent.click(override);
    expect(forAllBooks().overrideFont).toBe(defaults.overrideFont);
  });
});
