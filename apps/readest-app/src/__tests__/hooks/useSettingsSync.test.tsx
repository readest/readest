// @vitest-environment happy-dom
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { SystemSettings } from '@/types/settings';
import type { SettingsSyncPayload } from '@/utils/settingsSync';

let onBroadcast: ((event: { payload: SettingsSyncPayload }) => void) | undefined;
vi.mock('@tauri-apps/api/event', () => ({
  emit: vi.fn().mockResolvedValue(undefined),
  listen: vi.fn(async (event: string, handler: typeof onBroadcast) => {
    if (event === 'global-settings-window-sync') onBroadcast = handler;
    return () => {};
  }),
}));
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: vi.fn(() => ({ label: 'reader-1' })),
}));
vi.mock('@/services/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/environment')>()),
  isTauriAppPlatform: vi.fn(() => true),
}));

const loadSettings = vi.fn<() => Promise<SystemSettings>>();
const saveSettings = vi.fn<(settings: SystemSettings) => Promise<void>>();
const envConfig = { getAppService: async () => ({ loadSettings, saveSettings }) };
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig }) }));
// Each build is a new provider holding whichever account's tokens it loaded.
vi.mock('@/services/sync/providers/dropbox/buildDropboxProvider', () => ({
  buildDropboxProvider: vi.fn(async () => ({ rootPath: '/' })),
}));

import i18n from '@/i18n/i18n';
import { DEFAULT_SYSTEM_SETTINGS } from '@/services/constants';
import { useSettingsSync } from '@/hooks/useSettingsSync';
import { useSettingsStore } from '@/store/settingsStore';
import { useABSServerStore } from '@/store/absServerStore';
import { useCustomDictionaryStore } from '@/store/customDictionaryStore';
import { useCustomFontStore } from '@/store/customFontStore';
import { useCustomOPDSStore } from '@/store/customOPDSStore';
import { useCustomTextureStore } from '@/store/customTextureStore';
import { useCustomTranslatorStore } from '@/store/customTranslatorStore';
import { useCustomTTSStore } from '@/store/customTTSStore';
import { useBookDataStore, type BookData } from '@/store/bookDataStore';
import { useReaderStore, type ViewState } from '@/store/readerStore';
import { createFileSyncProvider } from '@/services/sync/file/providerRegistry';
import { useThemeStore } from '@/store/themeStore';

const { loadCustomDictionaries, settings: defaultDictionarySettings } =
  useCustomDictionaryStore.getState();
// Each store reloads its own copy of a list from the settings.
const reloads = {
  dictionaries: vi.fn(async () => true),
  fonts: vi.fn(async () => {}),
  textures: vi.fn(async () => {}),
  opds: vi.fn(async () => {}),
  abs: vi.fn(async () => {}),
  translators: vi.fn(async () => {}),
  tts: vi.fn(async () => {}),
};

// What this reader window loaded when it opened.
const readerWindow = {
  ...DEFAULT_SYSTEM_SETTINGS,
  libraryColumns: 3,
  openBookInNewWindow: true,
  dictionarySettings: { providerOrder: ['builtin'] },
  kosync: { serverUrl: '', username: '' },
  opdsCatalogs: [],
  lastOpenBooks: ['book-in-this-window'],
  alwaysOnTop: false,
  lastSyncedAtNotes: 100,
  readwise: { ...DEFAULT_SYSTEM_SETTINGS.readwise, accessToken: '', lastSyncedAt: 100 },
  webdav: { ...DEFAULT_SYSTEM_SETTINGS.webdav, enabled: false, serverUrl: '', lastSyncedAt: 100 },
  globalViewSettings: { defaultFontSize: 16 },
  globalReadSettings: { sideBarWidth: '15%' },
} as unknown as SystemSettings;

