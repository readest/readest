import { mergeBookshelfStates, migrateBookshelfSettings } from '@/services/bookshelves/state';
import { readPendingBookshelves } from '@/services/bookshelves/journal';
import { FileSystem } from '@/types/system';
import { LibrarySecondarySortByType, ReadSettings, SystemSettings } from '@/types/settings';
import { DEFAULT_HIGHLIGHT_COLORS, UserHighlightColor, ViewSettings } from '@/types/book';
import { v4 as uuidv4 } from 'uuid';
import {
  DEFAULT_BOOK_LAYOUT,
  DEFAULT_BOOK_STYLE,
  DEFAULT_BOOK_FONT,
  DEFAULT_BOOK_LANGUAGE,
  DEFAULT_VIEW_CONFIG,
  DEFAULT_READSETTINGS,
  SYSTEM_SETTINGS_VERSION,
  DEFAULT_TTS_CONFIG,
  DEFAULT_MOBILE_VIEW_SETTINGS,
  DEFAULT_SYSTEM_SETTINGS,
  DEFAULT_CJK_VIEW_SETTINGS,
  DEFAULT_MOBILE_READSETTINGS,
  DEFAULT_SCREEN_CONFIG,
  DEFAULT_TRANSLATOR_CONFIG,
  SETTINGS_FILENAME,
  DEFAULT_MOBILE_SYSTEM_SETTINGS,
  DEFAULT_ANNOTATOR_CONFIG,
  DEFAULT_WORD_LENS_CONFIG,
  DEFAULT_EINK_VIEW_SETTINGS,
  DEFAULT_VIEW_SETTINGS_CONFIG,
} from './constants';
import { DEFAULT_AI_SETTINGS } from './ai/constants';
import { getTargetLang, isCJKEnv } from '@/utils/misc';
import { safeLoadJSON, safeSaveJSON } from './persistence';
import { ensureDeviceIdentity } from './deviceIdentity';

export interface Context {
  fs: FileSystem;
  isMobile: boolean;
  isDesktopApp?: boolean;
  isEink: boolean;
  isAppDataSandbox: boolean;
  isIOSApp?: boolean;
}

export function getDefaultViewSettings(ctx: Context): ViewSettings {
  return {
    ...DEFAULT_BOOK_LAYOUT,
    ...DEFAULT_BOOK_STYLE,
    ...DEFAULT_BOOK_FONT,
    ...DEFAULT_BOOK_LANGUAGE,
    ...DEFAULT_VIEW_CONFIG,
    ...DEFAULT_TTS_CONFIG,
    ...DEFAULT_SCREEN_CONFIG,
    ...DEFAULT_ANNOTATOR_CONFIG,
    ...DEFAULT_WORD_LENS_CONFIG,
    ...DEFAULT_VIEW_SETTINGS_CONFIG,
    spreadMode: ctx.isDesktopApp ? 'auto' : 'none',
    ...(ctx.isMobile ? DEFAULT_MOBILE_VIEW_SETTINGS : {}),
    ...(ctx.isEink ? DEFAULT_EINK_VIEW_SETTINGS : {}),
    ...(isCJKEnv() ? DEFAULT_CJK_VIEW_SETTINGS : {}),
    ...{ ...DEFAULT_TRANSLATOR_CONFIG, translateTargetLang: getTargetLang() },
  };
}

/**
 * Normalize highlight color prefs into the current shape:
 * - `userHighlightColors` becomes `UserHighlightColor[]`. Legacy `string[]` entries
 *   are lifted into `{ hex }`. A legacy `highlightColorLabels` map (shipped only in
 *   draft builds of this feature) is folded in: hex entries attach to matching user
 *   colors, named entries move into `defaultHighlightLabels`.
 */
