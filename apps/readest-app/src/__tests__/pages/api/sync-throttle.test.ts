// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { NextRequest } from 'next/server';

// A client that keeps re-pulling rows it already has (one account's script
// re-walked its whole library every 20 minutes, one book further each request)
// costs Supabase egress on every response. The sync routes throttle per
// account in two tiers: a requests-per-minute burst limit (Cloudflare rate
// limit binding) on every sync route, and a daily budget of bytes served by
// GET /api/sync. Over budget, pulls answer 429 until UTC midnight without
// querying Supabase.

const fromMock = vi.fn();
const rpcMock = vi.fn();
const limitMock = vi.fn();
const writeDataPoint = vi.fn();
let currentUser = 'u1';
let env: Record<string, unknown> = {};
// Cloudflare's Cache API (caches.default): one store per location, shared by
// every isolate there. This fake keeps what was put and ignores the TTL.
let cacheStore: Map<string, { body: string; cacheControl: string | null }>;
const fakeCache = {
  match: async (key: string) => {
    const hit = cacheStore.get(key);
    return hit ? new Response(hit.body) : undefined;
  },
  put: async (key: string, res: Response) => {
    cacheStore.set(key, { body: await res.text(), cacheControl: res.headers.get('Cache-Control') });
  },
};

const emptyBuilder = () => {
  const builder: Record<string, unknown> = {};
  for (const m of [
    'select',
    'eq',
    'or',
    'gt',
    'lt',
    'in',
    'is',
    'not',
    'order',
    'range',
    'limit',
  ]) {
    builder[m] = () => builder;
  }
  // biome-ignore lint/suspicious/noThenProperty: mock PostgREST builder is intentionally thenable
  (builder as { then: unknown }).then = (resolve: (v: unknown) => void) =>
    resolve({ data: nextRows.shift() ?? [], error: null });
  return builder;
};
const nextRows: unknown[][] = [];

vi.mock('@/utils/supabase', () => ({
  createSupabaseClient: () => ({
    from: (...a: unknown[]) => {
      fromMock(...a);
      return emptyBuilder();
    },
  }),
  createSupabaseAdminClient: () => ({ rpc: rpcMock }),
}));
vi.mock('@/utils/access', () => ({
  validateUserAndToken: async () => ({ user: { id: currentUser }, token: 'tok' }),
}));
vi.mock('@opennextjs/cloudflare', () => ({
  getCloudflareContext: () => ({ env }),
}));

import { GET, POST } from '@/pages/api/sync';
import { POST as replicasPOST } from '@/pages/api/sync/replicas';
import { throttleSync } from '@/libs/syncThrottle';

const get = (qs: string) =>
  GET(
    new Request(`https://web.readest.com/api/sync?${qs}`, {
      headers: { authorization: 'Bearer tok' },
    }) as unknown as NextRequest,
  );

// ~1.5 KB per row, like a books row with its metadata.
const bigRows = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    book_hash: `h${i}`,
    synced_at: new Date(1000 + i).toISOString(),
    metadata: { description: 'x'.repeat(1500) },
  }));

// The same row shape in CJK text: fewer UTF-16 code units than UTF-8 bytes.
const cjkRows = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    book_hash: `h${i}`,
    synced_at: new Date(1000 + i).toISOString(),
    metadata: { description: '书'.repeat(500) },
  }));

const utf8Bytes = (text: string) => new TextEncoder().encode(text).length;

