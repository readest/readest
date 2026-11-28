// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';
import type { StatSpeedRecord } from '@/libs/sync';

// /api/sync/speeds (#8023): keyset-paged pull on the server-stamped
// (updated_at, book_hash, start_time_ms), with rows of a book whose statistics
// were deleted after them flagged; a push that keeps the longer row.

type Call = { method: string; args: unknown[] };
const queries: Call[][] = [];
const responses: Array<{ data: unknown; error: { message: string } | null }> = [];

const makeBuilder = () => {
  const chain: Call[] = [];
  queries.push(chain);
  const builder: Record<string, unknown> = {};
  const rec =
    (method: string) =>
    (...args: unknown[]) => {
      chain.push({ method, args });
      return builder;
    };
  for (const m of ['select', 'eq', 'or', 'in', 'not', 'order', 'limit']) builder[m] = rec(m);
  // biome-ignore lint/suspicious/noThenProperty: mock PostgREST builder is intentionally thenable
  (builder as { then: unknown }).then = (resolve: (v: unknown) => void) =>
    resolve(responses.shift() ?? { data: [], error: null });
  return builder;
};

const fromMock = vi.fn((_table: string) => makeBuilder());
const rpcMock = vi.fn(async (_fn: string, _args: unknown) => ({ data: 1, error: null }));
let authed = true;

vi.mock('@/utils/supabase', () => ({
  createSupabaseClient: () => ({ from: fromMock, rpc: rpcMock }),
}));
vi.mock('@/utils/access', () => ({
  validateUserAndToken: async () =>
    authed ? { user: { id: 'u1' }, token: 'tok' } : { user: null, token: null },
}));

import { GET, POST } from '@/pages/api/sync/speeds';

const URL_BASE = 'https://web.readest.com/api/sync/speeds';
const get = (qs: string) =>
  GET(
    new Request(`${URL_BASE}?${qs}`, {
      headers: { authorization: 'Bearer tok' },
    }) as unknown as NextRequest,
  );
const post = (body: unknown) =>
  POST(
    new Request(URL_BASE, {
      method: 'POST',
      headers: { authorization: 'Bearer tok', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }) as unknown as NextRequest,
  );

const row = (patch: Partial<StatSpeedRecord> = {}): StatSpeedRecord => ({
  book_hash: 'x',
  start_time_ms: 1_000,
  lang: 'en',
  unit: 'words',
  count: 100,
  duration_ms: 30_000,
  ...patch,
});

beforeEach(() => {
  authed = true;
  queries.length = 0;
  responses.length = 0;
  fromMock.mockClear();
  rpcMock.mockClear();
});

describe('GET /api/sync/speeds', () => {
  it('needs a signed-in user', async () => {
    authed = false;
    expect((await get('')).status).toBe(401);
    expect((await post({ rows: [] })).status).toBe(401);
  });

  it('pages after the given row on the (updated_at, book_hash, start_time_ms) keyset', async () => {
    await get('since_ts=2026-11-28T10:00:00.5%2B00:00&since_book=b&since_start=42&limit=50');
    const [rows] = queries;
    expect(fromMock).toHaveBeenCalledWith('stat_speeds');
    expect(rows).toContainEqual({ method: 'eq', args: ['user_id', 'u1'] });
    const ts = '"2026-11-28T10:00:00.5+00:00"';
    expect(rows).toContainEqual({
      method: 'or',
      args: [
        `updated_at.gt.${ts},and(updated_at.eq.${ts},book_hash.gt."b"),` +
          `and(updated_at.eq.${ts},book_hash.eq."b",start_time_ms.gt.42)`,
      ],
    });
    expect(rows!.filter((c) => c.method === 'order').map((c) => c.args[0])).toEqual([
      'updated_at',
      'book_hash',
      'start_time_ms',
    ]);
    expect(rows).toContainEqual({ method: 'limit', args: [50] });
  });

  it('flags rows of a book whose statistics were deleted after them', async () => {
    responses.push(
      {
        data: [
          row({ start_time_ms: 1_000 }),
          row({ start_time_ms: 5_000 }),
          row({ book_hash: 'y' }),
        ],
        error: null,
      },
      { data: [{ book_hash: 'x', deleted_at: new Date(3_000).toISOString() }], error: null },
    );
    const res = await get('');
    const { rows } = (await res.json()) as { rows: StatSpeedRecord[] };
    expect(rows.map((r) => [r.book_hash, r.start_time_ms, !!r.deleted])).toEqual([
      ['x', 1_000, true],
      ['x', 5_000, false],
      ['y', 1_000, false],
    ]);
    expect(fromMock.mock.calls.map((c) => c[0])).toEqual(['stat_speeds', 'stat_books']);
    expect(queries[1]).toContainEqual({ method: 'in', args: ['book_hash', ['x', 'y']] });
  });
});

describe('POST /api/sync/speeds', () => {
  it('stores valid rows through the merge RPC and reports the rest', async () => {
    const res = await post({
      rows: [
        null,
        row(),
        row({ unit: 'pages' as never }),
        row({ count: 0 }),
        row({ book_hash: '' }),
        row({ start_time_ms: 1.5 }),
      ],
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ rejected: [':', 'x:1000', 'x:1000', ':1000', 'x:1.5'] });
    expect(rpcMock).toHaveBeenCalledWith('upsert_stat_speeds', { p_rows: [row()] });
  });

  it('refuses a batch over the cap', async () => {
    const res = await post({ rows: Array.from({ length: 1001 }, () => row()) });
    expect(res.status).toBe(413);
    expect(rpcMock).not.toHaveBeenCalled();
  });
});
