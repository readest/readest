import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  clearCache,
  getCacheStats,
  getFromCache,
  pruneCache,
  storeInCache,
} from '@/services/translators/cache';

// Test files that ran earlier in the same browser share this database and can
// leave translations in it.
beforeEach(async () => {
  await clearCache();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await clearCache();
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
