import { create } from 'zustand';
import { EnvConfigType, isTauriAppPlatform } from '@/services/environment';
import {
  CJK_SANS_SERIF_FONTS,
  CJK_SERIF_FONTS,
  FALLBACK_FONTS,
  MONOSPACE_FONTS,
  SANS_SERIF_FONTS,
  SERIF_FONTS,
} from '@/services/constants';
import type { ViewSettings } from '@/types/book';
import type { AppService } from '@/types/system';
import {
  CustomFont,
  createCustomFont,
  createFontFamily,
  getFontFormat,
  getFontId,
  getMimeType,
  getNamedFonts,
  mountCustomFont,
} from '@/styles/fonts';
import { readAndClose } from '@/utils/file';
import { joinScannedPath } from '@/utils/path';
import { useSettingsStore } from './settingsStore';
import { getReplicaPersistEnv } from '@/services/sync/replicaPersist';
import { publishReplicaDelete, publishReplicaUpsert } from '@/services/sync/replicaPublish';
import { queueReplicaBinaryDelete } from '@/services/sync/replicaBinaryUpload';
import { FONT_KIND } from '@/services/sync/adapters/font';
import { computeFontContentId, scanFontFolder } from '@/services/fontService';
import { migrateLegacyReplicas } from '@/services/sync/migrateLegacy';

const publishFontUpsert = (font: CustomFont): void => {
  if (!font.contentId) return;
  void publishReplicaUpsert(FONT_KIND, font, font.contentId, font.reincarnation);
};

const publishFontDelete = (font: CustomFont): void => {
  if (!font.contentId) return;
  void publishReplicaDelete(FONT_KIND, font.contentId);
  void queueReplicaBinaryDelete(FONT_KIND, font);
};

interface FontStoreState {
  fonts: CustomFont[];
  /**
   * The fonts of each of `settings.fontFolders`: `null` when the folder can't
   * be read, no entry until it has been. Kept apart from `fonts`, which are the
   * ones Readest owns: it saves, syncs and deletes only those.
   */
  folderFonts: Record<string, CustomFont[] | null>;
  /** The ones of them that books use, read into memory. */
  loadedFolderFonts: CustomFont[];
  loading: boolean;

  setFonts: (fonts: CustomFont[]) => void;
  addFont: (path: string, options?: Partial<Omit<CustomFont, 'id' | 'path'>>) => CustomFont;
  removeFont: (id: string) => boolean;
  updateFont: (id: string, updates: Partial<CustomFont>) => boolean;
  getFont: (id: string) => CustomFont | undefined;
  getAllFonts: () => CustomFont[];
  getAvailableFonts: () => CustomFont[];
  clearAllFonts: () => void;

  /** Look up a local font by its cross-device contentId. */
  findByContentId: (contentId: string) => CustomFont | undefined;
  /**
   * Add a remote-sourced font from a replica pull WITHOUT republishing.
   * The placeholder lands with `unavailable: true`; the binary download
   * handler clears the flag on completion.
   */
  applyRemoteFont: (font: CustomFont) => void;
  /**
   * Soft-delete by contentId, skipping the publish call. `deletedAt` keeps a
   * peer's delete time, so a later re-import still wins over it.
   */
  softDeleteByContentId: (contentId: string, deletedAt?: number) => void;
  /** Clear the placeholder unavailable flag once binaries land on disk. */
  markAvailableByContentId: (contentId: string) => void;
  /**
   * Full activation path for a remote-pulled font once its binary has
   * landed on disk: clear the `unavailable` flag, load the file into a
   * blob URL, and inject the `@font-face` rule so the family is
   * actually rendered. Manual imports get this for free in
   * `CustomFonts.tsx`; auto-download needs the same plumbing or the
   * font appears in the UI but renders in a fallback face.
   */
  activateFontByContentId: (envConfig: EnvConfigType, contentId: string) => Promise<void>;

