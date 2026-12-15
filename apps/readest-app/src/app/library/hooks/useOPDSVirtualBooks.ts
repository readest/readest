import { Dispatch, SetStateAction, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Book } from '@/types/book';
import type { OPDSCatalog } from '@/types/opds';
import type { AppService } from '@/types/system';
import type { EnvConfigType } from '@/services/environment';
import { useCustomOPDSStore } from '@/store/customOPDSStore';
import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useOPDSVirtualLibraryStore } from '@/store/opdsVirtualLibraryStore';
import { useTranslation } from '@/hooks/useTranslation';
import { eventDispatcher } from '@/utils/event';
import { createProgressThrottle, toProgressPercent, type ProgressPayload } from '@/utils/transfer';
import { downloadOPDSItem } from '@/services/opds/download';
import type { OPDSBookMetadata } from '@/services/opds/metadata';
import { listOPDSEntryMappings, listOPDSSourceMappings } from '@/services/opds/sourceMap';
import { getOPDSCatalogKey, isVirtualOPDSBook } from '@/services/opds/virtualBook';
import {
  clearOPDSVirtualFeed,
  fetchVirtualFeedPage,
  loadOPDSVirtualFeed,
  pruneOPDSVirtualFeeds,
  saveOPDSVirtualFeed,
} from '@/services/opds/virtualFeed';

const STALE_FEED_MS = 5 * 60 * 1000;
const PROGRESS_THROTTLE_MS = 500;

interface UseOPDSVirtualBooksOptions {
  envConfig: EnvConfigType;
  appService: AppService | null;
  libraryLoaded: boolean;
  setBooksTransferProgress: Dispatch<SetStateAction<{ [key: string]: number }>>;
}

const isCatalogStillPinned = (catalogKey: string): boolean =>
  useCustomOPDSStore
    .getState()
    .getAvailableCatalogs()
    .some(
      (c) =>
        !c.deletedAt && !c.disabled && c.showInBookshelf && getOPDSCatalogKey(c) === catalogKey,
    );

const getCatalogQueryIds = (catalogs: OPDSCatalog[]): string[] =>
  Array.from(
    new Set(catalogs.flatMap((c) => [c.contentId, c.id].filter((id): id is string => Boolean(id)))),
  );

const getCatalogFeedSignature = (catalog: OPDSCatalog): string => {
  const sortedHeaders = catalog.customHeaders
    ? Object.keys(catalog.customHeaders)
        .sort()
        .map((key) => [key, catalog.customHeaders![key]])
    : [];
  return JSON.stringify([
    catalog.url,
    catalog.bookshelfFeedUrl?.trim() || '',
    catalog.username ?? '',
    catalog.password ?? '',
    sortedHeaders,
    catalog.allowSelfSignedCert ?? true,
  ]);
};

const normalizeOPDSMetadata = (metadata: Book['metadata']): OPDSBookMetadata | undefined => {
  if (!metadata) return undefined;
  const { author, ...rest } = metadata;
  if (typeof author === 'string') {
    return { ...rest, author };
  }
  if (author && typeof author === 'object') {
    const name = typeof author.name === 'string' ? author.name : undefined;
    return name ? { ...rest, author: name } : rest;
  }
  return rest;
};

