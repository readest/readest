const MAX_BLOB_URL_CACHE_SIZE = 200;
const MAX_REVOKED_BLOB_TRACKING = 1000;

// Bounded LRU cache for Web `blob:` object URLs so repeated cover lookups
// reuse existing object URLs and evict/revoke old ones cleanly.
const webBlobUrlCache = new Map<string, string>();
const blobRefCounts = new Map<string, number>();
const deferredEvictionUrls = new Set<string>();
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

const revokeBlobUrlOnce = (url: string): void => {
  for (const [key, cachedUrl] of webBlobUrlCache.entries()) {
    if (cachedUrl === url) {
      webBlobUrlCache.delete(key);
    }
  }
  deferredEvictionUrls.delete(url);
  blobRefCounts.delete(url);

  if (revokedBlobUrls.has(url)) return;
  revokedBlobUrls.add(url);
  if (revokedBlobUrls.size > MAX_REVOKED_BLOB_TRACKING) {
    const oldest = revokedBlobUrls.values().next().value;
    if (oldest !== undefined) revokedBlobUrls.delete(oldest);
  }

  notifyBlobEvicted(url);

  if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // ignore
    }
  }
};

/**
 * Subscribe to eviction/revocation notifications for cached OPDS `blob:` URLs.
 * Returns an unsubscribe function.
 */
export const onOPDSBlobUrlEvicted = (listener: (url: string) => void): (() => void) => {
  blobEvictionListeners.add(listener);
  return () => {
    blobEvictionListeners.delete(listener);
  };
};

/**
 * Returns true if the given OPDS `blob:` URL has already been revoked.
 */
export const isOPDSBlobUrlRevoked = (url: string): boolean => revokedBlobUrls.has(url);

/**
 * Increment the active consumer reference count for an OPDS `blob:` URL so
 * LRU eviction will not revoke it while mounted components still render it.
 */
export const retainOPDSBlobUrl = (url: string | null | undefined): void => {
  if (!url || !url.startsWith('blob:') || revokedBlobUrls.has(url)) return;
  blobRefCounts.set(url, (blobRefCounts.get(url) ?? 0) + 1);
};

/**
 * Decrement the reference count for an OPDS `blob:` URL, or force-release it
 * when no retainers remain. Notifies eviction listeners before revoking the
 * object URL, at most once per URL.
 */
/**
 * Evict an OPDS `blob:` URL from caches without consuming an active consumer's
 * retain reference. If any mounted component still retains the URL, revocation
 * is deferred until its last `releaseOPDSBlobUrl` call; otherwise it is revoked
 * immediately.
 */
export const evictOPDSBlobUrl = (url: string | null | undefined): void => {
  if (!url || !url.startsWith('blob:')) return;
  for (const [key, cachedUrl] of webBlobUrlCache.entries()) {
    if (cachedUrl === url) {
      webBlobUrlCache.delete(key);
    }
  }
  if ((blobRefCounts.get(url) ?? 0) > 0) {
    deferredEvictionUrls.add(url);
    return;
  }
  revokeBlobUrlOnce(url);
};

export const releaseOPDSBlobUrl = (url: string | null | undefined): void => {
  if (!url || !url.startsWith('blob:')) return;

  const currentRefs = blobRefCounts.get(url) ?? 0;
  if (currentRefs > 1) {
    blobRefCounts.set(url, currentRefs - 1);
    return;
  }
  if (currentRefs === 1) {
    blobRefCounts.delete(url);
    if (!deferredEvictionUrls.has(url)) {
      return;
    }
  }

  revokeBlobUrlOnce(url);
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
    if ((blobRefCounts.get(prev) ?? 0) > 0) {
      deferredEvictionUrls.add(prev);
    } else {
      revokeBlobUrlOnce(prev);
    }
  } else {
    webBlobUrlCache.delete(key);
  }
  webBlobUrlCache.set(key, url);

  while (webBlobUrlCache.size > MAX_BLOB_URL_CACHE_SIZE) {
    let evictedKey: string | undefined;
    let evictedUrl: string | undefined;
    for (const [candidateKey, candidateUrl] of webBlobUrlCache.entries()) {
      if (candidateKey === key) continue;
      if ((blobRefCounts.get(candidateUrl) ?? 0) === 0) {
        evictedKey = candidateKey;
        evictedUrl = candidateUrl;
        break;
      }
    }

    if (evictedKey !== undefined) {
      webBlobUrlCache.delete(evictedKey);
      if (evictedUrl?.startsWith('blob:')) {
        revokeBlobUrlOnce(evictedUrl);
      }
      continue;
    }

    // All cached entries are currently retained: evict the oldest entry from
    // the map and defer revocation until its last retainer releases it.
    const oldestKey = webBlobUrlCache.keys().next().value;
    if (oldestKey === undefined || oldestKey === key) break;
    const oldestUrl = webBlobUrlCache.get(oldestKey);
    webBlobUrlCache.delete(oldestKey);
    if (oldestUrl?.startsWith('blob:')) {
      deferredEvictionUrls.add(oldestUrl);
    }
  }
};
