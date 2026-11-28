// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('@/utils/access', () => ({ getAccessToken: vi.fn(async () => 'token') }));
vi.mock('@/services/environment', () => ({ getAPIBaseUrl: () => 'https://example.test/api' }));

import { SyncClient } from '@/libs/sync';

// A server without /api/sync/speeds (older self-hosted builds, or before the
// route is deployed) answers 404: the client reports "no speed sync" instead
// of failing, so callers can tell it from a transient error.

const fetchMock = vi.fn();
beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

describe('SyncClient speed sync', () => {
  test('a server without the route has no speed sync', async () => {
    fetchMock.mockResolvedValue(new Response('Not Found', { status: 404 }));
    expect(await new SyncClient().pullSpeeds(null, 1000)).toBeNull();
    expect(await new SyncClient().pushSpeeds([])).toBe(false);
  });

  test('any other failure throws', async () => {
    fetchMock.mockResolvedValue(Response.json({ error: 'x' }, { status: 500 }));
    await expect(new SyncClient().pullSpeeds(null, 1000)).rejects.toThrow('Failed to pull speeds');
    await expect(new SyncClient().pushSpeeds([])).rejects.toThrow('Failed to push speeds');
  });

  test('a stored push reports success', async () => {
    fetchMock.mockResolvedValue(Response.json({ rejected: [] }));
    expect(await new SyncClient().pushSpeeds([])).toBe(true);
  });
});
