// @vitest-environment node
import { describe, test, expect, beforeEach, vi } from 'vitest';

const getViewSettingsMock = vi.fn<
  (bookKey: string) => { isGlobal?: boolean; allowScript?: boolean } | undefined
>(() => undefined);
const setViewSettingsMock = vi.fn();
const getViewMock = vi.fn(() => null);
const getViewStateMock = vi.fn<(bookKey: string) => { isPrimary: boolean } | undefined>(
  () => undefined,
);
let bookKeysMock: string[] = [];
const getConfigMock = vi.fn<(bookKey: string) => BookConfig | null>(() => null);
const setConfigMock = vi.fn<(bookKey: string, partial: Partial<BookConfig>) => void>();
const saveConfigMock = vi.fn<
  (
    env: EnvConfigType,
    bookKey: string,
    config: BookConfig,
    settings: SystemSettings,
  ) => Promise<void>
>(async () => {});

vi.mock('@/store/readerStore', () => ({
  useReaderStore: {
    getState: () => ({
      bookKeys: bookKeysMock,
      getView: getViewMock,
      getViewState: getViewStateMock,
      getViewSettings: getViewSettingsMock,
      setViewSettings: setViewSettingsMock,
    }),
  },
}));

vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: {
    getState: () => ({
      getConfig: getConfigMock,
      setConfig: setConfigMock,
      saveConfig: saveConfigMock,
    }),
  },
}));

vi.mock('@/utils/style', () => ({
  getStyles: vi.fn(() => ''),
}));

import {
  getBackgroundTextureSettings,
  getLibraryViewSettings,
  saveViewSettings,
} from '@/helpers/settings';
import { useSettingsStore } from '@/store/settingsStore';
import type { EnvConfigType } from '@/services/environment';
import type { SystemSettings } from '@/types/settings';
import type { BookConfig, ViewSettings } from '@/types/book';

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
  getViewSettingsMock.mockReset();
  getViewSettingsMock.mockReturnValue(undefined);
  setViewSettingsMock.mockReset();
  getViewStateMock.mockReset();
  getViewStateMock.mockReturnValue(undefined);
  bookKeysMock = [];
  getConfigMock.mockReset();
  getConfigMock.mockReturnValue(null);
  setConfigMock.mockReset();
  saveConfigMock.mockReset();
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

  test('per-book write from a secondary view saves the shared book config', async () => {
    // #8329: the same book open twice. Turning on Allow JavaScript in the
    // second view saved nothing, so the reload rebuilt the view from the
    // old config and the switch was off again.
    const primarySettings = { isGlobal: false, allowScript: false };
    const secondarySettings = { isGlobal: false, allowScript: false };
    bookKeysMock = ['bookid-primary', 'bookid-secondary'];
    getViewSettingsMock.mockImplementation((bookKey: string) =>
      bookKey.endsWith('primary') ? primarySettings : secondarySettings,
    );
    getViewStateMock.mockImplementation((bookKey: string) => ({
      isPrimary: bookKey.endsWith('primary'),
    }));
    const config: BookConfig = {
      progress: [3, 10],
      location: 'cfi-primary',
      viewSettings: { allowScript: false, defaultFontSize: 16 },
    };
    getConfigMock.mockImplementation(() => config);
    setConfigMock.mockImplementation((_bookKey: string, partial: Partial<BookConfig>) => {
      config.viewSettings = { ...config.viewSettings, ...partial.viewSettings };
    });

    await saveViewSettings(envConfig, 'bookid-secondary', 'allowScript', true, true, false);

    expect(saveConfigMock).toHaveBeenCalledTimes(1);
    const savedConfig = saveConfigMock.mock.calls[0]![2];
    expect(savedConfig.viewSettings?.allowScript).toBe(true);
    expect(savedConfig.viewSettings?.defaultFontSize).toBe(16);
    // The primary view owns progress and location; a secondary save must
    // not overwrite them.
    expect(savedConfig.progress).toEqual([3, 10]);
    expect(savedConfig.location).toBe('cfi-primary');
    expect(primarySettings.allowScript).toBe(true);
    expect(secondarySettings.allowScript).toBe(true);
  });

  test('a caller can save globally from a per-book scope', async () => {
    // The app has one UI language; a per-book value was lost on the reload
    // that a direction change triggers, so Arabic picked in a book never stuck.
    getViewSettingsMock.mockImplementation(() => ({ isGlobal: false }));

    await saveViewSettings(envConfig, 'book-1', 'uiLanguage', 'ar', false, false, true);

    expect(useSettingsStore.getState().settings.globalViewSettings.uiLanguage).toBe('ar');
  });
});
