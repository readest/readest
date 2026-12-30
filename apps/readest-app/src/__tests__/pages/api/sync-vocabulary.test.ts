// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';
import type { VocabularyRow } from '@/services/vocabulary/wire';

// /api/sync/vocabulary (#789): keyset-paged pull on the server-stamped
// (updated_at, id), and a push that merges with the stored row instead of
// overwriting it.

type Call = { method: string; args: unknown[] };
const queries: Call[][] = [];
const responses: Array<{ data: unknown; error: { message: string; code?: string } | null }> = [];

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
  for (const m of ['select', 'eq', 'or', 'gt', 'in', 'order', 'limit', 'upsert']) {
    builder[m] = rec(m);
  }
  // biome-ignore lint/suspicious/noThenProperty: mock PostgREST builder is intentionally thenable
  (builder as { then: unknown }).then = (resolve: (v: unknown) => void) =>
    resolve(responses.shift() ?? { data: [], error: null });
  return builder;
};

const fromMock = vi.fn((_table: string) => makeBuilder());
let authed = true;

vi.mock('@/utils/supabase', () => ({
  createSupabaseClient: () => ({ from: fromMock }),
}));
vi.mock('@/utils/access', () => ({
  validateUserAndToken: async () =>
    authed ? { user: { id: 'u1' }, token: 'tok' } : { user: null, token: null },
}));

import { GET, POST } from '@/pages/api/sync/vocabulary';

const URL_BASE = 'https://web.readest.com/api/sync/vocabulary';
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

const row = (patch: Partial<VocabularyRow> = {}): VocabularyRow => ({
  id: 'en:run',
  lang: 'en',
  word_key: 'run',
  word: 'run',
  state: 'none',
  hint: null,
  occurrences: [],
  created_at: 1,
  modified_at: 1,
  deleted_at: null,
  ...patch,
});

beforeEach(() => {
  authed = true;
  queries.length = 0;
  responses.length = 0;
  fromMock.mockClear();
});