export const useOPDSVirtualBooks = ({
  envConfig,
  appService,
  libraryLoaded,
  setBooksTransferProgress,
}: UseOPDSVirtualBooksOptions) => {
  const _ = useTranslation();
  const catalogs = useCustomOPDSStore((state) => state.catalogs);
  const settings = useSettingsStore((state) => state.settings);
  const hasLoadedSettings = Object.keys(settings ?? {}).length > 0;
  const updateBooks = useLibraryStore((state) => state.updateBooks);
  const hydratedCatalogsRef = useRef<Map<string, string>>(new Map());
  const inFlightDownloadsRef = useRef<Map<string, Promise<boolean>>>(new Map());
  const [catalogsReady, setCatalogsReady] = useState(false);

  useEffect(() => {
    if (!libraryLoaded) return;
    if (useCustomOPDSStore.getState().hasLoaded) {
      setCatalogsReady(true);
      return;
    }
    if (!hasLoadedSettings) return;
    let cancelled = false;
    void useCustomOPDSStore
      .getState()
      .loadCustomOPDSCatalogs(envConfig)
      .finally(() => {
        if (!cancelled) {
          setCatalogsReady(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [envConfig, libraryLoaded, hasLoadedSettings]);

  const pinnedCatalogs = useMemo(
    () =>
      useCustomOPDSStore
        .getState()
        .getAvailableCatalogs()
        .filter((c) => !c.disabled && c.showInBookshelf),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [catalogs],
  );

  const loadMappingsForCatalogs = useCallback(
    async (targetCatalogs: OPDSCatalog[], isCancelled?: () => boolean) => {
      if (!appService || targetCatalogs.length === 0) return;
      const queryIds = getCatalogQueryIds(targetCatalogs);
      if (queryIds.length === 0) return;
      try {
        const [entryMappings, sourceMappings] = await Promise.all([
          listOPDSEntryMappings(appService, queryIds),
          listOPDSSourceMappings(appService, queryIds),
        ]);
        if (isCancelled?.()) return;
        const store = useOPDSVirtualLibraryStore.getState();
        if (Object.keys(entryMappings).length > 0) {
          store.setEntryMappings(entryMappings);
        }
        if (Object.keys(sourceMappings).length > 0) {
          store.setSourceMappings(sourceMappings);
        }
      } catch (error) {
        if (!isCancelled?.()) {
          console.warn('[OPDS] failed to load entry/source mappings:', error);
        }
      }
    },
    [appService],
  );

  const refreshCatalog = useCallback(
    async (catalog: OPDSCatalog, options?: { force?: boolean }) => {
      if (!appService) return;
      const catalogKey = getOPDSCatalogKey(catalog);
      const store = useOPDSVirtualLibraryStore.getState();
      if (store.loadingByCatalog[catalogKey] && !options?.force) return;

      const gen = store.bumpRequestGen(catalogKey);
      store.setLoading(catalogKey, true);
      store.setLoadingMore(catalogKey, false);
      store.setError(catalogKey, null);
      try {
        const page = await fetchVirtualFeedPage(catalog);
        if (
          useOPDSVirtualLibraryStore.getState().getRequestGen(catalogKey) !== gen ||
          !isCatalogStillPinned(catalogKey)
        ) {
          return;
        }
        if (!page) {
          useOPDSVirtualLibraryStore
            .getState()
            .setError(catalogKey, _('Failed to load OPDS catalog'));
          return;
        }
        await saveOPDSVirtualFeed(appService, catalogKey, page, { append: false });
        if (
          useOPDSVirtualLibraryStore.getState().getRequestGen(catalogKey) !== gen ||
          !isCatalogStillPinned(catalogKey)
        ) {
          return;
        }
        useOPDSVirtualLibraryStore.getState().setFeed(
          catalogKey,
          {
            catalogId: catalogKey,
            feedUrl: page.feedUrl,
            nextPageUrl: page.nextPageUrl,
            fetchedAt: page.fetchedAt,
            entries: page.entries,
          },
          page.visitedUrls,
        );
      } catch (error) {
        if (
          useOPDSVirtualLibraryStore.getState().getRequestGen(catalogKey) !== gen ||
          !isCatalogStillPinned(catalogKey)
        ) {
          return;
        }
        console.error(`[OPDS] failed to refresh virtual bookshelf "${catalog.name}":`, error);
        useOPDSVirtualLibraryStore
          .getState()
          .setError(
            catalogKey,
            error instanceof Error ? error.message : _('Failed to load OPDS catalog'),
          );
      } finally {
        if (useOPDSVirtualLibraryStore.getState().getRequestGen(catalogKey) === gen) {
          useOPDSVirtualLibraryStore.getState().setLoading(catalogKey, false);
        }
      }
    },
    [appService, _],
  );

  const loadMoreCatalog = useCallback(
    async (catalog: OPDSCatalog) => {
      if (!appService) return;
      const catalogKey = getOPDSCatalogKey(catalog);
      const store = useOPDSVirtualLibraryStore.getState();
      const cached = store.feedsByCatalog[catalogKey];
      if (
        !cached?.nextPageUrl ||
        store.loadingByCatalog[catalogKey] ||
        store.loadingMoreByCatalog[catalogKey]
      ) {
        return;
      }

      const gen = store.getRequestGen(catalogKey);
      const pageUrl = cached.nextPageUrl;
      const visitedUrls = new Set(
        store.visitedPagesByCatalog[catalogKey] ?? (cached.feedUrl ? [cached.feedUrl] : []),
      );
      if (visitedUrls.has(pageUrl)) {
        store.appendEntries(catalogKey, [], undefined, cached.fetchedAt);
        return;
      }

      store.setLoadingMore(catalogKey, true);
      store.setError(catalogKey, null);
      try {
        const page = await fetchVirtualFeedPage(catalog, pageUrl, visitedUrls);
        if (
          useOPDSVirtualLibraryStore.getState().getRequestGen(catalogKey) !== gen ||
          !isCatalogStillPinned(catalogKey)
        ) {
          return;
        }
        if (!page) {
          useOPDSVirtualLibraryStore
            .getState()
            .setError(catalogKey, _('Failed to load more books'));
          return;
        }
        await saveOPDSVirtualFeed(appService, catalogKey, page, { append: true });
        if (
          useOPDSVirtualLibraryStore.getState().getRequestGen(catalogKey) !== gen ||
          !isCatalogStillPinned(catalogKey)
        ) {
          return;
        }
        useOPDSVirtualLibraryStore
          .getState()
          .appendEntries(
            catalogKey,
            page.entries,
            page.nextPageUrl,
            page.fetchedAt,
            pageUrl,
            page.feedUrl,
          );
      } catch (error) {
        if (
          useOPDSVirtualLibraryStore.getState().getRequestGen(catalogKey) !== gen ||
          !isCatalogStillPinned(catalogKey)
        ) {
          return;
        }
        console.error(`[OPDS] failed to paginate virtual bookshelf "${catalog.name}":`, error);
        useOPDSVirtualLibraryStore
          .getState()
          .setError(
            catalogKey,
            error instanceof Error ? error.message : _('Failed to load more books'),
          );
      } finally {
        if (useOPDSVirtualLibraryStore.getState().getRequestGen(catalogKey) === gen) {
          useOPDSVirtualLibraryStore.getState().setLoadingMore(catalogKey, false);
        }
      }
    },
    [appService, _],
  );

  // Hydrate cached feeds & entry/source mappings from opds.db when library loads or
  // pinned catalogs change; prune unpinned catalogs and fetch page 1 when cache is absent or stale.
  useEffect(() => {
    if (!libraryLoaded || !catalogsReady || !appService) return;

    let cancelled = false;
    const pinnedKeys = Array.from(new Set(pinnedCatalogs.map(getOPDSCatalogKey)));
    const pinnedKeySet = new Set(pinnedKeys);

    const storeNow = useOPDSVirtualLibraryStore.getState();
    for (const existingKey of Object.keys(storeNow.feedsByCatalog)) {
      if (!pinnedKeySet.has(existingKey)) {
        storeNow.removeCatalog(existingKey);
      }
    }
    const latestStore = useOPDSVirtualLibraryStore.getState();
    for (const hydratedKey of Array.from(hydratedCatalogsRef.current.keys())) {
      if (
        !pinnedKeySet.has(hydratedKey) ||
        (!latestStore.feedsByCatalog[hydratedKey] && !latestStore.loadingByCatalog[hydratedKey])
      ) {
        hydratedCatalogsRef.current.delete(hydratedKey);
      }
    }

    void pruneOPDSVirtualFeeds(appService, pinnedKeys).catch((error) => {
      if (!cancelled) {
        console.warn('[OPDS] failed to prune virtual feeds:', error);
      }
    });

    if (pinnedCatalogs.length === 0) return;

    void (async () => {
      await loadMappingsForCatalogs(pinnedCatalogs, () => cancelled);

      for (const catalog of pinnedCatalogs) {
        if (cancelled) return;
        const catalogKey = getOPDSCatalogKey(catalog);
        const targetFeedSignature = getCatalogFeedSignature(catalog);
        const previousFeedSignature = hydratedCatalogsRef.current.get(catalogKey);
        if (previousFeedSignature === targetFeedSignature) continue;

        if (previousFeedSignature !== undefined && previousFeedSignature !== targetFeedSignature) {
          const virtualStore = useOPDSVirtualLibraryStore.getState();
          virtualStore.clearCatalogFeed(catalogKey);
          try {
            await clearOPDSVirtualFeed(appService, catalogKey);
          } catch (error) {
            console.warn(`[OPDS] failed to clear stale virtual feed "${catalog.name}":`, error);
          }
          if (cancelled) return;
          hydratedCatalogsRef.current.set(catalogKey, targetFeedSignature);
          void refreshCatalog(catalog, { force: true });
          continue;
        }

        const loadGen = useOPDSVirtualLibraryStore.getState().getRequestGen(catalogKey);
        try {
          const cached = await loadOPDSVirtualFeed(appService, catalogKey);
          if (cancelled) return;
          if (
            useOPDSVirtualLibraryStore.getState().getRequestGen(catalogKey) !== loadGen ||
            !isCatalogStillPinned(catalogKey)
          ) {
            continue;
          }
          hydratedCatalogsRef.current.set(catalogKey, targetFeedSignature);
          if (cached) {
            useOPDSVirtualLibraryStore.getState().setFeed(catalogKey, cached);
            const isStale = Date.now() - cached.fetchedAt > STALE_FEED_MS;
            if (isStale) {
              void refreshCatalog(catalog);
            }
          } else {
            void refreshCatalog(catalog);
          }
        } catch (error) {
          if (cancelled) return;
          if (
            useOPDSVirtualLibraryStore.getState().getRequestGen(catalogKey) !== loadGen ||
            !isCatalogStillPinned(catalogKey)
          ) {
            continue;
          }
          hydratedCatalogsRef.current.delete(catalogKey);
          console.warn(`[OPDS] failed to hydrate virtual feed "${catalog.name}":`, error);
          void refreshCatalog(catalog);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    libraryLoaded,
    catalogsReady,
    appService,
    pinnedCatalogs,
    refreshCatalog,
    loadMappingsForCatalogs,
  ]);

  // Reload entry/source mappings when background OPDS sync finishes so
  // auto-downloaded books deduplicate immediately against virtual entries.
  useEffect(() => {
    if (!libraryLoaded || !appService || pinnedCatalogs.length === 0) return;
    let cancelled = false;
    const onSyncComplete = () => {
      void loadMappingsForCatalogs(pinnedCatalogs, () => cancelled);
    };
    eventDispatcher.on('opds-sync-complete', onSyncComplete);
    return () => {
      cancelled = true;
      eventDispatcher.off('opds-sync-complete', onSyncComplete);
    };
  }, [libraryLoaded, appService, pinnedCatalogs, loadMappingsForCatalogs]);

  const handleOPDSBookDownload = useCallback(
    async (book: Book, options?: { redownload?: boolean; silent?: boolean }): Promise<boolean> => {
      if (!appService || !book.opdsSource) return false;
      const progressKey = book.hash;
      const existingInFlight = inFlightDownloadsRef.current.get(progressKey);
      if (existingInFlight) {
        return existingInFlight;
      }

      const run = (async (): Promise<boolean> => {
        const source = book.opdsSource!;
        const storeCatalogs = useCustomOPDSStore.getState().catalogs;
        const allCatalogs =
          storeCatalogs.length > 0
            ? storeCatalogs
            : (useSettingsStore.getState().settings?.opdsCatalogs ?? []);
        const catalog = allCatalogs.find(
          (c) =>
            !c.deletedAt &&
            !c.disabled &&
            (getOPDSCatalogKey(c) === source.catalogId || c.id === source.catalogId),
        );
        if (!catalog) {
          if (!options?.silent) {
            eventDispatcher.dispatch('toast', {
              message: _('OPDS catalog is no longer available'),
              type: 'error',
            });
          }
          return false;
        }

        let settled = false;
        const throttle = createProgressThrottle((progress: ProgressPayload) => {
          setBooksTransferProgress((prev) => {
            const next = toProgressPercent(progress);
            if (prev[progressKey] === next) return prev;
            return { ...prev, [progressKey]: next };
          });
        }, PROGRESS_THROTTLE_MS);
        throttle.push({ progress: 0, total: 0, transferSpeed: 0 });
        const doneProgress = () => {
          settled = true;
          throttle.cancel();
          setBooksTransferProgress((prev) => {
            if (prev[progressKey] == null) return prev;
            const next = { ...prev };
            delete next[progressKey];
            return next;
          });
        };

        try {
          const currentLibrary = [...useLibraryStore.getState().library];
          const snapshotSize = currentLibrary.length;
          const { book: importedBook } = await downloadOPDSItem(
            {
              entryId: source.entryId,
              title: book.title,
              acquisitionHref: source.acquisitionUrl,
              baseURL: catalog.url,
              mimeType: source.mimeType,
              coverHref: source.coverUrl,
              updated: source.updated,
              metadata: normalizeOPDSMetadata(book.metadata),
            },
            catalog,
            appService,
            currentLibrary,
            {
              forceDownload: Boolean(
                options?.redownload || (!isVirtualOPDSBook(book) && !book.downloadedAt),
              ),
              attachOpdsSource: true,
              onProgress: (progress) => {
                if (!settled) throttle.push(progress);
              },
            },
          );

          const retiredTombstones = currentLibrary
            .slice(snapshotSize)
            .filter((entry) => entry.hash !== importedBook.hash);
          await updateBooks(envConfig, [importedBook, ...retiredTombstones]);

          const catalogKey = getOPDSCatalogKey(catalog);
          const virtualStore = useOPDSVirtualLibraryStore.getState();
          virtualStore.recordEntryMapping(catalogKey, source.entryId, importedBook.hash);
          if (source.acquisitionUrl) {
            virtualStore.recordSourceMapping(catalogKey, source.acquisitionUrl, importedBook.hash);
          }
          if (source.catalogId && source.catalogId !== catalogKey) {
            virtualStore.recordEntryMapping(source.catalogId, source.entryId, importedBook.hash);
            if (source.acquisitionUrl) {
              virtualStore.recordSourceMapping(
                source.catalogId,
                source.acquisitionUrl,
                importedBook.hash,
              );
            }
          }

          // Deliberately do NOT call queueOPDSBookUploads: OPDS bookshelf downloads
          // stay anchored to the OPDS server rather than pushing to Readest Cloud.
          return true;
        } catch (error) {
          console.error(`[OPDS] failed to download "${book.title}":`, error);
          if (!options?.silent) {
            eventDispatcher.dispatch('toast', {
              message: _('Failed to download book: {{title}}', { title: book.title }),
              type: 'error',
            });
          }
          return false;
        } finally {
          doneProgress();
        }
      })();

      inFlightDownloadsRef.current.set(progressKey, run);
      try {
        return await run;
      } finally {
        if (inFlightDownloadsRef.current.get(progressKey) === run) {
          inFlightDownloadsRef.current.delete(progressKey);
        }
      }
    },
    [appService, envConfig, setBooksTransferProgress, updateBooks, _],
  );

  return {
    pinnedCatalogs,
    refreshCatalog,
    loadMoreCatalog,
    handleOPDSBookDownload,
  };
};
