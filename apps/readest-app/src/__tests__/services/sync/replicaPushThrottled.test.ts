// @vitest-environment node
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

// The sync API answers 429 while an account is throttled. A replica push that
// meets it must stay queued for the next flush: if the client reads the 429 as
// a row rejection, it splits the batch, every retry is throttled too, and each
// row is marked rejected and never pushed again until it is edited.

vi.mock('@/utils/access', () => ({ getAccessToken: vi.fn(async () => 'tok') }));
vi.mock('@/services/environment', () => ({ getAPIBaseUrl: () => 'https://example.test' }));
vi.mock('@/utils/usage', () => ({ UsageStatsManager: { trackUsage: vi.fn() } }));
vi.mock('@opennextjs/cloudflare', () => ({
  getCloudflareContext: () => ({
    env: { SYNC_RATE_LIMITER: { limit: async () => ({ success: false }) } },
  }),
}));

import { HlcGenerator, hlcPack } from '@/libs/crdt';
import { ReplicaSyncClient } from '@/libs/replicaSyncClient';
import { throttleSync } from '@/libs/syncThrottle';
import { ReplicaSyncManager } from '@/services/sync/replicaSyncManager';
import type { Hlc, ReplicaRow } from '@/types/replica';

const NOW = 1_700_000_000_000;
const HLC = hlcPack(NOW, 0, 'dev-a') as Hlc;

const row = (id: string): ReplicaRow => ({
  user_id: 'u1',
  kind: 'dictionary',
  replica_id: id,
  fields_jsonb: { name: { v: id, t: HLC, s: 'dev-a' } },
  manifest_jsonb: null,
  deleted_at_ts: null,
  reincarnation: null,
  updated_at_ts: HLC,
  schema_version: 1,
});

const fetchMock = vi.fn();

const makeManager = () =>
  new ReplicaSyncManager({
    hlc: new HlcGenerator('dev-a', () => NOW),
    client: new ReplicaSyncClient(),
    debounceMs: 5000,
    cursorStore: { get: () => null, set: () => {} },
  });

beforeEach(() => {
  fetchMock.mockReset();
  globalThis.fetch = fetchMock as unknown as typeof fetch;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('replica push while the account is throttled', () => {
  test.each([
    ['the sync API throttle', async () => (await throttleSync('u1', 'other'))!],
    ['a bare 429 with no body', async () => new Response('', { status: 429 })],
  ])('keeps the rows queued on %s, and pushes them at the next flush', async (_, make429) => {
    const throttled = await make429();
    const body = await throttled.text();
    fetchMock.mockImplementation(async () => new Response(body, { status: 429 }));

    const manager = makeManager();
    manager.markDirty(row('a'));
    manager.markDirty(row('b'));

    await expect(manager.flush()).rejects.toMatchObject({ code: 'RATE_LIMITED' });
    // One refused request, not a retry per kind and per row.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(manager.pendingCount()).toBe(2);

    fetchMock.mockReset();
    fetchMock.mockImplementation(
      async (_url: string, init: RequestInit) =>
        new Response(JSON.stringify({ rows: JSON.parse(init.body as string).rows }), {
          status: 200,
        }),
    );
    await manager.flush();
    const pushed = fetchMock.mock.calls.flatMap(
      ([, init]) => JSON.parse((init as RequestInit).body as string).rows as ReplicaRow[],
    );
    expect(pushed.map((r) => r.replica_id).sort()).toEqual(['a', 'b']);
    expect(manager.pendingCount()).toBe(0);
  });
});