describe('GET /api/sync/vocabulary', () => {
  it('pages by (updated_at, id) after the cursor, quoting the values', async () => {
    responses.push({ data: [row({ updated_at: '2026-11-03T00:00:01.000Z' })], error: null });
    const res = await get(
      `since_ts=${encodeURIComponent('2026-11-03T00:00:00.000+00:00')}&since_id=${encodeURIComponent('en:a,b')}&limit=500`,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { rows: VocabularyRow[] };
    expect(body.rows).toHaveLength(1);
    const chain = queries[0]!;
    expect(fromMock).toHaveBeenCalledWith('vocabulary');
    expect(chain).toContainEqual({ method: 'eq', args: ['user_id', 'u1'] });
    expect(chain).toContainEqual({
      method: 'or',
      args: [
        'updated_at.gt."2026-11-03T00:00:00.000+00:00",and(updated_at.eq."2026-11-03T00:00:00.000+00:00",id.gt."en:a,b")',
      ],
    });
    expect(chain.filter((c) => c.method === 'order').map((c) => c.args[0])).toEqual([
      'updated_at',
      'id',
    ]);
    expect(chain).toContainEqual({ method: 'limit', args: [500] });
  });

  it('pulls from the start without a cursor and caps the page size', async () => {
    await get('limit=99999');
    const chain = queries[0]!;
    expect(chain.some((c) => c.method === 'or')).toBe(false);
    expect(chain).toContainEqual({ method: 'limit', args: [1000] });
  });

  it('rejects a since_ts that is not a timestamp before querying', async () => {
    const res = await get('since_ts=nope');
    expect(res.status).toBe(400);
    expect(queries).toHaveLength(0);
  });

  it('keeps database error details out of the response', async () => {
    responses.push({ data: null, error: { message: 'column "secret" does not exist' } });
    const res = await get('');
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain('secret');
  });

  it('rejects an unauthenticated request', async () => {
    authed = false;
    expect((await get('')).status).toBe(401);
  });
});

describe('POST /api/sync/vocabulary', () => {
  it('keeps the group of a word an older app pushes, and takes its hint', async () => {
    const group = { parent: 'en:run', at: 5 };
    const { word_group: _none, ...older } = row({ hint: 'new', modified_at: 9 });
    responses.push(
      { data: [row({ hint: 'old', modified_at: 1, word_group: group })], error: null },
      { data: [], error: null },
    );
    expect((await post({ rows: [older] })).status).toBe(200);
    const saved = queries[1]!.find((c) => c.method === 'upsert')!;
    expect(saved.args[0]).toMatchObject([{ hint: 'new', word_group: group }]);
  });

  it('skips a row whose group is malformed', async () => {
    const bad = [{ parent: 'en:run' }, { at: 1 }, 'en:run'].map((g) =>
      row({ word_group: g as unknown as VocabularyRow['word_group'] }),
    );
    const res = await post({ rows: bad });
    expect(((await res.json()) as { rejected: string[] }).rejected).toHaveLength(3);
  });

  it('merges sentences with the stored row and stamps updated_at', async () => {
    const stored = row({ occurrences: [{ sentence: 'Old.', at: 5 }], modified_at: 1 });
    const incoming = row({
      state: 'learning',
      modified_at: 9,
      occurrences: [{ sentence: 'New.', at: 8 }],
    });
    responses.push({ data: [stored], error: null }); // existing rows
    responses.push({ data: [{ ...incoming, updated_at: 'x' }], error: null }); // upsert
    const res = await post({ rows: [{ ...incoming, user_id: 'someone-else' }] });
    expect(res.status).toBe(200);

    const upsert = queries[1]!.find((c) => c.method === 'upsert')!;
    const [written] = upsert.args[0] as (VocabularyRow & { user_id: string })[];
    expect(written!.user_id).toBe('u1');
    expect(written!.state).toBe('learning');
    expect(written!.occurrences.map((o) => o.sentence)).toEqual(['New.', 'Old.']);
    expect(Number.isNaN(Date.parse(written!.updated_at!))).toBe(false);
    expect(upsert.args[1]).toEqual({ onConflict: 'user_id,id' });
    expect(queries[0]!).toContainEqual({ method: 'in', args: ['id', ['en:run']] });
  });

  it('skips malformed rows, reports them, and still writes the rest', async () => {
    const occurrences = Array.from({ length: 21 }, (_, i) => ({ sentence: `S${i}.`, at: i }));
    responses.push({ data: [], error: null }); // existing rows
    responses.push({ data: [{ ...row(), updated_at: 'x' }], error: null }); // upsert
    const res = await post({
      rows: [
        row({ id: 'en:big', word_key: 'big', occurrences }),
        row({ id: 'en:walk' }),
        row({ id: 'en:a"b', word_key: 'a"b' }),
        row(),
      ],
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { rejected: string[] };
    expect(body.rejected).toEqual(['en:big', 'en:walk', 'en:a"b']);
    const upsert = queries[1]!.find((c) => c.method === 'upsert')!;
    expect((upsert.args[0] as VocabularyRow[]).map((r) => r.id)).toEqual(['en:run']);
  });

  // Postgres can't store U+0000 in text or jsonb, and one in any row fails the
  // whole upsert: the device then retried the same batch on every sync.
  it('drops NUL from the text of a pushed row before writing it', async () => {
    const incoming = row({
      word: 'ru\u0000n',
      hint: 'to move\u0000 fast',
      occurrences: [{ sentence: 'He ran\u0000.', bookTitle: 'A\u0000B', at: 8 }],
    });
    responses.push({ data: [], error: null }); // read existing
    responses.push({ data: [{ ...incoming, updated_at: 'x' }], error: null }); // upsert

    const res = await post({ rows: [incoming] });

    expect(res.status).toBe(200);
    const upsert = queries[1]!.find((c) => c.method === 'upsert')!;
    expect(JSON.stringify(upsert.args[0])).not.toContain('\\u0000');
    const [written] = upsert.args[0] as VocabularyRow[];
    expect(written).toMatchObject({
      id: 'en:run',
      word: 'run',
      hint: 'to move fast',
      occurrences: [{ sentence: 'He ran.', bookTitle: 'AB', at: 8 }],
    });
  });

  it('skips a row whose key holds a NUL, since dropping it would change the id', async () => {
    responses.push({ data: [], error: null }); // read existing
    responses.push({ data: [{ ...row(), updated_at: 'x' }], error: null }); // upsert

    const res = await post({
      rows: [row({ id: 'en:r\u0000un', word_key: 'r\u0000un', word: 'run' }), row()],
    });

    expect(res.status).toBe(200);
    expect(((await res.json()) as { rejected: string[] }).rejected).toEqual(['en:r\u0000un']);
    const upsert = queries[1]!.find((c) => c.method === 'upsert')!;
    expect((upsert.args[0] as VocabularyRow[]).map((r) => r.id)).toEqual(['en:run']);
  });

  // An id longer than the table's btree indexes can hold (a whole passage saved
  // as a word) fails the whole statement with 54000, like a NUL did.
  const tooLarge = {
    message: 'index row size 3624 exceeds btree version 4 maximum 2704',
    code: '54000',
  };

  it('saves the other rows and reports the one too large for the index', async () => {
    const long = row({ id: 'en:long', word_key: 'long', word: 'long' });
    responses.push({ data: [], error: null }); // read existing
    responses.push({ data: null, error: tooLarge }); // batch upsert
    responses.push({ data: [{ ...row(), updated_at: 'x' }], error: null }); // en:run alone
    responses.push({ data: null, error: tooLarge }); // en:long alone

    const res = await post({ rows: [row(), long] });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { rows: VocabularyRow[]; rejected: string[] };
    expect(body.rejected).toEqual(['en:long']);
    expect(body.rows.map((r) => r.id)).toEqual(['en:run']);
    const upserted = queries
      .slice(1)
      .map((q) =>
        (q.find((c) => c.method === 'upsert')!.args[0] as VocabularyRow[]).map((r) => r.id),
      );
    expect(upserted).toEqual([['en:run', 'en:long'], ['en:run'], ['en:long']]);
  });

  it('still fails the push when a row fails for another reason', async () => {
    responses.push({ data: [], error: null }); // read existing
    responses.push({ data: null, error: tooLarge }); // batch upsert
    responses.push({ data: null, error: { message: 'connection lost', code: '08006' } });

    const res = await post({
      rows: [row(), row({ id: 'en:walk', word_key: 'walk', word: 'walk' })],
    });

    // A failure that isn't the row's own must not make the device drop its words.
    expect(res.status).toBe(500);
  });

  // The lookup of stored rows lists the batch's ids in one URL. A batch of long
  // "words" (passages) made it longer than the server accepts, so every push
  // from that device failed before saving anything.
  it('looks up long ids in requests short enough for the server, and merges every chunk', async () => {
    const long = (n: number) => {
      const key = `${n}${'あ'.repeat(300)}`;
      return row({ id: `en:${key}`, word_key: key, word: key, modified_at: 9 });
    };
    const rows = [long(1), long(2), long(3), long(4)];
    // Each lookup answers with the stored copy of its first id.
    const stored = (r: VocabularyRow) => ({
      ...r,
      occurrences: [{ sentence: 'Old.', at: 1 }],
      modified_at: 1,
    });
    responses.push({ data: [stored(rows[0]!)], error: null });
    responses.push({ data: [stored(rows[2]!)], error: null });
    responses.push({ data: [], error: null });
    responses.push({ data: [], error: null });

    const res = await post({ rows });
    expect(res.status).toBe(200);

    const lookups = queries.filter((q) => q.some((c) => c.method === 'in'));
    expect(lookups.length).toBeGreaterThan(1);
    for (const q of lookups) {
      const ids = q.find((c) => c.method === 'in')!.args[1] as string[];
      // As postgrest-js writes it: quoted values in one search parameter.
      const param = new URLSearchParams({ id: `in.(${ids.map((id) => `"${id}"`).join(',')})` });
      expect(param.toString().length).toBeLessThan(8 * 1024);
    }
    expect(lookups.flatMap((q) => q.find((c) => c.method === 'in')!.args[1] as string[])).toEqual(
      rows.map((r) => r.id),
    );
    const upsert = queries.find((q) => q.some((c) => c.method === 'upsert'))!;
    const written = upsert.find((c) => c.method === 'upsert')!.args[0] as VocabularyRow[];
    expect(written.map((r) => r.occurrences.length)).toEqual([1, 0, 1, 0]);
  });

  it('keeps database error details out of a failed push', async () => {
    responses.push({ data: null, error: { message: 'relation "secret" does not exist' } });
    const res = await post({ rows: [row()] });
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain('secret');
  });

  it('rejects more than 100 rows', async () => {
    const rows = Array.from({ length: 101 }, (_, i) =>
      row({ id: `en:w${i}`, word_key: `w${i}`, word: `w${i}` }),
    );
    expect((await post({ rows })).status).toBe(413);
  });
});
