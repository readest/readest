import { DEFAULT_ANILIST_SETTINGS } from '@/services/constants';
import type { EnvConfigType } from '@/services/environment';
import { recordFlow } from '@/services/sync/dataFlow/log';
import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';
import type { Book } from '@/types/book';
import type { AniListSettings } from '@/types/settings';
import { parseSeriesPosition, seriesLabel } from '@/utils/book';
import { comicReleaseKind } from '@/utils/comicFilename';
import { AniListAuthError, AniListClient, AniListNotFoundError } from './AniListClient';

export interface AniListUpdate {
  series: string;
  title: string;
  /** The chapter the reader's list is at now. */
  progress: number;
  updated: boolean;
}

/** Saves `patch` over the settings as they are now: a request can take long. */
export const saveAniListSettings = async (
  envConfig: EnvConfigType,
  patch: Partial<AniListSettings>,
) => {
  const { settings, setSettings, saveSettings } = useSettingsStore.getState();
  const newSettings = { ...settings, anilist: { ...settings.anilist, ...patch } };
  setSettings(newSettings);
  await saveSettings(envConfig, newSettings);
};

/** Signs this device in with a new token and checks every linked series again. */
export const connectAniList = async (envConfig: EnvConfigType, accessToken: string) => {
  const username = await new AniListClient(accessToken).getUsername();
  const { series } = useSettingsStore.getState().settings.anilist ?? DEFAULT_ANILIST_SETTINGS;
  await saveAniListSettings(envConfig, {
    enabled: true,
    accessToken,
    username,
    // It may be another account, with a list of its own.
    series: Object.fromEntries(
      Object.entries(series).map(([name, link]) => [name, { ...link, progress: 0 }]),
    ),
  });
};

/** The series whose chapters `book` is one of, if it is a comic chapter. */
export const getChapterSeries = (book: Book): string | undefined => {
  // A comic imported before file names were kept may still have its own as the title.
  const filename = book.originalFilename ?? book.sourceTitle ?? book.title;
  if (book.format !== 'CBZ' || comicReleaseKind(filename) === 'volume') return;
  if (parseSeriesPosition(seriesLabel(book)) === undefined) return;
  return book.metadata?.series?.trim() || undefined;
};

/**
 * The last chapter of `series` finished in `library`; an extra such as 5.5 leaves
 * it at 5. Pass the whole library: a chapter opened from a file, streamed from a
 * catalog or removed since isn't on the shelf, but it was read.
 */
export const getLastFinishedChapter = (series: string, library: Book[]): number =>
  library
    .filter((book) => book.readingStatus === 'finished' && getChapterSeries(book) === series)
    .reduce((last, book) => Math.max(last, Math.floor(parseSeriesPosition(seriesLabel(book))!)), 0);

const runSync = async (envConfig: EnvConfigType, checked?: string): Promise<AniListUpdate[]> => {
  const { enabled, accessToken, series } =
    useSettingsStore.getState().settings.anilist ?? DEFAULT_ANILIST_SETTINGS;
  if (!enabled || !accessToken) return [];
  const client = new AniListClient(accessToken);
  const updates: AniListUpdate[] = [];
  for (const name of Object.keys(series)) {
    // The reader can sign out, turn sync off or unlink while an earlier one goes out.
    const now = useSettingsStore.getState().settings.anilist;
    if (!now.enabled || now.accessToken !== accessToken) break;
    const link = now.series[name];
    if (!link) continue;
    const chapter = getLastFinishedChapter(name, useLibraryStore.getState().library);
    if (!chapter || (chapter <= link.progress && name !== checked)) continue;
    const flow = { connector: 'anilist', direction: 'push', kind: 'progress' } as const;
    try {
      const { progress, updated } = await client.advanceTo(link.mediaId, chapter);
      const current = useSettingsStore.getState().settings.anilist;
      // Another account, or the series linked elsewhere, while this was on its way.
      if (current.accessToken === accessToken && current.series[name]?.mediaId === link.mediaId) {
        await saveAniListSettings(envConfig, {
          series: { ...current.series, [name]: { ...link, progress: Math.max(progress, chapter) } },
          lastSyncedAt: Date.now(),
        });
      }
      if (updated) recordFlow({ ...flow, bookTitle: name });
      updates.push({ series: name, title: link.title, progress, updated });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      recordFlow({ ...flow, bookTitle: name, count: 0, error: message });
      // Links are kept, so signing in again picks up where this stopped.
      const { accessToken: current } = useSettingsStore.getState().settings.anilist;
      if (error instanceof AniListAuthError && current === accessToken) {
        await saveAniListSettings(envConfig, { accessToken: '' });
      }
      // One manga that is gone must not hold up the others.
      if (!(error instanceof AniListNotFoundError) || name === checked) throw error;
    }
  }
  return updates;
};

let queue: Promise<unknown> = Promise.resolve();

/**
 * Sends the last finished chapter of every linked series AniList isn't at yet.
 * What is left to send comes from the library, so chapters finished offline, or
 * marked as finished outside the reader, go out with the next run. `checked` is
 * a series to ask AniList about even if nothing is left to send. Runs go one at
 * a time: the panes and pages of the reader each start their own.
 */
export const syncFinishedChapters = (
  envConfig: EnvConfigType,
  checked?: string,
): Promise<AniListUpdate[]> => {
  const run = queue.then(() => runSync(envConfig, checked));
  queue = run.catch(() => {});
  return run;
};
