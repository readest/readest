import { md5 } from 'js-md5';
import { create } from 'zustand';
import { MAX_VIRTUAL_ENTRIES_PER_CATALOG } from '@/services/opds/types';
import type { OPDSVirtualEntry, OPDSVirtualFeedCache } from '@/services/opds/virtualFeed';
import { getVirtualBookHash, normalizeOPDSSourceUrl } from '@/services/opds/virtualBook';
import {
  evictOPDSBlobUrl,
  isOPDSBlobUrlRevoked,
  onOPDSBlobUrlEvicted,
} from '@/services/opds/blobUrlCache';

export const MAX_COVER_URLS = 500;

export const getOPDSCoverUrlKey = (
  bookHash: string,
  coverUrl?: string,
  updated?: string,
  authVersion?: string,
): string =>
  authVersion
    ? `${bookHash}\0${coverUrl ?? ''}\0${updated ?? ''}\0${md5(authVersion)}`
    : `${bookHash}\0${coverUrl ?? ''}\0${updated ?? ''}`;

const revokeBlobUrl = (url: string | undefined) => {
  if (url && typeof evictOPDSBlobUrl === 'function') {
    evictOPDSBlobUrl(url);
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
  /** `${bookHash}\0${coverUrl}\0${updated}[\0${md5(authVersion)}]` -> resolved cover URL */
  coverUrls: Record<string, string>;

  bumpRequestGen: (catalogId: string) => number;
  getRequestGen: (catalogId: string) => number;
  setFeed: (catalogId: string, feed: OPDSVirtualFeedCache, visitedUrls?: string[]) => void;
  appendEntries: (
    catalogId: string,
    entries: OPDSVirtualEntry[],
    nextPageUrl: string | undefined,
    fetchedAt: number,
    pageUrl?: string,
    feedUrl?: string,
  ) => void;
  clearCatalogFeed: (catalogId: string) => void;
  removeCatalog: (catalogId: string) => void;
  invalidateCatalogCovers: (catalogId: string) => void;
  removeMappingsByBookHash: (bookHash: string) => void;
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

  setFeed: (catalogId, feed, visitedUrls) =>
    set((state) => {
      const cappedEntries =
        feed.entries.length > MAX_VIRTUAL_ENTRIES_PER_CATALOG
          ? feed.entries.slice(0, MAX_VIRTUAL_ENTRIES_PER_CATALOG)
          : feed.entries;
      const normalizedFeed: OPDSVirtualFeedCache = {
        ...feed,
        entries: cappedEntries,
        nextPageUrl:
          cappedEntries.length >= MAX_VIRTUAL_ENTRIES_PER_CATALOG ? undefined : feed.nextPageUrl,
      };
      const existing = state.feedsByCatalog[catalogId];
      let nextCoverUrls = state.coverUrls;

      if (existing && existing.entries.length > 0) {
        const nextValidKeys = new Set(
          normalizedFeed.entries.map((entry) =>
            getOPDSCoverUrlKey(
              getVirtualBookHash(catalogId, entry.entryId),
              entry.coverUrl,
              entry.updated,
            ),
          ),
        );
        const oldHashes = new Set(
          existing.entries.map((entry) => getVirtualBookHash(catalogId, entry.entryId)),
        );
        let mutated = false;
        const pruned = { ...state.coverUrls };
        const removedUrls: string[] = [];
        for (const [key, url] of Object.entries(state.coverUrls)) {
          const parts = key.split('\0');
          const bookHash = parts[0] ?? '';
          const baseKey = `${bookHash}\0${parts[1] ?? ''}\0${parts[2] ?? ''}`;
          if (oldHashes.has(bookHash) && !nextValidKeys.has(baseKey)) {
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
          [catalogId]: normalizedFeed,
        },
        visitedPagesByCatalog: {
          ...state.visitedPagesByCatalog,
          [catalogId]: Array.from(
            new Set([
              ...(visitedUrls ?? []).filter(Boolean),
              ...(normalizedFeed.feedUrl ? [normalizedFeed.feedUrl] : []),
            ]),
          ),
        },
        errorsByCatalog: {
          ...state.errorsByCatalog,
          [catalogId]: null,
        },
        coverUrls: nextCoverUrls,
      };
    }),

  appendEntries: (catalogId, newEntries, nextPageUrl, _fetchedAt, pageUrl, feedUrl) =>
    set((state) => {
      const existing = state.feedsByCatalog[catalogId];
      if (!existing) return state;
      const seen = new Set(existing.entries.map((e) => e.entryId));
      const merged = [...existing.entries];
      for (const entry of newEntries) {
        if (merged.length >= MAX_VIRTUAL_ENTRIES_PER_CATALOG) break;
        if (!seen.has(entry.entryId)) {
          seen.add(entry.entryId);
          merged.push({ ...entry, position: merged.length });
        }
      }
      const existingVisited =
        state.visitedPagesByCatalog[catalogId] ?? (existing.feedUrl ? [existing.feedUrl] : []);
      const visitedSet = new Set(existingVisited);
      let visitedChanged = false;
      for (const candidate of [pageUrl, feedUrl]) {
        if (candidate && !visitedSet.has(candidate)) {
          visitedSet.add(candidate);
          visitedChanged = true;
        }
      }
      const nextVisited = visitedChanged ? Array.from(visitedSet) : existingVisited;
      const effectiveNextPageUrl =
        merged.length >= MAX_VIRTUAL_ENTRIES_PER_CATALOG ? undefined : nextPageUrl;
      return {
        feedsByCatalog: {
          ...state.feedsByCatalog,
          [catalogId]: {
            ...existing,
            entries: merged,
            nextPageUrl: effectiveNextPageUrl,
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

  clearCatalogFeed: (catalogId) =>
    set((state) => {
      const existing = state.feedsByCatalog[catalogId];
      const { [catalogId]: _f, ...feedsByCatalog } = state.feedsByCatalog;
      const { [catalogId]: _l, ...loadingByCatalog } = state.loadingByCatalog;
      const { [catalogId]: _m, ...loadingMoreByCatalog } = state.loadingMoreByCatalog;
      const { [catalogId]: _e, ...errorsByCatalog } = state.errorsByCatalog;
      const { [catalogId]: _v, ...visitedPagesByCatalog } = state.visitedPagesByCatalog;

      let nextCoverUrls = state.coverUrls;
      if (existing && existing.entries.length > 0) {
        const catalogHashes = new Set(
          existing.entries.map((entry) => getVirtualBookHash(catalogId, entry.entryId)),
        );
        let mutated = false;
        const pruned = { ...state.coverUrls };
        const removedUrls: string[] = [];
        for (const [key, url] of Object.entries(state.coverUrls)) {
          const bookHash = key.split('\0')[0] ?? '';
          if (catalogHashes.has(bookHash)) {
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

  removeCatalog: (catalogId) =>
    set((state) => {
      const existing = state.feedsByCatalog[catalogId];
      const { [catalogId]: _f, ...feedsByCatalog } = state.feedsByCatalog;
      const { [catalogId]: _l, ...loadingByCatalog } = state.loadingByCatalog;
      const { [catalogId]: _m, ...loadingMoreByCatalog } = state.loadingMoreByCatalog;
      const { [catalogId]: _e, ...errorsByCatalog } = state.errorsByCatalog;
      const { [catalogId]: _v, ...visitedPagesByCatalog } = state.visitedPagesByCatalog;
      const { [catalogId]: _em, ...entryMappings } = state.entryMappings;
      const { [catalogId]: _sm, ...sourceMappings } = state.sourceMappings;

      let nextCoverUrls = state.coverUrls;
      if (existing && existing.entries.length > 0) {
        const catalogHashes = new Set(
          existing.entries.map((entry) => getVirtualBookHash(catalogId, entry.entryId)),
        );
        let mutated = false;
        const pruned = { ...state.coverUrls };
        const removedUrls: string[] = [];
        for (const [key, url] of Object.entries(state.coverUrls)) {
          const bookHash = key.split('\0')[0] ?? '';
          if (catalogHashes.has(bookHash)) {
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
        entryMappings,
        sourceMappings,
        requestGenByCatalog: {
          ...state.requestGenByCatalog,
          [catalogId]: (state.requestGenByCatalog[catalogId] ?? 0) + 1,
        },
        coverUrls: nextCoverUrls,
      };
    }),

  invalidateCatalogCovers: (catalogId) =>
    set((state) => {
      const existing = state.feedsByCatalog[catalogId];
      if (!existing || existing.entries.length === 0) return state;
      const catalogHashes = new Set(
        existing.entries.map((entry) => getVirtualBookHash(catalogId, entry.entryId)),
      );
      let mutated = false;
      const pruned = { ...state.coverUrls };
      const removedUrls: string[] = [];
      for (const [key, url] of Object.entries(state.coverUrls)) {
        const bookHash = key.split('\0')[0] ?? '';
        if (catalogHashes.has(bookHash)) {
          removedUrls.push(url);
          delete pruned[key];
          mutated = true;
        }
      }
      if (!mutated) return state;
      releaseUnusedBlobUrls(removedUrls, pruned);
      return { coverUrls: pruned };
    }),

  removeMappingsByBookHash: (bookHash) =>
    set((state) => {
      if (!bookHash) return state;
      let entryMutated = false;
      const nextEntryMappings: Record<string, Record<string, string>> = {};
      for (const [catalogId, map] of Object.entries(state.entryMappings)) {
        let catalogMutated = false;
        const filtered: Record<string, string> = {};
        for (const [entryId, hash] of Object.entries(map)) {
          if (hash === bookHash) {
            catalogMutated = true;
            entryMutated = true;
          } else {
            filtered[entryId] = hash;
          }
        }
        if (catalogMutated) {
          if (Object.keys(filtered).length > 0) {
            nextEntryMappings[catalogId] = filtered;
          }
        } else {
          nextEntryMappings[catalogId] = map;
        }
      }

      let sourceMutated = false;
      const nextSourceMappings: Record<string, Record<string, string>> = {};
      for (const [catalogId, map] of Object.entries(state.sourceMappings)) {
        let catalogMutated = false;
        const filtered: Record<string, string> = {};
        for (const [sourceUrl, hash] of Object.entries(map)) {
          if (hash === bookHash) {
            catalogMutated = true;
            sourceMutated = true;
          } else {
            filtered[sourceUrl] = hash;
          }
        }
        if (catalogMutated) {
          if (Object.keys(filtered).length > 0) {
            nextSourceMappings[catalogId] = filtered;
          }
        } else {
          nextSourceMappings[catalogId] = map;
        }
      }

      if (!entryMutated && !sourceMutated) return state;
      return {
        ...(entryMutated ? { entryMappings: nextEntryMappings } : {}),
        ...(sourceMutated ? { sourceMappings: nextSourceMappings } : {}),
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

  recordSourceMapping: (catalogId, sourceUrl, bookHash) => {
    const normalizedUrl = normalizeOPDSSourceUrl(sourceUrl);
    if (!normalizedUrl) return;
    set((state) => ({
      sourceMappings: {
        ...state.sourceMappings,
        [catalogId]: {
          ...(state.sourceMappings[catalogId] ?? {}),
          [normalizedUrl]: bookHash,
        },
      },
    }));
  },

  setCoverUrl: (coverKey, url) =>
    set((state) => {
      if (typeof isOPDSBlobUrlRevoked === 'function' && isOPDSBlobUrlRevoked(url)) {
        return state;
      }
      const existingUrl = state.coverUrls[coverKey];
      if (existingUrl === url) return state;
      const nextCoverUrls: Record<string, string> = { ...state.coverUrls };
      if (existingUrl !== undefined) {
        delete nextCoverUrls[coverKey];
      }
      nextCoverUrls[coverKey] = url;

      const removedUrls: Array<string | undefined> = [];
      if (existingUrl) {
        removedUrls.push(existingUrl);
      }

      const keys = Object.keys(nextCoverUrls);
      if (keys.length > MAX_COVER_URLS) {
        const overflow = keys.length - MAX_COVER_URLS;
        for (let i = 0; i < overflow; i++) {
          const evictKey = keys[i]!;
          removedUrls.push(nextCoverUrls[evictKey]);
          delete nextCoverUrls[evictKey];
        }
      }

      if (removedUrls.length > 0) {
        releaseUnusedBlobUrls(removedUrls, nextCoverUrls);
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
