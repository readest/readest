// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextApiRequest, NextApiResponse } from 'next';

// The KOReader and calibre plugins upload a book as {hash}/{hash}.{ext}, so
// Manage Storage would label it with a bare hash. The listing returns each
// book file with the title of the user's book row for that hash.

const USER = 'abcdef12-3456-7890-abcd-ef1234567890';
const HASH = '898687e811a6c3681f1926721d6a2942';
const ORPHAN = 'f'.repeat(32);

type Row = Record<string, string | number | null>;

const file = (key: string, book_hash: string | null, replica_id: string | null = null): Row => ({
  user_id: USER,
  file_key: `${USER}/${key}`,
  file_size: 10,
  book_hash,
  replica_kind: replica_id ? 'dictionary' : null,
  replica_id,
  created_at: '2026-12-15T00:00:00Z',
  updated_at: null,
  deleted_at: null,
});

const tables: Record<string, Row[]> = {
  files: [
    file(`Readest/Books/${HASH}/${HASH}.epub`, HASH),
    file(`Readest/Books/${HASH}/cover.png`, HASH),
    file(`Readest/Books/${ORPHAN}/${ORPHAN}.epub`, ORPHAN),
    file('Readest/Dictionaries/d1/dict.mdx', null, 'd1'),
  ],
  books: [
    { user_id: USER, book_hash: HASH, title: 'Moby-Dick' },
    { user_id: 'someone-else', book_hash: ORPHAN, title: 'Not yours' },
  ],
};

// A PostgREST builder over `tables` covering the calls the handler makes.
const makeQuery = (table: string) => {
  const filters: Array<(row: Row) => boolean> = [];
  const builder: Record<string, unknown> = {};
  const chain = () => builder;
  builder['select'] = chain;
  builder['order'] = chain;
  builder['range'] = chain;
  builder['ilike'] = chain;
  builder['eq'] = (column: string, value: unknown) => {
    filters.push((row) => row[column] === value);
    return builder;
  };
  builder['is'] = (column: string, value: unknown) => {
    filters.push((row) => (row[column] ?? null) === value);
    return builder;
  };
  builder['in'] = (column: string, values: unknown[]) => {
    filters.push((row) => values.includes(row[column]));
    return builder;
  };
  builder['then'] = (resolve: (value: unknown) => void) => {
    const data = (tables[table] ?? []).filter((row) => filters.every((f) => f(row)));
    resolve({ data, error: null, count: data.length });
  };
  return builder;
};

vi.mock('@/utils/cors', () => ({
  corsAllMethods: {},
  runMiddleware: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@/utils/access', () => ({
  validateUserAndToken: async () => ({ user: { id: USER }, token: 'tok' }),
}));
vi.mock('@/utils/supabase', () => ({
  createSupabaseAdminClient: () => ({ from: (table: string) => makeQuery(table) }),
}));

import handler from '@/pages/api/storage/list';

const list = async () => {
  const req = {
    method: 'GET',
    headers: { authorization: 'Bearer tok' },
    query: { page: '1', pageSize: '20' },
  } as unknown as NextApiRequest;
  const res = {
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  } as unknown as NextApiResponse;
  await handler(req, res);
  expect((res.status as ReturnType<typeof vi.fn>).mock.calls[0]![0]).toBe(200);
  const body = (res.json as ReturnType<typeof vi.fn>).mock.calls[0]![0] as { files: Row[] };
  return new Map(body.files.map((f) => [String(f['file_key']).slice(USER.length + 1), f]));
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe('GET /api/storage/list book titles', () => {
  it("returns each book file with the title of the user's book row", async () => {
    const files = await list();
    expect(files.get(`Readest/Books/${HASH}/${HASH}.epub`)?.['book_title']).toBe('Moby-Dick');
    expect(files.get(`Readest/Books/${HASH}/cover.png`)?.['book_title']).toBe('Moby-Dick');
  });

  it('returns no title for a hash with no book row of this user, or a replica', async () => {
    const files = await list();
    expect(files.get(`Readest/Books/${ORPHAN}/${ORPHAN}.epub`)?.['book_title']).toBeNull();
    expect(files.get('Readest/Dictionaries/d1/dict.mdx')?.['book_title']).toBeNull();
  });
});