// settings.json after the library window saved its changes.
const onDisk = {
  ...readerWindow,
  libraryColumns: 5,
  openBookInNewWindow: false,
  dictionarySettings: { providerOrder: ['wiktionary', 'builtin'] },
  kosync: { serverUrl: 'https://sync.example.com', username: 'reader' },
  opdsCatalogs: [{ id: 'catalog', name: 'Catalog', url: 'https://opds.example.com' }],
  lastOpenBooks: ['book-in-another-window'],
  alwaysOnTop: true,
  lastSyncedAtNotes: 200,
  readwise: { ...DEFAULT_SYSTEM_SETTINGS.readwise, accessToken: 'token', lastSyncedAt: 200 },
  webdav: {
    ...DEFAULT_SYSTEM_SETTINGS.webdav,
    enabled: true,
    serverUrl: 'https://dav.example.com',
    lastSyncedAt: 200,
  },
} as unknown as SystemSettings;

const receive = async (payload: Partial<SettingsSyncPayload> = {}) => {
  await waitFor(() => expect(onBroadcast).toBeDefined());
  await act(async () => {
    onBroadcast!({ payload: { sourceLabel: 'main', ...payload } as SettingsSyncPayload });
  });
};

describe('useSettingsSync (#8532)', () => {
  beforeEach(() => {
    onBroadcast = undefined;
    loadSettings.mockReset().mockResolvedValue(onDisk);
    saveSettings.mockReset().mockResolvedValue();
    useSettingsStore.setState({ settings: readerWindow });
    for (const reload of Object.values(reloads)) reload.mockClear();
    useCustomDictionaryStore.setState({ loadCustomDictionaries: reloads.dictionaries });
    useCustomFontStore.setState({ loadCustomFonts: reloads.fonts });
    useCustomTextureStore.setState({ loadCustomTextures: reloads.textures });
    useCustomOPDSStore.setState({ loadCustomOPDSCatalogs: reloads.opds });
    useABSServerStore.setState({ loadABSServers: reloads.abs });
    useCustomTranslatorStore.setState({ loadCustomTranslators: reloads.translators });
    useCustomTTSStore.setState({ loadCustomTTSServices: reloads.tts });
  });

  // The book kept the old default as its own, and the new one never reached it (#8546).
  test("an open book doesn't keep a default changed in another window as its own", async () => {
    const viewSettings = { defaultFontSize: 16, lineHeight: 2 };
    useReaderStore.setState({
      viewStates: {
        'book-1': {
          key: 'book-1',
          isPrimary: true,
          viewSettings,
          defaults: { ...readerWindow.globalViewSettings },
        } as ViewState,
      },
    });
    useBookDataStore.setState({
      booksData: {
        book: { id: 'book', book: { hash: 'book' }, config: { viewSettings } } as BookData,
      },
    });
    loadSettings.mockResolvedValue({
      ...onDisk,
      globalViewSettings: { defaultFontSize: 23 },
    } as SystemSettings);

    renderHook(() => useSettingsSync());
    await receive();

    const adopted = () => useSettingsStore.getState().settings.globalViewSettings;
    await waitFor(() => expect(adopted().defaultFontSize).toBe(23));
    const { getViewSettings, setViewSettings } = useReaderStore.getState();
    const own = () => useBookDataStore.getState().booksData['book']!.config?.viewSettings;
    expect(getViewSettings('book-1')?.defaultFontSize).toBe(16);
    expect(own()).toEqual({ lineHeight: 2 });
    setViewSettings('book-1', getViewSettings('book-1')!);
    expect(own()).toEqual({ lineHeight: 2 });
  });

  test("adopts another window's top-level settings from settings.json", async () => {
    renderHook(() => useSettingsSync());
    await receive();

    await waitFor(() => expect(useSettingsStore.getState().settings.libraryColumns).toBe(5));
    const { settings } = useSettingsStore.getState();
    expect(settings.openBookInNewWindow).toBe(false);
    expect(settings.dictionarySettings).toEqual(onDisk.dictionarySettings);
    expect(settings.kosync).toEqual(onDisk.kosync);
    expect(settings.opdsCatalogs).toEqual(onDisk.opdsCatalogs);
    expect(settings.readwise.accessToken).toBe('token');
    expect(settings.webdav.serverUrl).toBe('https://dav.example.com');
  });

  test("a later save from this window keeps the other window's change", async () => {
    renderHook(() => useSettingsSync());
    await receive();
    await waitFor(() => expect(useSettingsStore.getState().settings.libraryColumns).toBe(5));

    const { settings, saveSettings: save } = useSettingsStore.getState();
    await save(envConfig as never, {
      ...settings,
      globalViewSettings: { ...settings.globalViewSettings, defaultFontSize: 20 },
    });

    expect(saveSettings.mock.calls.at(-1)![0]).toMatchObject({
      libraryColumns: 5,
      globalViewSettings: { defaultFontSize: 20 },
    });
  });

  test('keeps what belongs to this window: open books, always on top and sync cursors', async () => {
    renderHook(() => useSettingsSync());
    await receive();
    await waitFor(() => expect(useSettingsStore.getState().settings.libraryColumns).toBe(5));

    const { settings } = useSettingsStore.getState();
    expect(settings.lastOpenBooks).toEqual(['book-in-this-window']);
    expect(settings.alwaysOnTop).toBe(false);
    expect(settings.lastSyncedAtNotes).toBe(100);
    expect(settings.readwise.lastSyncedAt).toBe(100);
    expect(settings.webdav.lastSyncedAt).toBe(100);
  });

  test('changes the cloud sync provider only on a provider switch', async () => {
    renderHook(() => useSettingsSync());
    await receive();
    await waitFor(() => expect(useSettingsStore.getState().settings.libraryColumns).toBe(5));
    expect(useSettingsStore.getState().settings.webdav.enabled).toBe(false);

    await receive({
      cloudSyncProviders: { webdav: { enabled: true }, googleDrive: { enabled: false } },
    });
    await waitFor(() => expect(useSettingsStore.getState().settings.webdav.enabled).toBe(true));
  });

  // Opening the Settings dialog saves about 20 times in a few milliseconds.
  test('re-reads settings.json once for a burst of saves, never skipping a provider switch', async () => {
    renderHook(() => useSettingsSync());
    await waitFor(() => expect(onBroadcast).toBeDefined());
    await act(async () => {
      for (let i = 0; i < 5; i++) onBroadcast!({ payload: { sourceLabel: 'main' } });
      onBroadcast!({
        payload: {
          sourceLabel: 'main',
          cloudSyncProviders: { webdav: { enabled: true }, googleDrive: { enabled: false } },
        },
      });
      for (let i = 0; i < 5; i++) onBroadcast!({ payload: { sourceLabel: 'main' } });
    });

    await waitFor(() => expect(useSettingsStore.getState().settings.webdav.enabled).toBe(true));
    await waitFor(() => expect(loadSettings).toHaveBeenCalledTimes(2));
    expect(useSettingsStore.getState().settings.libraryColumns).toBe(5);
  });

  // These stores write their own copy of a list back whole when they save
  // (#8548): a copy loaded before the other window's change would revert it.
  test('reloads each store whose list another window changed, and only those', async () => {
    loadSettings.mockResolvedValue({
      ...readerWindow,
      customFonts: [{ id: 'font' }],
      customTextures: [{ id: 'texture' }],
      opdsCatalogs: [{ id: 'catalog' }],
      absServers: [{ id: 'server' }],
      customTranslators: [{ id: 'translator' }],
      translationPrompts: [{ id: 'prompt' }],
      customTTSServices: [{ id: 'voice' }],
    } as unknown as SystemSettings);
    renderHook(() => useSettingsSync());
    await receive();

    await waitFor(() => expect(loadSettings).toHaveBeenCalledTimes(1));
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    const { dictionaries, ...others } = reloads;
    for (const reload of Object.values(others)) expect(reload).toHaveBeenCalledTimes(1);
    expect(dictionaries).not.toHaveBeenCalled();

    loadSettings.mockResolvedValue(useSettingsStore.getState().settings);
    await receive();
    await waitFor(() => expect(loadSettings).toHaveBeenCalledTimes(2));
    expect(reloads.fonts).toHaveBeenCalledTimes(1);
  });

  // The font, texture and dictionary reloads read files; a catalog added
  // meanwhile would be saved over the adopted list by the stale OPDS store.
  test('reloads the stores that only copy a list before the ones that read files', async () => {
    reloads.fonts.mockImplementationOnce(() => new Promise<void>(() => {}));
    loadSettings.mockResolvedValue({
      ...readerWindow,
      customFonts: [{ id: 'font' }],
      opdsCatalogs: [{ id: 'catalog' }],
    } as unknown as SystemSettings);
    renderHook(() => useSettingsSync());
    await receive();

    await waitFor(() => expect(reloads.fonts).toHaveBeenCalled());
    expect(reloads.opds).toHaveBeenCalled();
  });

  test("a dictionary save from this window keeps the other window's dictionary order", async () => {
    const order = defaultDictionarySettings.providerOrder;
    const reordered = [...order].reverse();
    useSettingsStore.setState({
      settings: {
        ...readerWindow,
        customDictionaries: [],
        dictionarySettings: { ...defaultDictionarySettings, providerOrder: order },
      },
    });
    useCustomDictionaryStore.setState({ loadCustomDictionaries });
    await useCustomDictionaryStore.getState().loadCustomDictionaries(envConfig as never);
    loadSettings.mockResolvedValue({
      ...useSettingsStore.getState().settings,
      dictionarySettings: { ...defaultDictionarySettings, providerOrder: reordered },
    });
    renderHook(() => useSettingsSync());
    await receive();
    await waitFor(() => expect(loadSettings).toHaveBeenCalled());
    // The adoption awaits only promises here; a timer runs after all of them.
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));

    await useCustomDictionaryStore.getState().saveCustomDictionaries(envConfig as never);

    expect(saveSettings.mock.calls.at(-1)![0].dictionarySettings.providerOrder).toEqual(reordered);
  });

  test("drops this window's cached providers when another window switches one", async () => {
    // Disconnect and Connect in another window clear only that window's cache.
    const before = await createFileSyncProvider('dropbox', {});
    expect(await createFileSyncProvider('dropbox', {})).toBe(before);
    renderHook(() => useSettingsSync());

    await receive();
    await waitFor(() => expect(useSettingsStore.getState().settings.libraryColumns).toBe(5));
    expect(await createFileSyncProvider('dropbox', {})).toBe(before);

    await receive({
      cloudSyncProviders: {
        webdav: { enabled: true },
        googleDrive: { enabled: false },
        dropbox: { enabled: true },
      },
    });
    await waitFor(async () => expect(await createFileSyncProvider('dropbox', {})).not.toBe(before));
  });

  test('ignores a broadcast before this window has loaded its settings', async () => {
    useSettingsStore.setState({ settings: {} as SystemSettings });
    renderHook(() => useSettingsSync());
    await receive();

    expect(useSettingsStore.getState().settings).toEqual({});
  });

  // The settings were taken over, but the window kept its look (#8546).
  test('follows E-Ink Mode, also in its open books, and the language', async () => {
    const book = { defaultFontSize: 20, isEink: false };
    useReaderStore.setState({
      bookKeys: ['book-1'],
      viewStates: {
        'book-1': { key: 'book-1', isPrimary: true, viewSettings: { ...book } } as ViewState,
      },
    });
    useBookDataStore.setState({
      booksData: { book: { id: 'book', config: { viewSettings: { ...book } } } as BookData },
    });
    const changeElsewhere = async (globalViewSettings: object) => {
      loadSettings.mockResolvedValue({ ...onDisk, globalViewSettings } as SystemSettings);
      await receive();
    };
    const changeLanguage = vi.spyOn(i18n, 'changeLanguage');
    const look = () => ({
      eink: document.documentElement.dataset['eink'],
      book: useReaderStore.getState().getViewSettings('book-1'),
      language: changeLanguage.mock.lastCall?.[0],
    });
    renderHook(() => useSettingsSync());

    await changeElsewhere({ defaultFontSize: 16, isEink: true, uiLanguage: 'de' });
    await waitFor(() =>
      expect(look()).toEqual({ eink: 'true', book: { ...book, isEink: true }, language: 'de' }),
    );
    await changeElsewhere({ defaultFontSize: 16, isEink: false, uiLanguage: 'fr' });
    await waitFor(() => expect(look()).toEqual({ eink: 'false', book, language: 'fr' }));
    // Nothing is saved, which the other windows would follow in turn.
    expect(saveSettings).not.toHaveBeenCalled();
  });

  test("goes on when an open book's file can't be written", async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const saveConfig = vi.fn().mockRejectedValue(new Error('disk full'));
    const { saveConfig: savedConfig } = useBookDataStore.getState();
    const view = (key: string) =>
      ({ key, isPrimary: true, viewSettings: { isEink: false } }) as ViewState;
    useReaderStore.setState({
      bookKeys: ['one-1', 'two-1'],
      viewStates: { 'one-1': view('one-1'), 'two-1': view('two-1') },
    });
    useBookDataStore.setState({
      saveConfig,
      booksData: Object.fromEntries(
        ['one', 'two'].map((id) => [id, { id, config: { viewSettings: {} } } as BookData]),
      ),
    });
    loadSettings.mockResolvedValue({
      ...onDisk,
      globalViewSettings: { defaultFontSize: 16, isEink: true },
    } as SystemSettings);
    renderHook(() => useSettingsSync());

    await receive();
    await waitFor(() => expect(reloads.dictionaries).toHaveBeenCalled());

    const { getViewSettings } = useReaderStore.getState();
    expect(['one-1', 'two-1'].map((key) => getViewSettings(key)?.isEink)).toEqual([true, true]);
    expect(saveConfig).toHaveBeenCalledTimes(2);
    useBookDataStore.setState({ saveConfig: savedConfig });
  });

  describe('the theme saved by another window', () => {
    const saveElsewhere = (key: string, value: string | null) => {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
      window.dispatchEvent(new StorageEvent('storage', { key, newValue: value }));
    };
    const painted = () => document.documentElement.dataset['theme'];

    test('shows here, each page its own', () => {
      useThemeStore.getState().setThemeScope('library');
      renderHook(() => useSettingsSync());

      saveElsewhere('themeMode', 'dark');
      saveElsewhere('themeColor', 'sepia');
      expect(painted()).toBe('sepia-dark');
      saveElsewhere('libraryThemeMode', 'light');
      expect(painted()).toBe('sepia-light');
      saveElsewhere('themeMode', 'light');
      saveElsewhere('libraryThemeMode', 'dark');
      expect(painted()).toBe('sepia-dark');
      saveElsewhere('libraryThemeMode', null);
      expect(painted()).toBe('sepia-light');
    });

    test("leaves an open book alone when it is the library's", () => {
      saveElsewhere('themeMode', 'light');
      useThemeStore.getState().setThemeScope('reader');
      renderHook(() => useSettingsSync());
      saveElsewhere('themeMode', 'dark');
      const { themeCode } = useThemeStore.getState();

      saveElsewhere('libraryThemeMode', 'light');
      saveElsewhere('libraryThemeColor', 'sepia');

      expect(useThemeStore.getState().isDarkMode).toBe(true);
      expect(useThemeStore.getState().getScopedTheme('library').themeMode).toBe('light');
      expect(useThemeStore.getState().themeCode).toBe(themeCode);
    });
  });
});
