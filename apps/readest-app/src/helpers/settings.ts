import { ViewSettings } from '@/types/book';
import { SystemSettings } from '@/types/settings';
import { EnvConfigType } from '@/services/environment';
import { useBookDataStore } from '@/store/bookDataStore';
import { useReaderStore } from '@/store/readerStore';
import { useSettingsStore } from '@/store/settingsStore';
import { BOOK_SETTINGS } from '@/utils/bookSettings';
import { applyTranslationStyle, getStyles } from '@/utils/style';
import { pickNewerUserStylesheets, type UserStylesheets } from '@/utils/userStylesheets';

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
  const { bookKeys, getView, getViewState, getViewSettings, setViewSettings } =
    useReaderStore.getState();
  const { getConfig, saveConfig } = useBookDataStore.getState();

  const applyViewSettings = async (bookKeys: string[]) => {
    const toSave: string[] = [];
    for (const bookKey of bookKeys) {
      const viewSettings = getViewSettings(bookKey);
      if (!viewSettings || viewSettings[key] === value) continue;
      viewSettings[key] = value;
      setViewSettings(bookKey, viewSettings);
      if (applyStyles) {
        const view = getView(bookKey);
        view?.renderer.setStyles?.(getStyles(viewSettings));
        // Paragraph Mode shows its paragraph in the app's document, under these.
        applyTranslationStyle(viewSettings);
      }
      const isBookSetting = (BOOK_SETTINGS as readonly string[]).includes(key);
      if (getViewState(bookKey)?.isPrimary || isBookSetting) toSave.push(bookKey);
    }
    // A book's file leaves out what equals the settings for all books. Compared with those from
    // before this change, or before every open book has it, the change would go in as its own.
    const { settings } = useSettingsStore.getState();
    await Promise.all(
      toSave.map((bookKey) => {
        const config = getConfig(bookKey);
        return config && saveConfig(envConfig, bookKey, config, settings);
      }),
    );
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

    // Start the save with the change, not after the open books' config writes:
    // a window re-reads settings.json when another window saves (#8532), and
    // must find this change there.
    await Promise.all([saveSettings(envConfig, nextSettings), applyViewSettings(bookKeys)]);
  } else if (bookKey) {
    await applyViewSettings([bookKey]);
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

/** A pull is for one pane of a book: gives the CSS it brought to the book's other panes. */
export const shareStylesheets = (bookKey: string, stylesheets: UserStylesheets) => {
  const { bookKeys, getView, getViewSettings, setViewSettings } = useReaderStore.getState();
  const id = bookKey.split('-')[0];
  for (const key of bookKeys.filter((key) => key !== bookKey && key.split('-')[0] === id)) {
    const settings = getViewSettings(key);
    const newer = settings && pickNewerUserStylesheets(settings, stylesheets, {});
    if (!newer) continue;
    const viewSettings = { ...settings, ...newer };
    setViewSettings(key, viewSettings);
    getView(key)?.renderer.setStyles?.(getStyles(viewSettings));
  }
};