export function migrateHighlightColorPrefs(read: ReadSettings): void {
  const rawUser = (read.userHighlightColors ?? []) as unknown[];
  const userColors: UserHighlightColor[] = rawUser
    .map((entry) => {
      if (typeof entry === 'string') {
        return { hex: entry.trim().toLowerCase() };
      }
      if (entry && typeof entry === 'object' && 'hex' in entry) {
        const { hex, label } = entry as UserHighlightColor;
        return {
          hex: typeof hex === 'string' ? hex.trim().toLowerCase() : '',
          ...(label?.trim() ? { label: label.trim() } : {}),
        };
      }
      return { hex: '' };
    })
    .filter((entry) => entry.hex.startsWith('#'));

  read.defaultHighlightLabels = { ...(read.defaultHighlightLabels ?? {}) };

  const legacyLabels = (read as unknown as { highlightColorLabels?: unknown }).highlightColorLabels;
  if (legacyLabels && typeof legacyLabels === 'object') {
    const labels = legacyLabels as Record<string, unknown>;
    for (const name of DEFAULT_HIGHLIGHT_COLORS) {
      const value = labels[name];
      if (typeof value === 'string' && value.trim() && !read.defaultHighlightLabels[name]) {
        read.defaultHighlightLabels[name] = value.trim();
      }
    }
    for (const entry of userColors) {
      if (entry.label) continue;
      const value = labels[entry.hex];
      if (typeof value === 'string' && value.trim()) {
        entry.label = value.trim();
      }
    }
    delete (read as unknown as { highlightColorLabels?: unknown }).highlightColorLabels;
  }

  read.userHighlightColors = userColors;
}

/**
 * `librarySortBy2` was renamed to `libraryThenSortBy` (#5119). Carry a stored
 * pre-rename pick over so users keep their "Then by" sort, then drop the legacy
 * key so a later explicit `'none'` isn't resurrected on the next load.
 */
export function migrateLibraryThenSort(settings: SystemSettings): void {
  const legacy = settings as unknown as { librarySortBy2?: LibrarySecondarySortByType };
  if (!legacy.librarySortBy2) return;
  if (settings.libraryThenSortBy === 'none') {
    settings.libraryThenSortBy = legacy.librarySortBy2;
  }
  delete legacy.librarySortBy2;
}

