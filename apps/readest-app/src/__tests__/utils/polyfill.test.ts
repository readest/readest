import { afterEach, describe, expect, it, vi } from 'vitest';

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const loadPolyfill = async (randomUUID?: () => string) => {
  const getRandomValues = crypto.getRandomValues.bind(crypto);
  vi.stubGlobal('crypto', { getRandomValues, randomUUID });
  vi.resetModules();
  await import('@/utils/polyfill');
};

describe('crypto.randomUUID polyfill', () => {
  afterEach(() => vi.unstubAllGlobals());

  // Browsers leave it out on a page served over plain HTTP, such as a
  // self-hosted site opened by its LAN address.
  it('makes v4 UUIDs where the browser has none', async () => {
    await loadPolyfill();
    const ids = [crypto.randomUUID(), crypto.randomUUID()];
    expect(ids[0]).toMatch(UUID_V4);
    expect(ids[1]).toMatch(UUID_V4);
    expect(ids[0]).not.toBe(ids[1]);
  });

  it("keeps the browser's own", async () => {
    await loadPolyfill(() => 'native');
    expect(crypto.randomUUID()).toBe('native');
  });
});