  /** With `keep`, for whoever holds on to the URL, it stays when the settings use other fonts. */
  loadFont: (envConfig: EnvConfigType, fontId: string, keep?: boolean) => Promise<CustomFont>;
  loadFonts: (envConfig: EnvConfigType, fontIds: string[]) => Promise<CustomFont[]>;
  loadAllFonts: (envConfig: EnvConfigType) => Promise<CustomFont[]>;
  /** Reads the imported fonts that the settings use or name, or that a chapter names. */
  loadUsedFonts: (
    envConfig: EnvConfigType,
    viewSettings: ViewSettings,
    ...chapters: Document[]
  ) => Promise<void>;
  /**
   * Lets go of the loaded fonts that neither the app nor an open book uses any more
   * (#9870). The last few stay for a reader who goes back and forth between them: the
   * WebView can hold on to a font for long, so reading one again costs its memory again.
   */
  letGoOfUnusedFonts: (...openBooks: (ViewSettings | null)[]) => void;
  unloadFont: (fontId: string) => boolean;
  unloadAllFonts: () => void;

  getFontFamilies: () => string[];
  getLoadedFonts: () => CustomFont[];
  isFontLoaded: (fontId: string) => boolean;

  scanFontFolders: (appService: AppService, folders: string[]) => Promise<void>;
  /** Reads the fonts of `families` that a scan found, for a book that uses them. */
  loadFolderFonts: (appService: AppService, families: string[]) => Promise<void>;

  loadCustomFonts: (envConfig: EnvConfigType) => Promise<void>;
  saveCustomFonts: (envConfig: EnvConfigType) => Promise<void>;
}

function toSettingsFont(font: CustomFont): CustomFont {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { blobUrl, loaded, error, ...settingsFont } = font;
  return settingsFont;
}

const letGoOfFont = (font: CustomFont) => {
  URL.revokeObjectURL(font.blobUrl!);
  document.getElementById(`custom-font-${font.id}`)?.remove();
};

/**
 * Lets go of the loaded fonts that `folderFonts` no longer lists as they were
 * read. A folder that can't be read right now keeps the ones it has.
 */
const keepListedFonts = (loaded: CustomFont[], folderFonts: FontStoreState['folderFonts']) =>
  loaded.filter((font) => {
    const listed = Object.entries(folderFonts).some(([folder, fonts]) =>
      fonts
        ? fonts.some(({ id, byteSize }) => id === font.id && byteSize === font.byteSize)
        : font.path.startsWith(joinScannedPath(folder, '')),
    );
    if (!listed) letGoOfFont(font);
    return listed;
  });

/** Tells whether any of `settings` selects the family of a font. */
const createFontSelector = (...settings: (ViewSettings | null | undefined)[]) => {
  const selected = settings.flatMap((viewSettings) => {
    if (!viewSettings) return [];
    const { serifFont, sansSerifFont, monospaceFont, defaultCJKFont } = viewSettings;
    const { fallbackFonts = [] } = viewSettings;
    return [serifFont, sansSerifFont, monospaceFont, defaultCJKFont, ...fallbackFonts];
  });
  // The font lists go on with these (buildFontFamilyLists).
  selected.push(...SERIF_FONTS, ...SANS_SERIF_FONTS, ...MONOSPACE_FONTS, ...FALLBACK_FONTS);
  selected.push(...CJK_SERIF_FONTS, ...CJK_SANS_SERIF_FONTS);
  const families = new Set(selected.map((name) => name?.toLowerCase()));
  return (font: CustomFont) =>
    families.has(createFontFamily(font.family || font.name).toLowerCase());
};

// The imported fonts that a chapter or a stylesheet asked for, or whose URL a book got.
const keptFonts = new Set<string>();

// The fonts in use, then those used before them, last ones first.
let recentFonts: string[] = [];
const MAX_UNUSED_FONTS = 3;

// What is being read right now, so nothing is read twice at once.
const scanningFolders = new Set<string>();
const loadingFolderFonts = new Set<string>();
const loadingFonts = new Map<string, Promise<CustomFont>>();

