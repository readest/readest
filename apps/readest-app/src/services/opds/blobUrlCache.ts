const MAX_BLOB_URL_CACHE_SIZE = 200;
const MAX_REVOKED_BLOB_TRACKING = 1000;

// Bounded LRU cache for Web `blob:` object URLs so repeated cover lookups
// reuse existing object URLs and evict/revoke old ones cleanly.
const webBlobUrlCache = new Map<string, string>();
const blobEvictionListeners = new Set<(url: string) => void>();
const revokedBlobUrls = new Set<string>();

const notifyBlobEvicted = (url: string): void => {
  for (const listener of [...blobEvictionListeners]) {
    try {
      listener(url);
    } catch {
      // keep notifying remaining listeners
    }
  }
};

/**
 * Subscribe to LRU eviction notifications for cached OPDS `blob:` URLs.
 * Returns an unsubscribe function.
 */
export const onOPDSBlobUrlEvicted = (listener: (url: string) => void): (() => void) => {
  blobEvictionListeners.add(listener);
  return () => {
    blobEvictionListeners.delete(listener);
  };
};

/**
 * Single-owner release for an OPDS cover `blob:` URL: removes any matching
 * entry from the LRU cache and revokes the object URL at most once.
 */
export const releaseOPDSBlobUrl = (url: string | null | undefined): void => {
  if (!url || !url.startsWith('blob:')) return;

  for (const [key, cachedUrl] of webBlobUrlCache.entries()) {
    if (cachedUrl === url) {
      webBlobUrlCache.delete(key);
    }
  }

  if (revokedBlobUrls.has(url)) return;
  revokedBlobUrls.add(url);
  if (revokedBlobUrls.size > MAX_REVOKED_BLOB_TRACKING) {
    const oldest = revokedBlobUrls.values().next().value;
    if (oldest) revokedBlobUrls.delete(oldest);
  }

  if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // ignore
    }
  }
};

export const getCachedBlobUrl = (key: string): string | undefined => {
  const existing = webBlobUrlCache.get(key);
  if (!existing) return undefined;
  webBlobUrlCache.delete(key);
  webBlobUrlCache.set(key, existing);
  return existing;
};

export const setCachedBlobUrl = (key: string, url: string): void => {
  if (!url.startsWith('blob:')) return;
  const prev = webBlobUrlCache.get(key);
  if (prev && prev !== url) {
    webBlobUrlCache.delete(key);
    notifyBlobEvicted(prev);
    releaseOPDSBlobUrl(prev);
  } else {
    webBlobUrlCache.delete(key);
  }
  webBlobUrlCache.set(key, url);
  while (webBlobUrlCache.size > MAX_BLOB_URL_CACHE_SIZE) {
    const oldestKey = webBlobUrlCache.keys().next().value;
    if (!oldestKey) break;
    const oldestUrl = webBlobUrlCache.get(oldestKey);
    webBlobUrlCache.delete(oldestKey);
    if (oldestUrl?.startsWith('blob:')) {
      notifyBlobEvicted(oldestUrl);
      releaseOPDSBlobUrl(oldestUrl);
    }
  }
};
