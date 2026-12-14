import { create } from 'zustand';
import type { OPDSVirtualEntry, OPDSVirtualFeedCache } from '@/services/opds/virtualFeed';
import { getVirtualBookHash } from '@/services/opds/virtualBook';
import { onOPDSBlobUrlEvicted, releaseOPDSBlobUrl } from '@/services/opds/blobUrlCache';

export const getOPDSCoverUrlKey = (
  bookHash: string,
  coverUrl?: string,
  updated?: string,
  authVersion?: string,
): string =>
  authVersion
    ? `${bookHash}\0${coverUrl ?? ''}\0${updated ?? ''}\0${authVersion}`
    : `${bookHash}\0${coverUrl ?? ''}\0${updated ?? ''}`;

const revokeBlobUrl = (url: string | undefined) => {
  if (url && typeof releaseOPDSBlobUrl === 'function') {
    releaseOPDSBlobUrl(url);
  }
};

const releaseUnusedBlobUrls = (
  candidates: Iterable<string | undefined>,
  remaining: Record<string, string>,
) => {
  const stillReferenced = new Set(Object.values(remaining));
  const released = new Set<string>();
  for (const url of candidates) {
    if (!url || stillReferenced.has(url) || released.has(url)) continue;
    released.add(url);
    revokeBlobUrl(url);
  }
};

interface OPDSVirtualLibraryState {
  feedsByCatalog: Record<string, OPDSVirtualFeedCache>;
  loadingByCatalog: Record<string, boolean>;
  loadingMoreByCatalog: Record<string, boolean>;
  errorsByCatalog: Record<string, string | null>;
  requestGenByCatalog: Record<string, number>;
  visitedPagesByCatalog: Record<string, string[]>;
  /** catalogId -> { entryId -> bookHash } */
  entryMappings: Record<string, Record<string, string>>;
  /** catalogId -> { sourceUrl -> bookHash } */
  sourceMappings: Record<string, Record<string, string>>;
  /** `${bookHash}\0${coverUrl}\0${updated}` -> resolved cover URL (cached image or direct URL) */
  coverUrls: Record<string, string>;

  bumpRequestGen: (catalogId: string) => number;
  getRequestGen: (catalogId: string) => number;
  setFeed: (catalogId: string, feed: OPDSVirtualFeedCache) => void;
  appendEntries: (
    catalogId: string,
    entries: OPDSVirtualEntry[],
    nextPageUrl: string | undefined,
    fetchedAt: number,
    pageUrl?: string,
  ) => void;
  removeCatalog: (catalogId: string) => void;
  setLoading: (catalogId: string, loading: boolean) => void;
  setLoadingMore: (catalogId: string, loadingMore: boolean) => void;
  setError: (catalogId: string, error: string | null) => void;
  setEntryMappings: (mappings: Record<string, Record<string, string>>) => void;
  setSourceMappings: (mappings: Record<string, Record<string, string>>) => void;
  recordEntryMapping: (catalogId: string, entryId: string, bookHash: string) => void;
  recordSourceMapping: (catalogId: string, sourceUrl: string, bookHash: string) => void;
  setCoverUrl: (coverKey: string, url: string) => void;
  reset: () => void;
}