export const useCustomFontStore = create<FontStoreState>((set, get) => ({
  fonts: [],
  folderFonts: {},
  loadedFolderFonts: [],
  loading: false,

  setFonts: (fonts) => set({ fonts }),
  addFont: (path, options) => {
    const font = createCustomFont(path, options);
    // The id comes from the name, which the weights of a family can share: in
    // Chinese a font goes by its family name alone (#7913).
    const isOtherFace = ({ weight = font.weight, style = font.style }: CustomFont) =>
      weight !== font.weight || style !== font.style;
    if (get().fonts.some((f) => f.id === font.id && isOtherFace(f))) {
      font.id = getFontId(`${font.name} ${font.weight} ${font.style}`);
    }
    // A font pulled from another device sits under a random id: match it by its
    // contentId, so importing the file fills the placeholder in (#9441).
    const sameId = get().fonts.find((f) => f.id === font.id);
    const sameFile = !sameId && font.contentId ? get().findByContentId(font.contentId) : undefined;
    const existingFont = sameId ?? sameFile;
    if (existingFont) {
      // Re-import of an existing font. Under CRDT remove-wins, a plain
      // upsert can't revive a server-side tombstone — the next pull would
      // re-apply the delete and the font silently disappears while logged
      // into cloud sync (issue #4410). Mint a reincarnation token so the
      // row surfaces as alive on every device's next pull. Covers both
      // re-import after a local delete and re-import while the entry is
      // still live but another device tombstoned the row (the token is
      // inert when there's no tombstone). Preserve any existing token
      // instead of churning a new one on each import. Mirrors
      // dictionaryService's reincarnation logic.
      const shouldMintReincarnation =
        !!font.contentId &&
        !existingFont.reincarnation &&
        (!!existingFont.deletedAt || existingFont.contentId === font.contentId);
      const reincarnation =
        font.reincarnation ??
        (shouldMintReincarnation
          ? Math.random().toString(36).slice(2)
          : existingFont.reincarnation);
      get().updateFont(existingFont.id, {
        ...font,
        id: existingFont.id,
        // Names are parsed in the UI language: a listed font keeps the ones its
        // other weights are listed under.
        ...(sameFile && !sameFile.deletedAt && { name: sameFile.name, family: sameFile.family }),
        path: font.path,
        downloadedAt: Date.now(),
        deletedAt: undefined,
        unavailable: undefined,
        reincarnation,
        loaded: false,
        blobUrl: undefined,
        error: undefined,
      });
      set((state) => ({
        fonts: [...state.fonts],
      }));
      const refreshed = get().getFont(existingFont.id) ?? existingFont;
      publishFontUpsert(refreshed);
      return refreshed;
    }

    const newFont = {
      ...font,
      downloadedAt: Date.now(),
    };

    set((state) => ({
      fonts: [...state.fonts, newFont],
    }));

    publishFontUpsert(newFont);
    return newFont;
  },

  removeFont: (id) => {
    const font = get().getFont(id);
    if (!font) return false;

    if (font.blobUrl) {
      URL.revokeObjectURL(font.blobUrl);
    }

    const result = get().updateFont(id, {
      deletedAt: Date.now(),
      blobUrl: undefined,
      loaded: false,
      error: undefined,
    });
    set((state) => ({
      fonts: [...state.fonts],
    }));
    publishFontDelete(font);
    return result;
  },

  updateFont: (id, updates) => {
    const state = get();
    const fontIndex = state.fonts.findIndex((font) => font.id === id);

    if (fontIndex === -1) return false;

    set((state) => ({
      fonts: state.fonts.map((font, index) =>
        index === fontIndex ? { ...font, ...updates } : font,
      ),
    }));

    return true;
  },

  findByContentId: (contentId) =>
    contentId ? get().fonts.find((f) => f.contentId === contentId) : undefined,

  applyRemoteFont: (font) => {
    set((state) => {
      const existingIdx = state.fonts.findIndex((f) => f.id === font.id);
      const fonts =
        existingIdx >= 0
          ? state.fonts.map((f, i) => (i === existingIdx ? { ...font, deletedAt: undefined } : f))
          : [...state.fonts, font];
      return { fonts };
    });
    const env = getReplicaPersistEnv();
    if (env) void get().saveCustomFonts(env);
  },

  softDeleteByContentId: (contentId, deletedAt = Date.now()) => {
    const target = get().fonts.find((f) => f.contentId === contentId && !f.deletedAt);
    if (!target) return;
    set((state) => ({
      fonts: state.fonts.map((f) =>
        f.id === target.id ? { ...f, deletedAt, blobUrl: undefined, loaded: false } : f,
      ),
    }));
    if (target.blobUrl) URL.revokeObjectURL(target.blobUrl);
    const env = getReplicaPersistEnv();
    if (env) void get().saveCustomFonts(env);
  },

  markAvailableByContentId: (contentId) => {
    set((state) => ({
      fonts: state.fonts.map((f) =>
        f.contentId === contentId ? { ...f, unavailable: undefined } : f,
      ),
    }));
    const env = getReplicaPersistEnv();
    if (env) void get().saveCustomFonts(env);
  },

  activateFontByContentId: async (envConfig, contentId) => {
    get().markAvailableByContentId(contentId);
    const target = get().fonts.find((f) => f.contentId === contentId && !f.deletedAt);
    if (!target) return;
    try {
      const loaded = await get().loadFont(envConfig, target.id);
      if (typeof document !== 'undefined') {
        mountCustomFont(document, loaded);
      }
      const env = getReplicaPersistEnv();
      if (env) await get().saveCustomFonts(env);
    } catch (err) {
      console.warn('activateFontByContentId failed', contentId, err);
    }
  },

  getFont: (id) => {
    return get().fonts.find((font) => font.id === id);
  },

  getAllFonts: () => {
    return get().fonts;
  },

  getAvailableFonts: () => {
    return get().fonts.filter((font) => !font.deletedAt);
  },

  clearAllFonts: () => {
    const { fonts } = get();
    fonts.forEach((font) => {
      if (font.blobUrl) {
        URL.revokeObjectURL(font.blobUrl);
      }
    });

    set({ fonts: [] });
  },

  loadFont: async (envConfig, fontId, keep) => {
    const font = get().getFont(fontId);
    if (keep) keptFonts.add(fontId);

    if (!font) {
      throw new Error(`Font with id "${fontId}" not found`);
    }

    if (font.deletedAt) {
      throw new Error(`Font "${font.name}" has been deleted`);
    }

    if (font.loaded && font.blobUrl && !font.error) {
      return font;
    }

    const read = async () => {
      try {
        const appService = await envConfig.getAppService();
        get().updateFont(fontId, {
          loaded: false,
          error: undefined,
        });

        const fontFile = await appService.openFile(font.path, 'Fonts');

        const format = getFontFormat(font.path);
        const mimeType = getMimeType(format);
        const blob = new Blob([await readAndClose(fontFile)], { type: mimeType });
        const blobUrl = URL.createObjectURL(blob);

        get().updateFont(fontId, {
          blobUrl,
          loaded: true,
          error: undefined,
        });

        const updatedFont = get().getFont(fontId)!;
        return updatedFont;
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : 'Unknown error';
        get().updateFont(fontId, {
          loaded: false,
          error: errorMessage,
          blobUrl: undefined,
        });

        throw error;
      }
    };
    const loading = loadingFonts.get(font.path) ?? read();
    loadingFonts.set(font.path, loading);
    return loading.finally(() => loadingFonts.delete(font.path));
  },

  loadFonts: async (envConfig, fontIds) => {
    set({ loading: true });
    try {
      const results = await Promise.allSettled(fontIds.map((id) => get().loadFont(envConfig, id)));

      return results
        .filter(
          (result): result is PromiseFulfilledResult<CustomFont> => result.status === 'fulfilled',
        )
        .map((result) => result.value);
    } finally {
      set({ loading: false });
    }
  },

  loadAllFonts: async (envConfig) => {
    // Cloud-only fonts have no file on disk until the user downloads them.
    const fontIds = get()
      .getAvailableFonts()
      .filter((font) => !font.unavailable)
      .map((font) => font.id);
    return await get().loadFonts(envConfig, fontIds);
  },

  loadUsedFonts: async (envConfig, viewSettings, ...chapters) => {
    const unread = get()
      .getAvailableFonts()
      .filter((font) => !font.loaded && !font.unavailable && !font.error);
    if (!unread.length) return;
    const { userStylesheet, userUIStylesheet } = viewSettings;
    const isSelected = createFontSelector(viewSettings);
    const names = [...chapters.map(getNamedFonts), userStylesheet, userUIStylesheet]
      .join()
      .toLowerCase();
    const used = unread.filter((font) => {
      if (isSelected(font)) return true;
      const family = createFontFamily(font.family || font.name).toLowerCase();
      if (!names.includes(family)) return false;
      keptFonts.add(font.id);
      return true;
    });
    if (used.length) {
      await get().loadFonts(
        envConfig,
        used.map((font) => font.id),
      );
    }
  },

  letGoOfUnusedFonts: (...openBooks) => {
    const { fonts, loadedFolderFonts, updateFont } = get();
    // The web app's font lists need the files of all imported fonts.
    const imported = isTauriAppPlatform()
      ? fonts.filter((font) => font.loaded && !keptFonts.has(font.id))
      : [];
    const { globalViewSettings } = useSettingsStore.getState().settings;
    const isSelected = createFontSelector(globalViewSettings, ...openBooks);
    const loaded = [...loadedFolderFonts, ...imported];
    const used = loaded.filter(isSelected).map((font) => font.id);
    recentFonts = [...new Set([...used, ...recentFonts])].slice(0, used.length + MAX_UNUSED_FONTS);
    const unused = loaded.filter((font) => !recentFonts.includes(font.id));
    if (!unused.length) return;
    unused.forEach(letGoOfFont);
    set({ loadedFolderFonts: loadedFolderFonts.filter((font) => !unused.includes(font)) });
    imported
      .filter((font) => unused.includes(font))
      .forEach((font) => updateFont(font.id, { loaded: false, blobUrl: undefined }));
  },

  unloadFont: (fontId) => {
    const font = get().getFont(fontId);

    if (font?.blobUrl) {
      URL.revokeObjectURL(font.blobUrl);
    }

    return get().updateFont(fontId, {
      blobUrl: undefined,
      loaded: false,
      error: undefined,
    });
  },

  unloadAllFonts: () => {
    const fonts = get().getAllFonts();

    fonts.forEach((font) => {
      if (font.blobUrl) {
        URL.revokeObjectURL(font.blobUrl);
      }
    });

    fonts.forEach((font) => {
      get().updateFont(font.id, {
        blobUrl: undefined,
        loaded: false,
        error: undefined,
      });
    });
  },

  getFontFamilies: () => {
    const folderFonts = Object.values(get().folderFonts).flatMap((fonts) => fonts ?? []);
    return get()
      .getAvailableFonts()
      .filter((font) => !font.unavailable && !font.error)
      .concat(folderFonts)
      .map((font) => font.family || font.name)
      .filter((value, index, self) => self.indexOf(value) === index)
      .sort((a, b) => a.localeCompare(b));
  },

  getLoadedFonts: () => {
    return get()
      .getAvailableFonts()
      .filter((font) => font.loaded && !font.error)
      .concat(get().loadedFolderFonts);
  },

  isFontLoaded: (fontId) => {
    const font = get().getFont(fontId);
    return font?.loaded === true && !font.error && !font.deletedAt;
  },

  scanFontFolders: async (appService, folders) => {
    const entries = Object.entries(get().folderFonts);
    const kept = entries.filter(([folder]) => folders.includes(folder));
    if (kept.length < entries.length) {
      const folderFonts = Object.fromEntries(kept);
      const loadedFolderFonts = keepListedFonts(get().loadedFolderFonts, folderFonts);
      set({ folderFonts, loadedFolderFonts });
    }

    await Promise.all(
      folders.map(async (folder) => {
        if (scanningFolders.has(folder)) return;
        scanningFolders.add(folder);
        try {
          const known = get().folderFonts[folder];
          if (known === undefined) await appService.allowPathsInScopes?.([folder], true);
          const fonts = await scanFontFolder(appService, folder, known ?? []).catch((error) => {
            console.warn('Failed to read font folder', folder, error);
            return null;
          });
          const unchanged =
            known === fonts ||
            (known?.length === fonts?.length && fonts?.every((font, i) => font === known?.[i]));
          const { fontFolders } = useSettingsStore.getState().settings;
          if (unchanged || !fontFolders?.includes(folder)) return;
          const folderFonts = { ...get().folderFonts, [folder]: fonts };
          const loadedFolderFonts = keepListedFonts(get().loadedFolderFonts, folderFonts);
          set({ folderFonts, loadedFolderFonts });
        } finally {
          scanningFolders.delete(folder);
        }
      }),
    );
  },

  loadFolderFonts: async (appService, families) => {
    const listed = Object.values(get().folderFonts).flatMap((fonts) => fonts ?? []);
    // One folder can be inside another.
    const wanted = [...new Map(listed.map((font) => [font.id, font])).values()].filter(
      (font) =>
        families.includes(font.family || font.name) &&
        !loadingFolderFonts.has(font.id) &&
        !get().loadedFolderFonts.some((loaded) => loaded.id === font.id),
    );
    wanted.forEach((font) => loadingFolderFonts.add(font.id));
    const loaded = await Promise.all(
      wanted.map(async (font) => {
        try {
          const file = await appService.openFile(font.path, 'None');
          const type = getMimeType(getFontFormat(font.path));
          const blobUrl = URL.createObjectURL(new Blob([await readAndClose(file)], { type }));
          return [{ ...font, blobUrl, loaded: true }];
        } catch (error) {
          console.warn('Failed to load font', font.path, error);
          // Off the list until the next scan, which has the books ask again.
          set(({ folderFonts }) => ({
            folderFonts: Object.fromEntries(
              Object.entries(folderFonts).map(([folder, fonts]) => [
                folder,
                fonts && fonts.filter(({ id }) => id !== font.id),
              ]),
            ),
          }));
          return [];
        }
      }),
    );
    // A folder may have been removed, or a file replaced, in the meantime.
    const loadedFolderFonts = keepListedFonts(
      [...get().loadedFolderFonts, ...loaded.flat()],
      get().folderFonts,
    );
    wanted.forEach((font) => loadingFolderFonts.delete(font.id));
    if (loadedFolderFonts.length === get().loadedFolderFonts.length) return;
    loadedFolderFonts.forEach((font) => mountCustomFont(document, font));
    set({ loadedFolderFonts });
  },

  loadCustomFonts: async (envConfig) => {
    try {
      const { settings } = useSettingsStore.getState();
      const currentFonts = get().fonts;
      if (settings?.customFonts) {
        const fonts = settings.customFonts.map((font) => {
          const existingFont = currentFonts.find((f) => f.id === font.id);
          return {
            ...font,
            loaded: existingFont?.loaded || false,
            error: undefined, // another try
            blobUrl: existingFont?.blobUrl,
          };
        });
        set({ fonts });
        // The app's font lists don't need the files (useFontPreviews).
        if (isTauriAppPlatform()) {
          await get().loadUsedFonts(envConfig, settings.globalViewSettings);
        } else {
          await get().loadAllFonts(envConfig);
        }
        // Mount @font-face on the main document so settings UI / library
        // chrome can render in the actual face. The Reader mounts again
        // into book documents on top of this; mountCustomFont keys by
        // font id so the second call is an idempotent update.
        if (typeof document !== 'undefined') {
          for (const font of get().getLoadedFonts()) {
            mountCustomFont(document, font);
          }
        }
      }
    } catch (error) {
      console.error('Failed to load custom fonts settings:', error);
    }
  },

  saveCustomFonts: async (envConfig) => {
    try {
      const { settings, setSettings, saveSettings } = useSettingsStore.getState();
      const { fonts } = get();
      settings.customFonts = fonts.map(toSettingsFont);
      setSettings(settings);
      saveSettings(envConfig, settings);
    } catch (error) {
      console.error('Failed to save custom fonts settings:', error);
      throw error;
    }
  },
}));