beforeEach(() => {
  fromMock.mockClear();
  rpcMock.mockReset();
  limitMock.mockReset();
  writeDataPoint.mockClear();
  nextRows.length = 0;
  cacheStore = new Map();
  vi.stubGlobal('caches', { default: fakeCache });
  limitMock.mockResolvedValue({ success: true });
  rpcMock.mockResolvedValue({ data: 1, error: null });
  env = {
    SYNC_RATE_LIMITER: { limit: limitMock },
    SYNC_THROTTLE_AE: { writeDataPoint },
    SYNC_PULL_DAILY_BUDGET_MB: '3072',
  };
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('sync API throttle', () => {
  it('answers 429 with Retry-After before touching Supabase when the burst limit refuses', async () => {
    currentUser = 'burst-user';
    limitMock.mockResolvedValue({ success: false });

    const res = await get('type=books&since=0&limit=1000');

    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBe('60');
    // Clients that cannot read response headers get the wait from the body.
    // `code` keeps the replica client from reading the 429 as a row rejection.
    expect(await res.json()).toMatchObject({ retryAfter: 60, code: 'RATE_LIMITED' });
    expect(limitMock).toHaveBeenCalledWith({ key: 'burst-user' });
    expect(fromMock).not.toHaveBeenCalled();
  });

  it('counts AI apps on their own, so they cannot use up the sync requests', async () => {
    currentUser = 'mcp-user';
    const mcpLimit = vi.fn().mockResolvedValue({ success: false });
    env['MCP_RATE_LIMITER'] = { limit: mcpLimit };

    const res = await throttleSync('mcp-user', 'mcp');

    expect(res?.status).toBe(429);
    expect(res?.headers.get('Retry-After')).toBe('60');
    expect(mcpLimit).toHaveBeenCalledWith({ key: 'mcp-user' });
    expect(limitMock).not.toHaveBeenCalled();
    expect(writeDataPoint).toHaveBeenCalledWith({ indexes: ['mcp-user'], blobs: ['mcp'] });

    expect((await get('type=books&since=0&limit=1000')).status).toBe(200);
    expect(mcpLimit).toHaveBeenCalledTimes(1);
  });

  it('charges a large pull to the account in KB, and leaves small pulls uncharged', async () => {
    currentUser = 'charged-user';
    nextRows.push(bigRows(100));
    const res = await get('type=books&since=0&limit=1000');
    const bytes = utf8Bytes(await res.text());

    expect(res.status).toBe(200);
    expect(rpcMock).toHaveBeenCalledTimes(1);
    expect(rpcMock.mock.calls[0]![0]).toBe('increment_daily_usage');
    expect(rpcMock.mock.calls[0]![1]).toMatchObject({
      p_user_id: 'charged-user',
      p_usage_type: 'sync_pull_kb',
      p_increment: Math.ceil(bytes / 1024),
    });

    rpcMock.mockClear();
    nextRows.push(bigRows(2));
    await get('type=books&since=0&limit=1000');
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it('charges UTF-8 bytes, so a CJK body under 64K characters but over 64 KB is charged', async () => {
    currentUser = 'cjk-user';
    nextRows.push(cjkRows(60));
    const res = await get('type=books&since=0&limit=1000');
    const text = await res.text();
    expect(text.length).toBeLessThan(64 * 1024);
    expect(utf8Bytes(text)).toBeGreaterThan(64 * 1024);

    expect(rpcMock).toHaveBeenCalledTimes(1);
    expect(rpcMock.mock.calls[0]![1]).toMatchObject({
      p_usage_type: 'sync_pull_kb',
      p_increment: Math.ceil(utf8Bytes(text) / 1024),
    });
  });

  it('a charge that returns after UTC midnight does not block the new day', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-06T23:59:59.900Z'));
    currentUser = 'midnight-user';
    rpcMock.mockImplementation(async () => {
      // The RPC was sent on Dec 6 and answers with Dec 6's total on Dec 7.
      vi.setSystemTime(new Date('2026-12-07T00:00:00.100Z'));
      return { data: 3072 * 1024 + 1, error: null };
    });
    nextRows.push(bigRows(100));
    expect((await get('type=books&since=0&limit=1000')).status).toBe(200);

    expect((await get('type=books&since=5000&limit=1000')).status).toBe(200);
  });

  it("a late charge from the old day keeps the new day's block", async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    currentUser = 'straddle-user';
    const answers: ((v: unknown) => void)[] = [];
    rpcMock.mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
    const overBudget = { data: 3072 * 1024 + 1, error: null };

    // Charge A starts on Dec 6, charge B on Dec 7; B answers first.
    vi.setSystemTime(new Date('2026-12-06T23:59:59.900Z'));
    nextRows.push(bigRows(100));
    const pullA = get('type=books&since=0&limit=1000');
    await vi.waitFor(() => expect(rpcMock).toHaveBeenCalledTimes(1));
    vi.setSystemTime(new Date('2026-12-07T00:00:01Z'));
    nextRows.push(bigRows(100));
    const pullB = get('type=books&since=0&limit=1000');
    await vi.waitFor(() => expect(rpcMock).toHaveBeenCalledTimes(2));
    answers[1]!(overBudget);
    await pullB;
    answers[0]!(overBudget);
    await pullA;

    expect((await get('type=books&since=5000&limit=1000')).status).toBe(429);
  });

  it('once the daily budget is spent, answers pulls with 429 until UTC midnight without querying', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-06T20:00:00Z'));
    currentUser = 'over-budget-user';
    rpcMock.mockResolvedValue({ data: 3072 * 1024 + 1, error: null });
    nextRows.push(bigRows(100));
    expect((await get('type=books&since=0&limit=1000')).status).toBe(200);

    fromMock.mockClear();
    const res = await get('type=books&since=5000&limit=1000');
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBe(String(4 * 60 * 60));
    expect(await res.json()).toMatchObject({ retryAfter: 4 * 60 * 60 });
    expect(fromMock).not.toHaveBeenCalled();

    // Another account is unaffected, and so is this one the next UTC day.
    currentUser = 'other-user';
    expect((await get('type=books&since=0&limit=1000')).status).toBe(200);
    currentUser = 'over-budget-user';
    vi.setSystemTime(new Date('2026-12-07T00:00:01Z'));
    expect((await get('type=books&since=0&limit=1000')).status).toBe(200);
  });

  it('refuses the pulls on every isolate once one isolate saw the account over budget', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-06T20:00:00Z'));
    currentUser = 'shared-block-user';
    rpcMock.mockResolvedValue({ data: 3072 * 1024 + 1, error: null });
    nextRows.push(bigRows(100));
    expect((await get('type=books&since=0&limit=1000')).status).toBe(200);

    // A fresh module graph remembers nothing, like another isolate. A busy
    // Worker runs many, and the account's next pull can land on any of them.
    vi.resetModules();
    const { GET: otherIsolateGET } = await import('@/pages/api/sync');
    fromMock.mockClear();
    rpcMock.mockClear();
    const res = await otherIsolateGET(
      new Request('https://web.readest.com/api/sync?type=books&since=5000&limit=1000', {
        headers: { authorization: 'Bearer tok' },
      }) as unknown as NextRequest,
    );

    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBe(String(4 * 60 * 60));
    expect(fromMock).not.toHaveBeenCalled();
    expect(rpcMock).not.toHaveBeenCalled();
    // The shared entry expires at UTC midnight.
    expect([...cacheStore.values()].map((v) => v.cacheControl)).toEqual([`max-age=${4 * 60 * 60}`]);
  });

  it("an isolate holding yesterday's block still sees today's block from the cache", async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-06T20:00:00Z'));
    currentUser = 'two-day-user';
    rpcMock.mockResolvedValue({ data: 3072 * 1024 + 1, error: null });
    nextRows.push(bigRows(100));
    expect((await get('type=books&since=0&limit=1000')).status).toBe(200);

    // Next day, another isolate serves the pull that passes the budget again.
    vi.setSystemTime(new Date('2026-12-07T01:00:00Z'));
    vi.resetModules();
    const { GET: otherIsolateGET } = await import('@/pages/api/sync');
    nextRows.push(bigRows(100));
    const crossing = await otherIsolateGET(
      new Request('https://web.readest.com/api/sync?type=books&since=0&limit=1000', {
        headers: { authorization: 'Bearer tok' },
      }) as unknown as NextRequest,
    );
    expect(crossing.status).toBe(200);

    // The first isolate's own block has expired; the shared one has not.
    fromMock.mockClear();
    expect((await get('type=books&since=5000&limit=1000')).status).toBe(429);
    expect(fromMock).not.toHaveBeenCalled();
  });

  it('stops honoring stored blocks once the budget is unset', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-06T20:00:00Z'));
    currentUser = 'unset-budget-user';
    rpcMock.mockResolvedValue({ data: 3072 * 1024 + 1, error: null });
    nextRows.push(bigRows(100));
    await get('type=books&since=0&limit=1000');
    expect((await get('type=books&since=5000&limit=1000')).status).toBe(429);

    // Unsetting the variable deploys new isolates; the cache entry outlives them.
    delete env['SYNC_PULL_DAILY_BUDGET_MB'];
    vi.resetModules();
    const { GET: redeployedGET } = await import('@/pages/api/sync');
    const res = await redeployedGET(
      new Request('https://web.readest.com/api/sync?type=books&since=5000&limit=1000', {
        headers: { authorization: 'Bearer tok' },
      }) as unknown as NextRequest,
    );
    expect(res.status).toBe(200);
  });

  it('lets the pull through when the cached block expires while it is read', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-06T23:59:59.900Z'));
    currentUser = 'midnight-read-user';
    vi.stubGlobal('caches', {
      default: {
        match: async () => {
          // The read starts before midnight and finishes after the block ends.
          vi.setSystemTime(new Date('2026-12-07T00:00:00.100Z'));
          return new Response(String(Date.parse('2026-12-07T00:00:00Z')));
        },
        put: async () => undefined,
      },
    });

    expect((await get('type=books&since=0&limit=1000')).status).toBe(200);
  });

  it('lets the pull through when the cached block cannot be read', async () => {
    currentUser = 'cache-error-user';
    vi.stubGlobal('caches', {
      default: {
        match: async () => ({ text: () => Promise.reject(new Error('cache read failed')) }),
        put: async () => undefined,
      },
    });

    expect((await get('type=books&since=0&limit=1000')).status).toBe(200);
  });

  it('keeps pushes working for an account over its pull budget', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-06T20:00:00Z'));
    currentUser = 'pushing-user';
    rpcMock.mockResolvedValue({ data: 3072 * 1024 + 1, error: null });
    nextRows.push(bigRows(100));
    await get('type=books&since=0&limit=1000');
    expect((await get('type=books&since=5000&limit=1000')).status).toBe(429);

    const res = await POST(
      new Request('https://web.readest.com/api/sync', {
        method: 'POST',
        headers: { authorization: 'Bearer tok', 'content-type': 'application/json' },
        body: JSON.stringify({ books: [], configs: [], notes: [] }),
      }) as unknown as NextRequest,
    );
    expect(res.status).not.toBe(429);
  });

  it('applies the burst limit to the replica sync route too', async () => {
    currentUser = 'replica-user';
    limitMock.mockResolvedValue({ success: false });

    const res = await replicasPOST(
      new Request('https://web.readest.com/api/sync/replicas', {
        method: 'POST',
        headers: { authorization: 'Bearer tok', 'content-type': 'application/json' },
        body: JSON.stringify({ cursors: [{ kind: 'settings', since: null }] }),
      }) as unknown as NextRequest,
    );

    expect(res.status).toBe(429);
    expect(fromMock).not.toHaveBeenCalled();
  });

  it('is off where the bindings and budget are not configured (dev, self-host)', async () => {
    env = {};
    currentUser = 'self-host-user';
    nextRows.push(bigRows(100));

    const res = await get('type=books&since=0&limit=1000');

    expect(res.status).toBe(200);
    expect(rpcMock).not.toHaveBeenCalled();
  });
});
