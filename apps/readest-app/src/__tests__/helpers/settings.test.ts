// @vitest-environment node
import { describe, test, expect, beforeEach, vi } from 'vitest';

const getViewSettingsMock = vi.fn<(bookKey: string) => { isGlobal?: boolean } | undefined>(
  () => undefined,
);
const setViewSettingsMock = vi.fn();
const getViewMock = vi.fn(() => null);
const getViewStateMock = vi.fn<() => { isPrimary?: boolean } | undefined>(() => undefined);
let bookKeys: string[] = [];

vi.mock('@/store/readerStore', () => ({
  useReaderStore: {
    getState: () => ({
      bookKeys,
      getView: getViewMock,
      getViewState: getViewStateMock,
      getViewSettings: getViewSettingsMock,
      setViewSettings: setViewSettingsMock,
    }),
  },
}));

const getConfigMock = vi.fn<() => object | null>(() => null);
const saveConfigMock = vi.fn<() => Promise<void>>(async () => {});
vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: {
    getState: () => ({ getConfig: getConfigMock, saveConfig: saveConfigMock }),
  },
}));

const applyTranslationStyleMock = vi.fn();
vi.mock('@/utils/style', () => ({
  getStyles: vi.fn(() => ''),
  applyTranslationStyle: (viewSettings: ViewSettings) => applyTranslationStyleMock(viewSettings),
}));

import {
  getBackgroundTextureSettings,
  getLibraryViewSettings,
  saveViewSettings,
} from '@/helpers/settings';
import { useSettingsStore } from '@/store/settingsStore';
import type { EnvConfigType } from '@/services/environment';
import type { SystemSettings } from '@/types/settings';
import type { ViewSettings } from '@/types/book';

const envConfig = {} as EnvConfigType;

const makeSettings = (): SystemSettings =>
  ({
    globalViewSettings: { userStylesheet: '', userUIStylesheet: '' },
  }) as unknown as SystemSettings;

const makeTextureSettings = (overrides: Partial<SystemSettings> = {}): SystemSettings =>
  ({
    globalViewSettings: {
      backgroundTextureId: 'paper',
      backgroundOpacity: 0.6,
      backgroundSize: 'cover',
    },
    ...overrides,
  }) as unknown as SystemSettings;

beforeEach(() => {
  applyTranslationStyleMock.mockReset();
  getViewSettingsMock.mockReset();
  getViewSettingsMock.mockReturnValue(undefined);
  setViewSettingsMock.mockReset();
  bookKeys = [];
  getViewStateMock.mockReset().mockReturnValue(undefined);
  getConfigMock.mockReset().mockReturnValue(null);
  saveConfigMock.mockReset().mockResolvedValue(undefined);
  useSettingsStore.setState({
    settings: makeSettings(),
    setSettings: (s: SystemSettings) => useSettingsStore.setState({ settings: s }),
    saveSettings: vi.fn(async () => {}),
  } as unknown as ReturnType<typeof useSettingsStore.getState>);
});

describe('getLibraryViewSettings', () => {
  test('inherits the reader/global texture when no library override is set', () => {
    const result = getLibraryViewSettings(makeTextureSettings());

    expect(result.backgroundTextureId).toBe('paper');
    expect(result.backgroundOpacity).toBe(0.6);
    expect(result.backgroundSize).toBe('cover');
  });

  test('uses the library overrides when they are set', () => {
    const result = getLibraryViewSettings(
      makeTextureSettings({
        libraryBackgroundTextureId: 'none',
        libraryBackgroundOpacity: 0.3,
        libraryBackgroundSize: 'contain',
      }),
    );

    expect(result.backgroundTextureId).toBe('none');
    expect(result.backgroundOpacity).toBe(0.3);
    expect(result.backgroundSize).toBe('contain');
  });

  test("tolerates the store's initial empty settings (no globalViewSettings yet)", () => {
    // useSettingsStore starts as `{} as SystemSettings`; the library page's
    // texture effect can resolve before appService.loadSettings() populates it.
    // It must yield a usable "no texture" result instead of throwing.
    const result = getLibraryViewSettings({} as SystemSettings);

    expect(result.backgroundTextureId).toBe('none');
  });

  test('resolves each field independently — an unset field still inherits', () => {
    // Only the texture id is decoupled; opacity/size were never touched and
    // must keep tracking the reader/global values.
    const result = getLibraryViewSettings(
      makeTextureSettings({ libraryBackgroundTextureId: 'sand' }),
    );

    expect(result.backgroundTextureId).toBe('sand');
    expect(result.backgroundOpacity).toBe(0.6);
    expect(result.backgroundSize).toBe('cover');
  });
});