/**
 * Look up a font by its cross-device contentId, falling back to the
 * persisted `settings.customFonts` when the in-memory store is empty.
 * The pull-side orchestrator runs at app boot — earlier than the font
 * panel mount, so loadCustomFonts hasn't hydrated the zustand store
 * yet. Without the fallback every refresh would mint a fresh bundleDir
 * per row and re-download.
 */
export const findFontByContentId = (contentId: string): CustomFont | undefined => {
  if (!contentId) return undefined;
  const inMemory = useCustomFontStore.getState().findByContentId(contentId);
  if (inMemory) return inMemory;
  const persisted = useSettingsStore.getState().settings?.customFonts ?? [];
  return persisted.find((f) => f.contentId === contentId && !f.deletedAt);
};

/**
 * One-time migration: rehash legacy flat-path fonts (imported before
 * replica sync shipped) into the per-bundle layout so they sync
 * across devices without forcing the user to re-import. Idempotent;
 * skips fonts that already carry `contentId`. Implementation lives in
 * `migrateLegacyReplicas` — shared with custom textures.
 */
export const migrateLegacyFonts = (envConfig: EnvConfigType): Promise<void> =>
  migrateLegacyReplicas<CustomFont>(envConfig, {
    kind: FONT_KIND,
    baseDir: 'Fonts',
    getCandidates: () =>
      useCustomFontStore
        .getState()
        .fonts.filter((f) => !f.contentId && !f.bundleDir && !f.deletedAt && !f.path.includes('/')),
    computeContentId: computeFontContentId,
    updateRecord: (id, next) => useCustomFontStore.getState().updateFont(id, next),
    saveStore: (env) => useCustomFontStore.getState().saveCustomFonts(env),
    publishUpsert: publishFontUpsert,
  });

if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', () => {
    const store = useCustomFontStore.getState();
    const fonts = store.getAllFonts();
    fonts.forEach((font) => {
      if (font.blobUrl) {
        URL.revokeObjectURL(font.blobUrl);
      }
    });
  });
}
