import { useCallback, useEffect } from 'react';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { AniListAuthError, getChapterSeries, syncFinishedChapters } from '@/services/anilist';
import { useLibraryStore } from '@/store/libraryStore';
import { eventDispatcher } from '@/utils/event';

/**
 * Sends finished comic chapters to AniList: when a book opens, when it is
 * finished, when the device comes back online, and from the book menu.
 */
export const useAniListSync = (bookKey: string) => {
  const _ = useTranslation();
  const { envConfig } = useEnv();
  const bookHash = bookKey.split('-')[0]!;
  const finished = useLibraryStore((s) => s.getBookByHash(bookHash)?.readingStatus === 'finished');

  const sync = useCallback(
    async (manual: boolean) => {
      const book = useLibraryStore.getState().getBookByHash(bookHash);
      const series = book && getChapterSeries(book);
      try {
        const updates = await syncFinishedChapters(envConfig, manual ? series : undefined);
        const update = updates.find((other) => other.series === series);
        const message =
          update &&
          _('AniList: chapter {{chapter}} of “{{title}}”', {
            title: update.title,
            chapter: update.progress,
          });
        if (manual) {
          eventDispatcher.dispatch('toast', {
            message: message ?? _('No finished chapter to send to AniList yet.'),
            type: 'info',
          });
        } else if (update?.updated) {
          eventDispatcher.dispatch('hint', { bookKey, message });
        }
      } catch (error) {
        console.error('AniList sync failed:', error);
        const expired = error instanceof AniListAuthError;
        // It happens once: the refused token is gone, and with it the sync.
        if (!manual && !expired) return;
        eventDispatcher.dispatch('toast', {
          message: expired
            ? _('Your AniList sign-in has expired. Sign in again in Settings.')
            : _('AniList sync failed: {{error}}', {
                error: _(error instanceof Error ? error.message : String(error)),
              }),
          type: 'error',
        });
      }
    },
    [_, bookHash, bookKey, envConfig],
  );

  useEffect(() => {
    void sync(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finished]);

  useEffect(() => {
    const onOnline = () => void sync(false);
    const onPushProgress = (event: CustomEvent) => {
      if (event.detail.bookKey === bookKey) void sync(true);
    };
    window.addEventListener('online', onOnline);
    eventDispatcher.on('anilist-push-progress', onPushProgress);
    return () => {
      window.removeEventListener('online', onOnline);
      eventDispatcher.off('anilist-push-progress', onPushProgress);
    };
  }, [bookKey, sync]);
};
