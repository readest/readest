// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';

// POST /api/sync/replicas { cursors } answers every replica kind a device
// syncs. It used to send one `replicas` query per kind, though most kinds have
// no rows for a user and every one of those queries came back empty. One query
// now covers every kind; only a full page (some kind may have been cut short)
// falls back to the per-kind queries, so no kind loses rows past the limit.

type Call = { method: string; args: unknown[] };
const queries: Call[][] = [];
const responses: Array<{ data: unknown[] | null; error: { message: string } | null }> = [];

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
  for (const m of ['select', 'eq', 'or', 'gt', 'in', 'order', 'limit']) {
    builder[m] = rec(m);
  }
  // biome-ignore lint/suspicious/noThenProperty: mock PostgREST builder is intentionally thenable
  (builder as { then: unknown }).then = (resolve: (v: unknown) => void) =>
    resolve(responses.shift() ?? { data: [], error: null });
  return builder;
};

const fromMock = vi.fn((_table: string) => makeBuilder());

vi.mock('@/utils/supabase', () => ({
  createSupabaseClient: () => ({ from: fromMock }),
}));
vi.mock('@/utils/access', () => ({
  validateUserAndToken: async () => ({ user: { id: 'u1' }, token: 'tok' }),
}));

import { POST } from '@/pages/api/sync/replicas';

const pull = (cursors: { kind: string; since: string | null }[]) =>
  POST(
    new Request('https://web.readest.com/api/sync/replicas', {
      method: 'POST',
      headers: { authorization: 'Bearer tok', 'content-type': 'application/json' },
      body: JSON.stringify({ cursors }),
    }) as unknown as NextRequest,
  );

const HLC_A = '0019a2490c965-00000000-d8ec486b-2ecb-4854-8275-911b2c45a27c';
const HLC_B = '0019a2490c970-00000001-d8ec486b-2ecb-4854-8275-911b2c45a27c';
const row = (kind: string, replica_id: string, updated_at_ts: string) => ({
  user_id: 'u1',
  kind,
  replica_id,
  updated_at_ts,
});
const calls = (chain: Call[], method: string) =>
  chain.filter((c) => c.method === method).map((c) => c.args);

beforeEach(() => {
  queries.length = 0;
  responses.length = 0;
  fromMock.mockClear();
});

describe('POST /api/sync/replicas batched pull', () => {
  it('pulls every kind in one query and splits the rows per kind', async () => {
    responses.push({
      data: [row('font', 'f1', HLC_A), row('settings', 's1', HLC_B), row('font', 'f2', HLC_B)],
      error: null,
    });

    const res = await pull([
      { kind: 'settings', since: HLC_A },
      { kind: 'font', since: null },
      { kind: 'dictionary', since: null },
    ]);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      results: { kind: string; rows: { replica_id: string }[] }[];
    };

    expect(queries).toHaveLength(1);
    const q = queries[0]!;
    expect(calls(q, 'eq')).toContainEqual(['user_id', 'u1']);
    expect(calls(q, 'or')).toEqual([
      [`and(kind.eq.settings,updated_at_ts.gt."${HLC_A}"),kind.in.(font,dictionary)`],
    ]);
    expect(calls(q, 'order')).toEqual([['updated_at_ts', { ascending: true }]]);
    expect(calls(q, 'limit')).toEqual([[1000]]);

    expect(body.results.map((r) => [r.kind, r.rows.map((x) => x.replica_id)])).toEqual([
      ['settings', ['s1']],
      ['font', ['f1', 'f2']],
      ['dictionary', []],
    ]);
  });

  it('falls back to one query per kind when the combined page is full', async () => {
    responses.push({
      data: Array.from({ length: 1000 }, (_, i) => row('font', `f${i}`, HLC_A)),
      error: null,
    });
    responses.push({ data: [row('settings', 's1', HLC_B)], error: null });
    responses.push({
      data: Array.from({ length: 1000 }, (_, i) => row('font', `f${i}`, HLC_A)),
      error: null,
    });

    const res = await pull([
      { kind: 'settings', since: HLC_A },
      { kind: 'font', since: null },
    ]);
    const body = (await res.json()) as { results: { kind: string; rows: unknown[] }[] };

    expect(queries).toHaveLength(3);
    const [, settingsQ, fontQ] = queries;
    expect(calls(settingsQ!, 'eq')).toContainEqual(['kind', 'settings']);
    expect(calls(settingsQ!, 'gt')).toEqual([['updated_at_ts', HLC_A]]);
    expect(calls(settingsQ!, 'limit')).toEqual([[1000]]);
    expect(calls(fontQ!, 'eq')).toContainEqual(['kind', 'font']);
    expect(calls(fontQ!, 'gt')).toEqual([]);
    expect(body.results.map((r) => [r.kind, r.rows.length])).toEqual([
      ['settings', 1],
      ['font', 1000],
    ]);
  });

  it('quotes cursors so a reserved character cannot change the filter', async () => {
    await pull([{ kind: 'settings', since: 'a"b,c)\\' }]);
    expect(calls(queries[0]!, 'or')).toEqual([
      ['and(kind.eq.settings,updated_at_ts.gt."a\\"b,c)\\\\")'],
    ]);
  });

  it('treats an empty cursor as no cursor', async () => {
    await pull([{ kind: 'settings', since: '' }]);
    expect(calls(queries[0]!, 'or')).toEqual([['kind.in.(settings)']]);
  });

  it('answers 500 when the query fails', async () => {
    responses.push({ data: null, error: { message: 'boom' } });
    const res = await pull([{ kind: 'settings', since: null }]);
    expect(res.status).toBe(500);
  });
});
