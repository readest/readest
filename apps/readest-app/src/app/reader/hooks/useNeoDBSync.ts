import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useEnv } from '@/context/EnvContext';
import { useSettingsStore } from '@/store/settingsStore';
import { useBookConfig, useBookDataStore } from '@/store/bookDataStore';
import { useBookProgress } from '@/store/readerProgressStore';
import { useTranslation } from '@/hooks/useTranslation';
import { eventDispatcher } from '@/utils/event';
import { debounce } from '@/utils/debounce';
import { NeoDBAuthError, NeoDBClient, NeoDBUnmatchedError } from '@/services/neodb';
import { recordFlow } from '@/services/sync/dataFlow/log';
import type { FlowKind } from '@/services/sync/dataFlow/types';
import type { NeoDBBookLink } from '@/types/book';

// NeoDB servers are run by volunteers: progress goes at most once a minute.
const PROGRESS_DEBOUNCE_MS = 60000;
const NOTES_DEBOUNCE_MS = 10000;

const recordPush = (bookTitle: string, kind: FlowKind, count: number, error?: string) =>
  recordFlow({ connector: 'neodb', direction: 'push', kind, bookTitle, count, error });

const autoSyncOn = () => useSettingsStore.getState().settings.neodb?.autoSync === true;

const getClient = () => {
  const { neodb } = useSettingsStore.getState().settings;
  return neodb?.enabled && neodb.accessToken ? new NeoDBClient(neodb) : null;
};

export const useNeoDBSync = (bookKey: string) => {
  const _ = useTranslation();
  const { envConfig } = useEnv();
  const getConfig = useBookDataStore((s) => s.getConfig);
  const getBookData = useBookDataStore((s) => s.getBookData);
  const setConfig = useBookDataStore((s) => s.setConfig);
  const saveConfig = useBookDataStore((s) => s.saveConfig);
  const progress = useBookProgress(bookKey);
  const config = useBookConfig(bookKey);
  // Overlapping note syncs would each post what the other is posting.
  const notesQueueRef = useRef<Promise<void>>(Promise.resolve());

  const markSynced = useCallback(async () => {
    const { settings, setSettings, saveSettings } = useSettingsStore.getState();
    const newSettings = { ...settings, neodb: { ...settings.neodb, lastSyncedAt: Date.now() } };
    setSettings(newSettings);
    await saveSettings(envConfig, newSettings);
  }, [envConfig]);

  // Remember the matched book so later syncs skip the search and the book menu
  // shows it; never overwrite a link the user picked meanwhile.
  const rememberLink = useCallback(
    async (link: NeoDBBookLink) => {
      const current = getConfig(bookKey);
      if (!current || current.neodb?.server === link.server) return;
      const { settings } = useSettingsStore.getState();
      await saveConfig(envConfig, bookKey, { ...current, neodb: link }, settings);
      setConfig(bookKey, { neodb: link });
    },
    [bookKey, envConfig, getConfig, saveConfig, setConfig],
  );

  const run = useCallback(
    async (kind: FlowKind, silent: boolean, push: (client: NeoDBClient) => Promise<string>) => {
      const book = getBookData(bookKey)?.book;
      if (!book) return;
      const client = getClient();
      if (!client) {
        if (!silent) {
          eventDispatcher.dispatch('toast', {
            message: _('Configure NeoDB in Settings first.'),
            type: 'info',
          });
        }
        return;
      }
      try {
        const message = await push(client);
        await markSynced();
        if (!silent) eventDispatcher.dispatch('toast', { message, type: 'success' });
      } catch (error) {
        console.error(`NeoDB ${kind} sync failed:`, error);
        const message = error instanceof Error ? error.message : String(error);
        // A book NeoDB cannot match is not a broken sync.
        if (!(error instanceof NeoDBUnmatchedError)) recordPush(book.title, kind, 0, message);
        if (!silent) {
          eventDispatcher.dispatch('toast', {
            message:
              error instanceof NeoDBAuthError
                ? _('Authentication failed. Reconnect in Settings.')
                : kind === 'progress'
                  ? _('NeoDB progress sync failed: {{error}}', { error: message })
                  : _('NeoDB notes sync failed: {{error}}', { error: message }),
            type: 'error',
          });
        }
      }
    },
    [_, bookKey, getBookData, markSynced],
  );

  const pushProgress = useCallback(
    (silent: boolean) =>
      run('progress', silent, async (client) => {
        const book = getBookData(bookKey)!.book!;
        const link = await client.pushProgress(book, getConfig(bookKey)!);
        recordPush(book.title, 'progress', 1);
        await rememberLink(link);
        return _('Reading progress synced to NeoDB');
      }),
    [_, bookKey, getBookData, getConfig, rememberLink, run],
  );

  const pushNotes = useCallback(
    (silent: boolean) => {
      const queued = notesQueueRef.current.then(() =>
        run('notes', silent, async (client) => {
          const book = getBookData(bookKey)!.book!;
          const result = await client.syncNotes(book, getConfig(bookKey)!);
          const changed = result.posted + result.updated + result.deleted;
          recordPush(book.title, 'notes', changed);
          await rememberLink(result.link);
          return changed === 0
            ? _('No new NeoDB note changes to sync.')
            : _('NeoDB synced: {{posted}} new, {{updated}} updated, {{deleted}} deleted', {
                posted: result.posted,
                updated: result.updated,
                deleted: result.deleted,
              });
        }),
      );
      notesQueueRef.current = queued;
      return queued;
    },
    [_, bookKey, getBookData, getConfig, rememberLink, run],
  );

  // Settings are read at call time, so toggling Auto Sync needs no rebuild.
  const debouncedProgress = useMemo(
    () =>
      debounce(() => {
        if (autoSyncOn()) void pushProgress(true);
      }, PROGRESS_DEBOUNCE_MS),
    [pushProgress],
  );
  const debouncedNotes = useMemo(
    () =>
      debounce(() => {
        if (autoSyncOn()) void pushNotes(true);
      }, NOTES_DEBOUNCE_MS),
    [pushNotes],
  );

  useEffect(() => {
    const onPushProgress = (event: CustomEvent) => {
      if (event.detail.bookKey === bookKey) void pushProgress(false);
    };
    const onPushNotes = (event: CustomEvent) => {
      if (event.detail.bookKey === bookKey) void pushNotes(false);
    };
    // Flush pending auto-syncs when the book closes or the user taps Sync.
    const onFlush = (event: CustomEvent) => {
      if (event.detail.bookKey !== bookKey) return;
      debouncedProgress.flush();
      debouncedNotes.flush();
    };
    eventDispatcher.on('neodb-push-progress', onPushProgress);
    eventDispatcher.on('neodb-push-notes', onPushNotes);
    eventDispatcher.on('sync-book-progress', onFlush);
    return () => {
      eventDispatcher.off('neodb-push-progress', onPushProgress);
      eventDispatcher.off('neodb-push-notes', onPushNotes);
      eventDispatcher.off('sync-book-progress', onFlush);
      debouncedProgress.cancel();
      debouncedNotes.cancel();
    };
  }, [bookKey, pushProgress, pushNotes, debouncedProgress, debouncedNotes]);

  useEffect(() => {
    debouncedProgress();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [progress?.location]);

  useEffect(() => {
    debouncedNotes();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config?.booknotes]);
};
