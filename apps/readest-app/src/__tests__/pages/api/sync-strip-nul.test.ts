// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';

// PostgreSQL can't store U+0000 in text or jsonb: a JSON string carrying
// "\u0000" fails the whole statement with "unsupported Unicode escape
// sequence". KOReader's statistics database can hold a book title with a NUL
// byte, which the plugin's dkjson encoder sends as \u0000, so every stats push
// returned 500 and the push cursor never moved (#8095). Books and notes already
// drop NUL in transformBookToDB/transformBookNoteToDB; stat_books didn't. The
// mock below rejects a NUL the same way PostgREST does.

type Rows = Record<string, unknown>[];
const NUL_ERROR = { message: 'unsupported Unicode escape sequence' };
const pgResult = (rows: unknown) =>
  JSON.stringify(rows).includes('\\u0000')
    ? { data: null, error: NUL_ERROR }
    : { data: rows, error: null };

const writes: { table: string; rows: Rows }[] = [];

const fromMock = vi.fn((table: string) => ({
  upsert: async (rows: Rows) => {
    writes.push({ table, rows });
    return pgResult(rows);
  },
}));
const rpcMock = vi.fn(async (_fn: string, args: unknown) => pgResult(args));

vi.mock('@/utils/supabase', () => ({
  createSupabaseClient: () => ({ from: fromMock, rpc: rpcMock }),
}));
vi.mock('@/utils/access', () => ({
  validateUserAndToken: async () => ({ user: { id: 'u1' }, token: 'tok' }),
}));

import { POST } from '@/pages/api/sync';

// The koplugin's wire format: dkjson writes a NUL byte as \u0000.
const post = (body: unknown) =>
  POST(
    new Request('https://web.readest.com/api/sync', {
      method: 'POST',
      headers: { authorization: 'Bearer tok', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }) as unknown as NextRequest,
  );

const written = (table: string) => writes.filter((w) => w.table === table).flatMap((w) => w.rows);

beforeEach(() => {
  writes.length = 0;
  fromMock.mockClear();
  rpcMock.mockClear();
});

describe('POST /api/sync stat_books with a NUL character', () => {
  it('pushes reading statistics for a book whose title and authors hold a NUL', async () => {
    const res = await post({
      books: [],
      notes: [],
      configs: [],
      statBooks: [{ book_hash: 'h1', title: 'L\u0000autre', authors: 'Liv\u0000' }],
      statPages: [{ book_hash: 'h1', page: 1, start_time: 100, duration: 5, total_pages: 9 }],
    });

    expect(res.status).toBe(200);
    expect(written('stat_books')).toMatchObject([
      { book_hash: 'h1', title: 'Lautre', authors: 'Liv' },
    ]);
    expect(rpcMock).toHaveBeenCalledTimes(1);
  });
});
