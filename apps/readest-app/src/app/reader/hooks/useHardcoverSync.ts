import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useEnv } from '@/context/EnvContext';
import { useSettingsStore } from '@/store/settingsStore';
import { useBookDataStore, useBookConfig } from '@/store/bookDataStore';
import { useHardcoverSyncStore } from '@/store/hardcoverSyncStore';
import { useBookProgress } from '@/store/readerProgressStore';
import { useReaderStore } from '@/store/readerStore';
import { useTranslation } from '@/hooks/useTranslation';
import { eventDispatcher } from '@/utils/event';
import { debounce } from '@/utils/debounce';
import {
  HardcoverClient,
  HardcoverSyncMapStore,
  HardcoverAuthError,
  HardcoverUnmatchedError,
  isHardcoverConnected,
  createHardcoverTokenStore,
} from '@/services/hardcover';
import { recordFlow } from '@/services/sync/dataFlow/log';
import type { FlowKind } from '@/services/sync/dataFlow/types';
import { BookNote, BookProgress, HardcoverBookLink } from '@/types/book';
import { getLocationMiddleFraction } from '@/utils/book';
import { formatProgressPercentage, getLocalProgressPreview } from './kosyncPreview';

// The "currently reading" status + reading-session progress Hardcover tracks
// doesn't need second-by-second accuracy, so the auto-sync debounce is coarse.
const HARDCOVER_SYNC_DEBOUNCE_MS = 10000;

const recordPush = (bookTitle: string, kind: FlowKind, count: number, error?: string) =>
  recordFlow({ connector: 'hardcover', direction: 'push', kind, bookTitle, count, error });

// Notes pushes of one book run one at a time, across the Parallel Read panes
// showing it: overlapping ones would each see the other's inserts as missing
// and duplicate journal entries.
const notesQueues = new Map<string, Promise<void>>();

/** A Hardcover position a manual pull found, shown in the sync conflict prompt. */
export interface HardcoverPullPrompt {
  /** Where to go in this book: a fixed-layout page, or a book fraction. */
  target: { index: number } | { fraction: number };
  /** The page (0-based) that target is. */
  page?: number;
  local: { preview: string };
  remote: { device: string; preview: string };
}

// The page range on screen, counted the way pushProgress counts pages.
const getShownPages = (progress: BookProgress, isFixedLayout: boolean) =>
  isFixedLayout ? progress.section : progress.pageinfo;

interface PushOptions {
  // Auto-sync runs silently (errors → console only) so we don't toast on every
  // page turn; manual menu actions stay loud.
  silent?: boolean;
}

