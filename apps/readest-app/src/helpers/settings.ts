import { ViewSettings } from '@/types/book';
import { SystemSettings } from '@/types/settings';
import { EnvConfigType } from '@/services/environment';
import { useBookDataStore } from '@/store/bookDataStore';
import { useReaderStore } from '@/store/readerStore';
import { useSettingsStore } from '@/store/settingsStore';
import { getStyles } from '@/utils/style';

/**
 * Resolve the effective background texture for the library page (issue #4743).
 * The library texture is stored separately from the reader's, but each field
 * falls back to the reader/global value when unset — so the bookshelf inherits
 * the current look until the user explicitly picks a library texture, then
 * decouples per-field. Returns a `ViewSettings` so it can be handed straight to
 * `useBackgroundTexture().applyBackgroundTexture`.
 */
export const getLibraryViewSettings = (settings: SystemSettings): ViewSettings => {
  // globalViewSettings can be absent on the very first renders — the store
  // starts as `{} as SystemSettings` until appService.loadSettings() runs — so
  // every read is optional and falls back to a no-texture default.
  const globalViewSettings = settings.globalViewSettings;
  return {
    ...globalViewSettings,
    backgroundTextureId:
      settings.libraryBackgroundTextureId ?? globalViewSettings?.backgroundTextureId ?? 'none',
    backgroundOpacity:
      settings.libraryBackgroundOpacity ?? globalViewSettings?.backgroundOpacity ?? 0.6,
    backgroundSize: settings.libraryBackgroundSize ?? globalViewSettings?.backgroundSize ?? 'cover',
  };
};

export type BackgroundTextureScope = 'library' | 'reader';

/**
 * Resolve the three background-texture fields for one scope of the Settings →
 * Theme picker (issue #5306). 'library' resolves exactly like the library page
 * (per-field inheritance, see getLibraryViewSettings); 'reader' reads the open
 * book's view settings when provided, else the global defaults.
 */
export const getBackgroundTextureSettings = (
  scope: BackgroundTextureScope,
  settings: SystemSettings,
  readerViewSettings?: ViewSettings,
): Pick<ViewSettings, 'backgroundTextureId' | 'backgroundOpacity' | 'backgroundSize'> => {
  const source =
    scope === 'library'
      ? getLibraryViewSettings(settings)
      : (readerViewSettings ?? settings.globalViewSettings);
  return {
    backgroundTextureId: source?.backgroundTextureId ?? 'none',
    backgroundOpacity: source?.backgroundOpacity ?? 0.6,
    backgroundSize: source?.backgroundSize ?? 'cover',
  };
};

export const saveViewSettings = async <K extends keyof ViewSettings>(
  envConfig: EnvConfigType,
  bookKey: string,
  key: K,
  value: ViewSettings[K],
  skipGlobal = false,
  applyStyles = true,
  isGlobal?: boolean,
) => {
  const { settings, setSettings, saveSettings } = useSettingsStore.getState();
  const { bookKeys, getView, getViewSettings, setViewSettings } = useReaderStore.getState();
  const { getConfig, setConfig, saveConfig } = useBookDataStore.getState();

  const applyViewSettings = (bookKey: string) => {
    const viewSettings = getViewSettings(bookKey);
    if (!bookKey || !viewSettings || viewSettings[key] === value) return false;
    viewSettings[key] = value;
    setViewSettings(bookKey, viewSettings);
    if (applyStyles) {
      const view = getView(bookKey);
      view?.renderer.setStyles?.(getStyles(viewSettings));
    }
    return true;
  };

  // Merge the changed key into the shared book config before saving it.
  // setViewSettings writes the config only for the primary view, so a
  // change made in a second view of the same book never reached the
  // config and a reload rebuilt the view without it (#8329). The rest
  // of the config, including primary-owned progress, stays as stored.
  const saveBookConfig = async (bookKey: string) => {
    const config = getConfig(bookKey);
    if (!config) return;
    const viewSettings: Partial<ViewSettings> = { ...config.viewSettings };
    viewSettings[key] = value;
    setConfig(bookKey, { viewSettings });
    await saveConfig(envConfig, bookKey, getConfig(bookKey) ?? config, settings);
  };

  const isSettingsGlobal = isGlobal ?? getViewSettings(bookKey)?.isGlobal ?? true;
  if (isSettingsGlobal && !skipGlobal) {
    // Build a NEW settings object (and a NEW globalViewSettings) so the
    // settingsStore subscriber that gates replica push fires — it compares
    // `state.settings !== prev.settings`, so an in-place mutation followed
    // by setSettings(same_ref) silently bypasses the publish path and
    // whitelisted writes (userStylesheet, userUIStylesheet) only ship
    // on the next unrelated setSettings call.
    const nextSettings: SystemSettings = {
      ...settings,
      globalViewSettings: { ...settings.globalViewSettings, [key]: value },
    };
    setSettings(nextSettings);

    const changedBooks = new Map<string, string>();
    for (const viewKey of bookKeys) {
      if (applyViewSettings(viewKey)) changedBooks.set(viewKey.split('-')[0]!, viewKey);
    }
    for (const viewKey of changedBooks.values()) {
      await saveBookConfig(viewKey);
    }
    await saveSettings(envConfig, nextSettings);
  } else if (bookKey) {
    // A per-book setting belongs to the book, so apply it to every open
    // view of the book. A view left stale would overwrite the saved
    // value on its next save.
    const bookId = bookKey.split('-')[0]!;
    const sameBookKeys = [
      ...new Set([bookKey, ...bookKeys.filter((viewKey) => viewKey.split('-')[0] === bookId)]),
    ];
    let changed = false;
    for (const viewKey of sameBookKeys) {
      changed = applyViewSettings(viewKey) || changed;
    }
    if (changed) await saveBookConfig(bookKey);
  }
};

export const saveSysSettings = async <K extends keyof SystemSettings>(
  envConfig: EnvConfigType,
  key: K,
  value: SystemSettings[K],
) => {
  const { settings, setSettings, saveSettings } = useSettingsStore.getState();
  if (settings[key] !== value) {
    settings[key] = value;
    setSettings(settings);
    await saveSettings(envConfig, settings);
  }
};