export async function loadSettings(ctx: Context): Promise<SystemSettings> {
  const defaultSettings: SystemSettings = {
    ...DEFAULT_SYSTEM_SETTINGS,
    ...(ctx.isMobile ? DEFAULT_MOBILE_SYSTEM_SETTINGS : {}),
    version: SYSTEM_SETTINGS_VERSION,
    localBooksDir: await ctx.fs.getPrefix('Books'),
    koreaderSyncDeviceId: uuidv4(),
    globalReadSettings: {
      ...DEFAULT_READSETTINGS,
      ...(ctx.isMobile ? DEFAULT_MOBILE_READSETTINGS : {}),
    },
    globalViewSettings: getDefaultViewSettings(ctx),
  } as SystemSettings;

  // Read back this window's own saves, including any started during the read:
  // a window re-reads settings.json when another window saves (#8532), and
  // must not drop its own change from memory.
  let settings: SystemSettings;
  let saves: number;
  do {
    saves = saveCount;
    await settingsWrites.catch(() => {});
    settings = await safeLoadJSON<SystemSettings>(
      ctx.fs,
      SETTINGS_FILENAME,
      'Settings',
      defaultSettings,
    );
  } while (saves !== saveCount);

  const version = settings.version ?? 0;
  if (ctx.isAppDataSandbox || version < SYSTEM_SETTINGS_VERSION) {
    settings.version = SYSTEM_SETTINGS_VERSION;
  }
  settings = {
    ...DEFAULT_SYSTEM_SETTINGS,
    ...(ctx.isMobile ? DEFAULT_MOBILE_SYSTEM_SETTINGS : {}),
    ...settings,
  };
  settings.globalReadSettings = {
    ...DEFAULT_READSETTINGS,
    ...(ctx.isMobile ? DEFAULT_MOBILE_READSETTINGS : {}),
    ...settings.globalReadSettings,
  };
  migrateHighlightColorPrefs(settings.globalReadSettings);
  settings.globalViewSettings = {
    ...getDefaultViewSettings(ctx),
    ...settings.globalViewSettings,
  };
  settings.aiSettings = {
    ...DEFAULT_AI_SETTINGS,
    ...settings.aiSettings,
  };

  // No await from the re-read to the return, so no save can start unseen.
  settings.localBooksDir = defaultSettings.localBooksDir;

  // Coerce stale `'wikipedia'` quick-action to `'dictionary'`. The Wikipedia
  // annotation tool was removed; Wikipedia is now reachable as a tab inside
  // the unified dictionary popup. Without this guard, users who had set the
  // quick action to wikipedia would get a no-op.
  if ((settings.globalViewSettings.annotationQuickAction as string) === 'wikipedia') {
    settings.globalViewSettings.annotationQuickAction = 'dictionary';
  }

  migrateLibraryThenSort(settings);
  // Recover this account's durable edits offline without refreshing its token.
  // Other accounts' edits stay in the journal until their owner signs in.
  const user = JSON.parse(localStorage.getItem('user') || '{}') as { id?: string };
  for (const row of readPendingBookshelves()) {
    if (row.user_id && row.user_id !== user.id) continue;
    settings.bookshelves = mergeBookshelfStates(settings.bookshelves, {
      rows: { [row.replica_id]: row },
    });
  }

  if (settings.bookshelves) settings.bookshelves = mergeBookshelfStates(settings.bookshelves);

  // One save writes both the backup and the main file. Finish all first-run
  // changes before saving so a reader never sees a partial set of device IDs.
  let changed = false;
  if (!settings.kosync.deviceId) {
    settings.kosync = { ...settings.kosync, deviceId: uuidv4() };
    changed = true;
  }
  if (!settings.bookorbit.deviceId) {
    settings.bookorbit = { ...settings.bookorbit, deviceId: uuidv4() };
    changed = true;
  }
  if (!settings.replicaDeviceId) {
    settings.replicaDeviceId = uuidv4();
    changed = true;
  }

  // iOS device-to-device migration copies settings.json, sync IDs included (#7558).
  if (ctx.isIOSApp && (await ensureDeviceIdentity(settings))) changed = true;
  if (migrateBookshelfSettings(settings) || changed) await saveSettings(ctx.fs, settings);

  return settings;
}

let settingsWrites: Promise<void> = Promise.resolve();
/**
 * The newest queued settings, or null once it is safely on disk. Saves run on
 * hot paths (every view-setting slider step) and each one reads settings.json
 * back to merge `bookshelves`, so a burst would otherwise do one read+write per
 * step. Only the newest object needs writing; the earlier callers still await a
 * link that resolves after a write carrying their data or newer, and reject with
 * it when it fails — the stamp is only dropped once the write succeeds, so the
 * next link retries instead of reporting a silent success.
 *
 * The stamp is dropped only when no save arrived during the write: callers such
 * as saveSysSettings change the store's object in place and save it again, so
 * the same object can carry changes the in-flight write never serialized.
 */
let pendingSettings: SystemSettings | null = null;
let saveCount = 0;
export async function saveSettings(fs: FileSystem, settings: SystemSettings): Promise<void> {
  pendingSettings = settings;
  saveCount++;
  const write = async () => {
    const next = pendingSettings;
    if (!next) return;
    const writing = saveCount;
    const disk = await safeLoadJSON<Partial<SystemSettings>>(fs, SETTINGS_FILENAME, 'Settings', {});
    const merged =
      next.bookshelves || disk.bookshelves
        ? { ...next, bookshelves: mergeBookshelfStates(disk.bookshelves, next.bookshelves) }
        : next;
    await safeSaveJSON(fs, SETTINGS_FILENAME, 'Settings', merged);
    if (saveCount === writing) pendingSettings = null;
  };
  settingsWrites = settingsWrites.catch(() => {}).then(write);
  await settingsWrites;
}
