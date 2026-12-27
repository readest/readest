import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  clearCache,
  getCacheKey,
  getCacheStats,
  getFromCache,
  initCache,
  pruneCache,
  storeInCache,
} from '@/services/translators/cache';

// Test files that ran earlier in the same browser share this database and can
// leave translations in it. Importing cache.ts also starts a scan that loads
// them into memory, and under load it can land after a clear has emptied
// memory. A clear's write waits for that scan, so the second clear empties
// memory once the scan is done.
beforeEach(async () => {
  await clearCache();
  await clearCache();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await clearCache();
});

test('startup loads the surviving translation with one scan of the store', async () => {
  const pair = ['zh-Hant', 'zh-Hans', 'opencc'] as const;
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() - 1);
  await storeInCache('甄士隱夢幻識通靈', '甄士隐梦幻识通灵', ...pair);
  clock.mockRestore();
  // A translation from a previous session is on disk but not in memory.
  const text = '冷子興演說榮國府';
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('TranslationCache');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  db.transaction('translations', 'readwrite')
    .objectStore('translations')
    .put({
      key: getCacheKey(text, ...pair),
      originalText: text,
      translation: '冷子兴演说荣国府',
      sourceLang: pair[0],
      targetLang: pair[1],
      provider: pair[2],
      timestamp: Date.now(),
    });
  db.close();

  const scan = vi.spyOn(IDBObjectStore.prototype, 'getAll');
  const stop = await initCache({ pruneOptions: { maxEntries: 1 } });
  stop();
  expect(scan).toHaveBeenCalledOnce();
  expect((await getCacheStats()).memoryCacheEntries).toBe(1);
  expect(await getFromCache(text, ...pair)).toBe('冷子兴演说荣国府');
  expect(await getFromCache('甄士隱夢幻識通靈', ...pair)).toBeNull();
});

test('the newest translation survives when it fits the remaining cache budget', async () => {
  const pair = ['zh-Hant', 'zh-Hans', 'opencc'] as const;
  const now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now - 2);
  await storeInCache('甄士隱夢幻識通靈', '甄士隐梦幻识通灵', ...pair);
  const { dbCacheSizeInBytes: maxSizeInBytes } = await getCacheStats(true);
  clock.mockReturnValue(now - 1);
  await storeInCache('賈夫人仙逝揚州城', '贾夫人仙逝扬州城', ...pair);
  clock.mockReturnValue(now);
  await storeInCache('冷子興演說榮國府', '冷子兴演说荣国府', ...pair);

  expect(await pruneCache({ maxSizeInBytes, dryRun: true })).toBe(2);
  expect(await pruneCache({ maxSizeInBytes, maxEntries: 1 })).toBe(2);
  expect((await getCacheStats(true)).dbCacheEntries).toBe(1);
  expect(await getFromCache('賈夫人仙逝揚州城', ...pair)).toBeNull();
  expect(await getFromCache('冷子興演說榮國府', ...pair)).toBe('冷子兴演说荣国府');
});

test('an aborted save leaves the translation available in memory', async () => {
  const put = IDBObjectStore.prototype.put;
  vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(function (
    this: IDBObjectStore,
    value,
  ) {
    const request = put.call(this, value);
    request.onsuccess = () => this.transaction.abort();
    return request;
  });

  const pair = ['en', 'fr', 'deepl'] as const;
  expect(await storeInCache('The Pool of Tears', 'La mare aux larmes', ...pair)).toBe(false);
  expect(await getFromCache('The Pool of Tears', ...pair)).toBe('La mare aux larmes');
});