describe('getBackgroundTextureSettings', () => {
  test('library scope resolves like the library page, inheriting until decoupled', () => {
    expect(getBackgroundTextureSettings('library', makeTextureSettings())).toEqual({
      backgroundTextureId: 'paper',
      backgroundOpacity: 0.6,
      backgroundSize: 'cover',
    });
    expect(
      getBackgroundTextureSettings(
        'library',
        makeTextureSettings({ libraryBackgroundTextureId: 'sand' }),
      ).backgroundTextureId,
    ).toBe('sand');
  });

  test('reader scope uses the open book view settings when provided', () => {
    const readerViewSettings = {
      backgroundTextureId: 'moon',
      backgroundOpacity: 0.4,
      backgroundSize: 'auto',
    } as unknown as ViewSettings;

    expect(
      getBackgroundTextureSettings('reader', makeTextureSettings(), readerViewSettings),
    ).toEqual({
      backgroundTextureId: 'moon',
      backgroundOpacity: 0.4,
      backgroundSize: 'auto',
    });
  });

  test('reader scope falls back to global view settings when no book is open', () => {
    expect(getBackgroundTextureSettings('reader', makeTextureSettings())).toEqual({
      backgroundTextureId: 'paper',
      backgroundOpacity: 0.6,
      backgroundSize: 'cover',
    });
  });

  test('reader scope tolerates the initial empty settings', () => {
    expect(getBackgroundTextureSettings('reader', {} as SystemSettings)).toEqual({
      backgroundTextureId: 'none',
      backgroundOpacity: 0.6,
      backgroundSize: 'cover',
    });
  });
});