export const useHardcoverSync = (bookKey: string) => {
  const _ = useTranslation();
  const { envConfig } = useEnv();
  const getConfig = useBookDataStore((s) => s.getConfig);
  const getBookData = useBookDataStore((s) => s.getBookData);
  const setConfig = useBookDataStore((s) => s.setConfig);
  const saveConfig = useBookDataStore((s) => s.saveConfig);
  const getView = useReaderStore((s) => s.getView);
  const getProgress = useReaderStore((s) => s.getProgress);
  const [pullPrompt, setPullPrompt] = useState<HardcoverPullPrompt | null>(null);
  // The page a pull went to. Auto Sync leaves Hardcover alone while it is on
  // screen: a push from it would round Hardcover's number to this book's pages.
  const pulledPageRef = useRef<number | null>(null);
  // Reactive page-turn signal — drives the auto-push effect below. The host
  // (Annotator) already subscribes to this, so it adds no extra renders.
  const progress = useBookProgress(bookKey);

  const updateLastSyncedAt = useCallback(
    async (timestamp: number) => {
      const { settings, setSettings, saveSettings } = useSettingsStore.getState();
      const newSettings = {
        ...settings,
        hardcover: { ...settings.hardcover, lastSyncedAt: timestamp },
      };
      setSettings(newSettings);
      await saveSettings(envConfig, newSettings);
    },
    [envConfig],
  );

  // One client (and map store) per book, so progress and notes pushes share
  // the cached user id and note mappings; rebuilt when the token changes.
  const clientRef = useRef<{ token: string; client: HardcoverClient } | null>(null);

  const getClient = useCallback(async () => {
    const { settings } = useSettingsStore.getState();
    const hardcover = settings.hardcover;
    if (!hardcover?.enabled || !isHardcoverConnected(hardcover)) {
      return null;
    }
    const token = hardcover.oauth?.accessToken ?? hardcover.accessToken;
    const appService = await envConfig.getAppService();
    if (clientRef.current?.token !== token) {
      const mapStore = new HardcoverSyncMapStore(appService);
      const tokenStore = createHardcoverTokenStore(envConfig);
      clientRef.current = { token, client: new HardcoverClient(hardcover, mapStore, tokenStore) };
    }
    return clientRef.current.client;
  }, [envConfig]);

  // Remember which Hardcover book a sync resolved to (#5846): the book menu
  // shows it, later syncs skip the title search, and a wrong match becomes
  // visible and fixable from "Link Book". Only ever fills in a missing link:
  // a push runs for seconds (Hardcover throttles hard), and a link the user
  // picked in the meantime must not be overwritten by the stale match.
  const rememberLink = useCallback(
    async (link: HardcoverBookLink) => {
      const config = getConfig(bookKey);
      if (!config || config.hardcover) return;
      const { settings } = useSettingsStore.getState();
      await saveConfig(envConfig, bookKey, { ...config, hardcover: link }, settings);
      setConfig(bookKey, { hardcover: link });
    },
    [bookKey, envConfig, getConfig, saveConfig, setConfig],
  );

  const pushNotes = useCallback(
    async (options?: PushOptions) => {
      const bookId = bookKey.split('-')[0]!;
      const previous = notesQueues.get(bookId) ?? Promise.resolve();
      let release = () => {};
      const current = new Promise<void>((resolve) => (release = resolve));
      notesQueues.set(bookId, current);
      await previous;
      try {
        const silent = options?.silent ?? false;
        const config = getConfig(bookKey);
        const book = getBookData(bookKey)?.book;
        if (!config || !book) return;

        const eligibleNotes = (config.booknotes ?? []).filter(
          (note: BookNote) =>
            (note.type === 'annotation' || note.type === 'excerpt') && !note.deletedAt,
        );

        if (eligibleNotes.length === 0) {
          if (!silent) {
            eventDispatcher.dispatch('toast', {
              message: _('No annotations or excerpts to sync for this book.'),
              type: 'info',
            });
          }
          return;
        }

        const client = await getClient();
        if (!client) {
          if (!silent) {
            eventDispatcher.dispatch('toast', {
              message: _('Configure Hardcover in Settings first.'),
              type: 'info',
            });
          }
          return;
        }

        const { begin, end } = useHardcoverSyncStore.getState();
        let failure: string | null = null;
        begin(bookKey);
        try {
          const result = await client.syncBookNotes(book, config);
          recordPush(book.title, 'notes', result.inserted + result.updated);
          await rememberLink(result.link);
          await updateLastSyncedAt(Date.now());
          if (!silent) {
            eventDispatcher.dispatch('toast', {
              message:
                result.inserted === 0 && result.updated === 0
                  ? _('No new Hardcover note changes to sync.')
                  : _(
                      'Hardcover synced: {{inserted}} new, {{updated}} updated, {{skipped}} unchanged',
                      {
                        inserted: result.inserted,
                        updated: result.updated,
                        skipped: result.skipped,
                      },
                    ),
              type: result.inserted === 0 && result.updated === 0 ? 'info' : 'success',
            });
          }
        } catch (error) {
          console.error('Hardcover notes sync failed:', error);
          const message = error instanceof Error ? error.message : String(error);
          // A book Hardcover cannot sync is not a broken sync.
          if (!(error instanceof HardcoverUnmatchedError)) {
            failure = message;
            recordPush(book.title, 'notes', 0, message);
          }
          if (!silent) {
            eventDispatcher.dispatch('toast', {
              message:
                error instanceof HardcoverAuthError
                  ? _('Authentication failed. Reconnect in Settings.')
                  : _('Hardcover notes sync failed: {{error}}', { error: message }),
              type: 'error',
            });
          }
        } finally {
          end(bookKey, failure);
        }
      } finally {
        release();
        if (notesQueues.get(bookId) === current) notesQueues.delete(bookId);
      }
    },
    [_, bookKey, getBookData, getClient, getConfig, rememberLink, updateLastSyncedAt],
  );

  const pushProgress = useCallback(
    async (options?: PushOptions) => {
      const silent = options?.silent ?? false;
      const config = getConfig(bookKey);
      const book = getBookData(bookKey)?.book;
      if (!config || !book) return;

      const client = await getClient();
      if (!client) {
        if (!silent) {
          eventDispatcher.dispatch('toast', {
            message: _('Configure Hardcover in Settings first.'),
            type: 'info',
          });
        }
        return;
      }

      const { begin, end } = useHardcoverSyncStore.getState();
      let failure: string | null = null;
      begin(bookKey);
      try {
        const link = await client.pushProgress(book, config);
        recordPush(book.title, 'progress', 1);
        await rememberLink(link);
        await updateLastSyncedAt(Date.now());
        if (!silent) {
          eventDispatcher.dispatch('toast', {
            message: _('Reading progress synced to Hardcover'),
            type: 'success',
          });
        }
      } catch (error) {
        console.error('Hardcover progress sync failed:', error);
        const message = error instanceof Error ? error.message : String(error);
        // A book Hardcover cannot sync is not a broken sync.
        if (!(error instanceof HardcoverUnmatchedError)) {
          failure = message;
          recordPush(book.title, 'progress', 0, message);
        }
        if (!silent) {
          eventDispatcher.dispatch('toast', {
            message:
              error instanceof HardcoverAuthError
                ? _('Authentication failed. Reconnect in Settings.')
                : _('Hardcover progress sync failed: {{error}}', { error: message }),
            type: 'error',
          });
        }
      } finally {
        end(bookKey, failure);
      }
    },
    [_, bookKey, getBookData, getClient, getConfig, rememberLink, updateLastSyncedAt],
  );

  // Manual "Pull Progress" (#8725): asks before moving, so a Hardcover behind
  // this device can't take the reader back by accident.
  const pullProgress = useCallback(async () => {
    const config = getConfig(bookKey);
    const bookData = getBookData(bookKey);
    const book = bookData?.book;
    if (!config || !book) return;

    const client = await getClient();
    if (!client) {
      eventDispatcher.dispatch('toast', {
        message: _('Configure Hardcover in Settings first.'),
        type: 'info',
      });
      return;
    }

    try {
      const { link, progress } = await client.pullProgress(book, config);
      await rememberLink(link);
      if (!progress) {
        eventDispatcher.dispatch('toast', {
          message: _('Hardcover has no reading progress for this book.'),
          type: 'info',
        });
        return;
      }

      // Where the reader is now, not when the pull started.
      const local = getProgress(bookKey);
      if (!local) return;
      const fraction = progress.current / progress.total;
      const isFixedLayout = !!bookData.isFixedLayout;
      const pageInfo = getShownPages(local, isFixedLayout);
      let target: HardcoverPullPrompt['target'] = { fraction };
      let page: number | undefined;
      if (pageInfo?.total) {
        // Read back the way pushProgress writes: page k (1-based) of this book
        // is Hardcover's round(k / total * its total), at least 1. A pushed page
        // then comes back to the same page. The reader is already there when a
        // shown page would push Hardcover's number, or is the page it maps to.
        const pushed = (k: number) =>
          Math.max(Math.round((k / pageInfo.total) * progress.total), 1);
        const first = pageInfo.current;
        const last = pageInfo.next ?? pageInfo.current;
        page = Math.min(Math.max(Math.round(fraction * pageInfo.total), 1), pageInfo.total) - 1;
        if (
          (pushed(first + 1) <= progress.current && progress.current <= pushed(last + 1)) ||
          (first <= page && page <= last)
        ) {
          // As after going there: Auto Sync leaves Hardcover alone on this screen.
          pulledPageRef.current = first;
          eventDispatcher.dispatch('hint', { bookKey, message: _('Reading Progress Synced') });
          return;
        }
        // Fixed layout goes to the page itself. A reflowable page is a
        // location of foliate's byte grid: go to its middle on that grid.
        const middle = bookData.bookDoc && getLocationMiddleFraction(bookData.bookDoc, page);
        target = isFixedLayout
          ? { index: page }
          : { fraction: middle ?? (page + 0.5) / pageInfo.total };
      }
      const percentage = formatProgressPercentage(fraction);
      setPullPrompt({
        target,
        page,
        local: { preview: getLocalProgressPreview(local, isFixedLayout, _) },
        remote: {
          device: _('Hardcover'),
          preview:
            progress.unit === 'pages'
              ? _('Page {{page}} of {{total}} ({{percentage}}%)', {
                  page: progress.current,
                  total: progress.total,
                  percentage,
                })
              : _('Approximately {{percentage}}%', { percentage }),
        },
      });
    } catch (error) {
      console.error('Hardcover progress pull failed:', error);
      const message = error instanceof Error ? error.message : String(error);
      if (!(error instanceof HardcoverUnmatchedError)) {
        recordFlow({
          connector: 'hardcover',
          direction: 'pull',
          kind: 'progress',
          bookTitle: book.title,
          count: 0,
          error: message,
        });
      }
      eventDispatcher.dispatch('toast', {
        message:
          error instanceof HardcoverAuthError
            ? _('Authentication failed. Reconnect in Settings.')
            : _('Hardcover progress sync failed: {{error}}', { error: message }),
        type: 'error',
      });
    }
  }, [_, bookKey, getBookData, getClient, getConfig, getProgress, rememberLink]);

  const resolvePull = (goThere: boolean) => {
    if (goThere && pullPrompt) {
      const view = getView(bookKey);
      const { target } = pullPrompt;
      if ('index' in target) view?.goTo(target.index);
      else view?.goToFraction(target.fraction);
      pulledPageRef.current = pullPrompt.page ?? null;
      recordFlow({
        connector: 'hardcover',
        direction: 'pull',
        kind: 'progress',
        bookTitle: getBookData(bookKey)?.book?.title,
      });
      eventDispatcher.dispatch('hint', { bookKey, message: _('Reading Progress Synced') });
    }
    setPullPrompt(null);
  };

  // Debounced, silent auto-pushers. Settings are read at call time so a freshly
  // toggled Auto Sync (or a disconnect) takes effect without rebuilding these.
  const debouncedAutoPushProgress = useMemo(
    () =>
      debounce(() => {
        const { settings } = useSettingsStore.getState();
        if (!settings.hardcover?.enabled || settings.hardcover?.autoSync !== true) return;
        const pulledPage = pulledPageRef.current;
        if (pulledPage !== null) {
          const local = getProgress(bookKey);
          const shown = local && getShownPages(local, !!getBookData(bookKey)?.isFixedLayout);
          if (shown && shown.current <= pulledPage && pulledPage <= (shown.next ?? shown.current))
            return;
          pulledPageRef.current = null;
        }
        pushProgress({ silent: true });
      }, HARDCOVER_SYNC_DEBOUNCE_MS),
    [bookKey, getBookData, getProgress, pushProgress],
  );

  const debouncedAutoPushNotes = useMemo(
    () =>
      debounce(() => {
        const { settings } = useSettingsStore.getState();
        if (!settings.hardcover?.enabled || settings.hardcover?.autoSync !== true) return;
        pushNotes({ silent: true });
      }, HARDCOVER_SYNC_DEBOUNCE_MS),
    [pushNotes],
  );

  // Manual "Push Progress" / "Push Notes" / "Pull Progress" from BookMenu — force
  // a sync now, with toasts, regardless of the Auto Sync toggle.
  useEffect(() => {
    const handlePushNotes = async (event: CustomEvent) => {
      if (event.detail.bookKey !== bookKey) return;
      await pushNotes({ silent: event.detail.silent });
    };

    const handlePushProgress = async (event: CustomEvent) => {
      if (event.detail.bookKey !== bookKey) return;
      await pushProgress({ silent: event.detail.silent });
    };

    const handlePullProgress = async (event: CustomEvent) => {
      if (event.detail.bookKey !== bookKey) return;
      await pullProgress();
    };

    eventDispatcher.on('hardcover-push-notes', handlePushNotes);
    eventDispatcher.on('hardcover-push-progress', handlePushProgress);
    eventDispatcher.on('hardcover-pull-progress', handlePullProgress);

    return () => {
      eventDispatcher.off('hardcover-push-notes', handlePushNotes);
      eventDispatcher.off('hardcover-push-progress', handlePushProgress);
      eventDispatcher.off('hardcover-pull-progress', handlePullProgress);
    };
  }, [bookKey, pullProgress, pushNotes, pushProgress]);

  // Flush any pending auto-push when the book closes (ReaderContent dispatches
  // 'flush-hardcover-sync' before teardown) so a quick close doesn't drop it.
  useEffect(() => {
    const handleFlush = (event: CustomEvent) => {
      if (event.detail.bookKey !== bookKey) return;
      debouncedAutoPushProgress.flush();
      debouncedAutoPushNotes.flush();
    };
    eventDispatcher.on('flush-hardcover-sync', handleFlush);
    return () => {
      eventDispatcher.off('flush-hardcover-sync', handleFlush);
    };
  }, [bookKey, debouncedAutoPushProgress, debouncedAutoPushNotes]);

  // Cancel pending auto-pushes on unmount so they don't fire after teardown.
  useEffect(() => {
    return () => {
      debouncedAutoPushProgress.cancel();
      debouncedAutoPushNotes.cancel();
    };
  }, [debouncedAutoPushProgress, debouncedAutoPushNotes]);

  // Auto-push progress on page turns.
  useEffect(() => {
    debouncedAutoPushProgress();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [progress?.location]);

  // Auto-push notes when annotations/excerpts change.
  const config = useBookConfig(bookKey);
  useEffect(() => {
    debouncedAutoPushNotes();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config?.booknotes]);

  return { pushNotes, pushProgress, pullPrompt, resolvePull };
};