export const useOPDSVirtualLibraryStore = create<OPDSVirtualLibraryState>((set, get) => ({
  feedsByCatalog: {},
  loadingByCatalog: {},
  loadingMoreByCatalog: {},
  errorsByCatalog: {},
  requestGenByCatalog: {},
  visitedPagesByCatalog: {},
  entryMappings: {},
  sourceMappings: {},
  coverUrls: {},

  bumpRequestGen: (catalogId) => {
    const nextGen = (get().requestGenByCatalog[catalogId] ?? 0) + 1;
    set((state) => ({
      requestGenByCatalog: {
        ...state.requestGenByCatalog,
        [catalogId]: nextGen,
      },
    }));
    return nextGen;
  },

  getRequestGen: (catalogId) => get().requestGenByCatalog[catalogId] ?? 0,

  setFeed: (catalogId, feed) =>
    set((state) => {
      const existing = state.feedsByCatalog[catalogId];
      let nextCoverUrls = state.coverUrls;

      if (existing && existing.entries.length > 0) {
        const nextValidKeys = new Set(
          feed.entries.map((entry) =>
            getOPDSCoverUrlKey(
              getVirtualBookHash(catalogId, entry.entryId),
              entry.coverUrl,
              entry.updated,
            ),
          ),
        );
        const oldPrefixes = new Set(
          existing.entries.map((entry) => `${getVirtualBookHash(catalogId, entry.entryId)}\0`),
        );
        let mutated = false;
        const pruned = { ...state.coverUrls };
        const removedUrls: string[] = [];
        for (const [key, url] of Object.entries(state.coverUrls)) {
          const matchesCatalog = Array.from(oldPrefixes).some((prefix) => key.startsWith(prefix));
          const matchesValidKey =
            nextValidKeys.has(key) ||
            Array.from(nextValidKeys).some((validKey) => key.startsWith(`${validKey}\0`));
          if (matchesCatalog && !matchesValidKey) {
            removedUrls.push(url);
            delete pruned[key];
            mutated = true;
          }
        }
        if (mutated) {
          releaseUnusedBlobUrls(removedUrls, pruned);
          nextCoverUrls = pruned;
        }
      }

      return {
        feedsByCatalog: {
          ...state.feedsByCatalog,
          [catalogId]: feed,
        },
        visitedPagesByCatalog: {
          ...state.visitedPagesByCatalog,
          [catalogId]: feed.feedUrl ? [feed.feedUrl] : [],
        },
        errorsByCatalog: {
          ...state.errorsByCatalog,
          [catalogId]: null,
        },
        coverUrls: nextCoverUrls,
      };
    }),

  appendEntries: (catalogId, newEntries, nextPageUrl, fetchedAt, pageUrl) =>
    set((state) => {
      const existing = state.feedsByCatalog[catalogId];
      if (!existing) return state;
      const seen = new Set(existing.entries.map((e) => e.entryId));
      const merged = [...existing.entries];
      for (const entry of newEntries) {
        if (!seen.has(entry.entryId)) {
          seen.add(entry.entryId);
          merged.push({ ...entry, position: merged.length });
        }
      }
      const existingVisited =
        state.visitedPagesByCatalog[catalogId] ?? (existing.feedUrl ? [existing.feedUrl] : []);
      const nextVisited =
        pageUrl && !existingVisited.includes(pageUrl)
          ? [...existingVisited, pageUrl]
          : existingVisited;
      return {
        feedsByCatalog: {
          ...state.feedsByCatalog,
          [catalogId]: {
            ...existing,
            entries: merged,
            nextPageUrl,
            fetchedAt,
          },
        },
        visitedPagesByCatalog: {
          ...state.visitedPagesByCatalog,
          [catalogId]: nextVisited,
        },
        errorsByCatalog: {
          ...state.errorsByCatalog,
          [catalogId]: null,
        },
      };
    }),

  removeCatalog: (catalogId) =>
    set((state) => {
      const existing = state.feedsByCatalog[catalogId];
      const { [catalogId]: _f, ...feedsByCatalog } = state.feedsByCatalog;
      const { [catalogId]: _l, ...loadingByCatalog } = state.loadingByCatalog;
      const { [catalogId]: _m, ...loadingMoreByCatalog } = state.loadingMoreByCatalog;
      const { [catalogId]: _e, ...errorsByCatalog } = state.errorsByCatalog;
      const { [catalogId]: _v, ...visitedPagesByCatalog } = state.visitedPagesByCatalog;

      let nextCoverUrls = state.coverUrls;
      if (existing && existing.entries.length > 0) {
        const prefixes = new Set(
          existing.entries.map((entry) => `${getVirtualBookHash(catalogId, entry.entryId)}\0`),
        );
        let mutated = false;
        const pruned = { ...state.coverUrls };
        const removedUrls: string[] = [];
        for (const [key, url] of Object.entries(state.coverUrls)) {
          if (Array.from(prefixes).some((prefix) => key.startsWith(prefix))) {
            removedUrls.push(url);
            delete pruned[key];
            mutated = true;
          }
        }
        if (mutated) {
          releaseUnusedBlobUrls(removedUrls, pruned);
          nextCoverUrls = pruned;
        }
      }

      return {
        feedsByCatalog,
        loadingByCatalog,
        loadingMoreByCatalog,
        errorsByCatalog,
        visitedPagesByCatalog,
        requestGenByCatalog: {
          ...state.requestGenByCatalog,
          [catalogId]: (state.requestGenByCatalog[catalogId] ?? 0) + 1,
        },
        coverUrls: nextCoverUrls,
      };
    }),

  setLoading: (catalogId, loading) =>
    set((state) => ({
      loadingByCatalog: {
        ...state.loadingByCatalog,
        [catalogId]: loading,
      },
    })),

  setLoadingMore: (catalogId, loadingMore) =>
    set((state) => ({
      loadingMoreByCatalog: {
        ...state.loadingMoreByCatalog,
        [catalogId]: loadingMore,
      },
    })),

  setError: (catalogId, error) =>
    set((state) => ({
      errorsByCatalog: {
        ...state.errorsByCatalog,
        [catalogId]: error,
      },
    })),

  setEntryMappings: (mappings) =>
    set((state) => {
      const next: Record<string, Record<string, string>> = { ...state.entryMappings };
      for (const [catalogId, entries] of Object.entries(mappings)) {
        next[catalogId] = { ...(next[catalogId] ?? {}), ...entries };
      }
      return { entryMappings: next };
    }),

  setSourceMappings: (mappings) =>
    set((state) => {
      const next: Record<string, Record<string, string>> = { ...state.sourceMappings };
      for (const [catalogId, sources] of Object.entries(mappings)) {
        next[catalogId] = { ...(next[catalogId] ?? {}), ...sources };
      }
      return { sourceMappings: next };
    }),

  recordEntryMapping: (catalogId, entryId, bookHash) =>
    set((state) => ({
      entryMappings: {
        ...state.entryMappings,
        [catalogId]: {
          ...(state.entryMappings[catalogId] ?? {}),
          [entryId]: bookHash,
        },
      },
    })),

  recordSourceMapping: (catalogId, sourceUrl, bookHash) =>
    set((state) => ({
      sourceMappings: {
        ...state.sourceMappings,
        [catalogId]: {
          ...(state.sourceMappings[catalogId] ?? {}),
          [sourceUrl]: bookHash,
        },
      },
    })),

  setCoverUrl: (coverKey, url) =>
    set((state) => {
      const existingUrl = state.coverUrls[coverKey];
      if (existingUrl === url) return state;
      const nextCoverUrls = {
        ...state.coverUrls,
        [coverKey]: url,
      };
      if (existingUrl) {
        releaseUnusedBlobUrls([existingUrl], nextCoverUrls);
      }
      return {
        coverUrls: nextCoverUrls,
      };
    }),

  reset: () =>
    set((state) => {
      releaseUnusedBlobUrls(Object.values(state.coverUrls), {});
      return {
        feedsByCatalog: {},
        loadingByCatalog: {},
        loadingMoreByCatalog: {},
        errorsByCatalog: {},
        requestGenByCatalog: {},
        visitedPagesByCatalog: {},
        entryMappings: {},
        sourceMappings: {},
        coverUrls: {},
      };
    }),
}));

if (typeof onOPDSBlobUrlEvicted === 'function') {
  onOPDSBlobUrlEvicted((evictedUrl) => {
    useOPDSVirtualLibraryStore.setState((state) => {
      let mutated = false;
      const nextCoverUrls = { ...state.coverUrls };
      for (const [key, url] of Object.entries(state.coverUrls)) {
        if (url === evictedUrl) {
          delete nextCoverUrls[key];
          mutated = true;
        }
      }
      return mutated ? { coverUrls: nextCoverUrls } : state;
    });
  });
}