describe('saveViewSettings', () => {
  test('global write swaps the settings reference so replicaSettingsSync subscribers fire', async () => {
    // Mirrors the gating subscriber installed by replicaSettingsSync.initSettingsSync.
    // The publish path is bypassed entirely when this never fires, which is exactly
    // why the MiscPanel "Apply" button was failing to ship custom CSS to the server
    // until some unrelated setSettings call (e.g. dictionary provider toggle)
    // happened to create a new top-level reference and trigger a diff sweep.
    const referenceChanges: SystemSettings[] = [];
    const unsubscribe = useSettingsStore.subscribe((state, prev) => {
      if (state.settings && state.settings !== prev?.settings) {
        referenceChanges.push(state.settings);
      }
    });

    try {
      await saveViewSettings(envConfig, 'book-1', 'userStylesheet', 'body { color: red; }');
    } finally {
      unsubscribe();
    }

    expect(referenceChanges).toHaveLength(1);
    expect(referenceChanges[0]!.globalViewSettings.userStylesheet).toBe('body { color: red; }');
  });

  test('global write persists with the same new reference passed to setSettings', async () => {
    let savedSettings: SystemSettings | null = null;
    const saveSettingsMock = vi.fn(async (_env: EnvConfigType, s: SystemSettings) => {
      savedSettings = s;
    });
    useSettingsStore.setState({
      saveSettings: saveSettingsMock,
    } as unknown as ReturnType<typeof useSettingsStore.getState>);

    await saveViewSettings(envConfig, 'book-1', 'userUIStylesheet', '.app { background: black; }');

    expect(saveSettingsMock).toHaveBeenCalledTimes(1);
    expect(savedSettings!.globalViewSettings.userUIStylesheet).toBe('.app { background: black; }');
    expect(savedSettings).toBe(useSettingsStore.getState().settings);
  });

  test('per-book write (isGlobal=false) does not touch the global settings reference', async () => {
    getViewSettingsMock.mockImplementation(() => ({ isGlobal: false }));
    const initial = useSettingsStore.getState().settings;
    const referenceChanges: SystemSettings[] = [];
    const unsubscribe = useSettingsStore.subscribe((state, prev) => {
      if (state.settings && state.settings !== prev?.settings) {
        referenceChanges.push(state.settings);
      }
    });

    try {
      await saveViewSettings(envConfig, 'book-1', 'userStylesheet', 'body { color: blue; }');
    } finally {
      unsubscribe();
    }

    // Per-book writes go through applyViewSettings on the readerStore — they
    // must NOT publish global settings, otherwise per-book overrides would leak
    // into the cross-device globals.
    expect(referenceChanges).toHaveLength(0);
    expect(useSettingsStore.getState().settings).toBe(initial);
  });

  // Paragraph Mode copies the paragraph into the app's own document, styled by
  // the translation styles there: they must follow the setting, as the book does.
  // Another window's save makes this one re-read settings.json. A change in
  // memory whose save waits on the open books' config writes would be read
  // over with the old value (#8532).
  test('starts the global save before writing the open books', () => {
    bookKeys = ['book-1'];
    getViewSettingsMock.mockReturnValue({ isGlobal: true });
    getViewStateMock.mockReturnValue({ isPrimary: true });
    getConfigMock.mockReturnValue({});
    saveConfigMock.mockReturnValue(new Promise(() => {}));

    void saveViewSettings(envConfig, 'book-1', 'userStylesheet', 'p { color: red }');

    expect(useSettingsStore.getState().saveSettings).toHaveBeenCalledWith(
      envConfig,
      useSettingsStore.getState().settings,
    );
  });

  // What equals the global settings is left out of a book's file. Compared with
  // those from before the change, it was written there as the book's own.
  test('a change for all books is written to no open book as its own', async () => {
    bookKeys = ['book-1'];
    getViewSettingsMock.mockReturnValue({ isGlobal: true });
    getViewStateMock.mockReturnValue({ isPrimary: true });
    getConfigMock.mockReturnValue({});

    await saveViewSettings(envConfig, 'book-1', 'defaultFontSize', 24);

    const [, , , settings] = saveConfigMock.mock.calls[0] as unknown as unknown[];
    expect(settings).toMatchObject({ globalViewSettings: { defaultFontSize: 24 } });
  });

  // A second change can start meanwhile. A book still without the first one would then be saved
  // with the old value, as its own.
  test('a change for all books is in every open book before the first is saved', () => {
    bookKeys = ['book-1', 'book-2'];
    getViewSettingsMock.mockImplementation(() => ({ isGlobal: true }));
    getViewStateMock.mockReturnValue({ isPrimary: true });
    getConfigMock.mockReturnValue({});
    saveConfigMock.mockReturnValue(new Promise(() => {}));

    void saveViewSettings(envConfig, 'book-1', 'defaultFontSize', 24);

    expect(setViewSettingsMock.mock.calls).toEqual(
      bookKeys.map((key) => [key, { isGlobal: true, defaultFontSize: 24 }]),
    );
  });

  test('an open book that can’t be saved doesn’t keep the others from it', async () => {
    bookKeys = ['book-1', 'book-2'];
    getViewSettingsMock.mockImplementation(() => ({ isGlobal: true }));
    getViewStateMock.mockReturnValue({ isPrimary: true });
    getConfigMock.mockReturnValue({});
    saveConfigMock.mockRejectedValueOnce(new Error('disk full'));

    const saving = saveViewSettings(envConfig, 'book-1', 'defaultFontSize', 24);

    await expect(saving).rejects.toThrow('disk full');
    expect((saveConfigMock.mock.calls as unknown[][]).map(([, key]) => key)).toEqual(bookKeys);
  });

  test('refreshes the translation styles of the app document', async () => {
    getViewSettingsMock.mockImplementation(
      () => ({ isGlobal: false, hideEmbeddedTranslation: false }) as Partial<ViewSettings>,
    );

    await saveViewSettings(envConfig, 'book-1', 'hideEmbeddedTranslation', true);

    expect(applyTranslationStyleMock).toHaveBeenCalledWith(
      expect.objectContaining({ hideEmbeddedTranslation: true }),
    );
  });

  test('a caller can save globally from a per-book scope', async () => {
    // The app has one UI language; a per-book value was lost on the reload
    // that a direction change triggers, so Arabic picked in a book never stuck.
    getViewSettingsMock.mockImplementation(() => ({ isGlobal: false }));

    await saveViewSettings(envConfig, 'book-1', 'uiLanguage', 'ar', false, false, true);

    expect(useSettingsStore.getState().settings.globalViewSettings.uiLanguage).toBe('ar');
  });
});
