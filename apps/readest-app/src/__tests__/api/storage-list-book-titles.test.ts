// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextApiRequest, NextApiResponse } from 'next';

// The KOReader and calibre plugins upload a book as {hash}/{hash}.{ext}, so
// Manage Storage would label it with a bare hash. The listing returns each
// book file with the title of the user's book row for that hash, and a search
// matches those titles as well as file keys.

const USER = 'abcdef12-3456-7890-abcd-ef1234567890';
const HASH = '898687e811a6c3681f1926721d6a2942';
const ORPHAN = 'f'.repeat(32);
// Commas and parentheses are PostgREST or() syntax.
const TITLE = 'Moby-Dick; or, The Whale (1851)';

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

// Tables whose queries fail, as a PostgREST error would.
const failing = new Set<string>();

const tables: Record<string, Row[]> = {
  files: [
    file(`Readest/Books/${HASH}/${HASH}.epub`, HASH),
    file(`Readest/Books/${HASH}/cover.png`, HASH),
    file(`Readest/Books/${ORPHAN}/${ORPHAN}.epub`, ORPHAN),
    file('Readest/Dictionaries/d1/dict.mdx', null, 'd1'),
  ],
  books: [
    { user_id: USER, book_hash: HASH, title: TITLE },
    { user_id: 'someone-else', book_hash: ORPHAN, title: 'Not yours' },
  ],
};

// PostgREST (i)like: % is any run, _ one character.
const ilike = (pattern: string) => {
  const source = pattern
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/%/g, '.*')
    .replace(/_/g, '.');
  const re = new RegExp(`^${source}$`, 'is');
  return (value: unknown) => re.test(String(value ?? ''));
};

// Splits PostgREST logic-tree text on top-level commas, keeping quoted values
// and parenthesised lists whole.
const splitTop = (text: string) => {
  const parts: string[] = [];
  let current = '';
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      current += c;
      if (c === '\\') current += text[++i] ?? '';
      else if (c === '"') quoted = false;
      continue;
    }
    if (c === '"') quoted = true;
    else if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === ',' && depth === 0) {
      parts.push(current);
      current = '';
      continue;
    }
    current += c;
  }
  parts.push(current);
  return parts;
};

const unquote = (value: string) =>
  value.startsWith('"') && value.endsWith('"') ? value.slice(1, -1).replace(/\\(.)/g, '$1') : value;

// One `column.operator.value` clause of an or() filter.
const orClause = (text: string): ((row: Row) => boolean) => {
  const [column, operator] = text.split('.') as [string, string];
  const value = text.slice(column.length + operator.length + 2);
  if (operator === 'ilike') {
    const matches = ilike(unquote(value));
    return (row) => matches(row[column]);
  }
  if (operator === 'in') {
    const values = splitTop(value.slice(1, -1)).map(unquote);
    return (row) => values.includes(String(row[column]));
  }
  throw new Error(`unsupported or() clause: ${text}`);
};

// A PostgREST builder over `tables` covering the calls the handler makes.
const makeQuery = vi.fn((table: string) => {
  const filters: Array<(row: Row) => boolean> = [];
  let offset = 0;
  let limit = Infinity;
  const builder: Record<string, unknown> = {};
  const chain = () => builder;
  builder['select'] = chain;
  builder['order'] = chain;
  builder['range'] = (from: number, to: number) => {
    offset = from;
    limit = to - from + 1;
    return builder;
  };
  builder['limit'] = (count: number) => {
    limit = count;
    return builder;
  };
  builder['ilike'] = (column: string, pattern: string) => {
    const matches = ilike(pattern);
    filters.push((row) => matches(row[column]));
    return builder;
  };
  builder['or'] = (expression: string) => {
    const clauses = splitTop(expression).map(orClause);
    filters.push((row) => clauses.some((clause) => clause(row)));
    return builder;
  };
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
    if (failing.has(table)) return resolve({ data: null, error: { message: 'down' }, count: null });
    const data = (tables[table] ?? []).filter((row) => filters.every((f) => f(row)));
    resolve({ data: data.slice(offset, offset + limit), error: null, count: data.length });
  };
  return builder;
});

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

const call = async (search?: string, pageSize = '20', bookHash?: string) => {
  const req = {
    method: 'GET',
    headers: { authorization: 'Bearer tok' },
    query: { page: '1', pageSize, search, bookHash },
  } as unknown as NextApiRequest;
  const res = {
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  } as unknown as NextApiResponse;
  await handler(req, res);
  const status = (res.status as ReturnType<typeof vi.fn>).mock.calls[0]![0] as number;
  const body = (res.json as ReturnType<typeof vi.fn>).mock.calls[0]![0] as { files: Row[] };
  return { status, body };
};

const list = async (search?: string) => {
  const { status, body } = await call(search);
  expect(status).toBe(200);
  return new Map(body.files.map((f) => [String(f['file_key']).slice(USER.length + 1), f]));
};

beforeEach(() => {
  vi.clearAllMocks();
  failing.clear();
});

describe('GET /api/storage/list book titles', () => {
  it("returns each book file with the title of the user's book row", async () => {
    const files = await list();
    expect(makeQuery.mock.calls).toEqual([['files'], ['books']]);
    expect(files.get(`Readest/Books/${HASH}/${HASH}.epub`)?.['book_title']).toBe(TITLE);
    expect(files.get(`Readest/Books/${HASH}/cover.png`)?.['book_title']).toBe(TITLE);
  });

  it('includes the cover when the first page only fits the book', async () => {
    const { body } = await call(undefined, '1');
    expect(body.files.map((f) => f['file_key'])).toEqual([
      `${USER}/Readest/Books/${HASH}/${HASH}.epub`,
      `${USER}/Readest/Books/${HASH}/cover.png`,
    ]);
  });

  it('includes replica siblings outside a book filter', async () => {
    const files = tables['files']!;
    files.push(file('Readest/Dictionaries/d1/dict.mdd', HASH, 'd1'));
    try {
      const { body } = await call(undefined, '20', HASH);
      expect(body.files.map((f) => f['file_key'])).toContain(
        `${USER}/Readest/Dictionaries/d1/dict.mdx`,
      );
    } finally {
      files.pop();
    }
  });

  it('returns no title for a hash with no book row of this user, or a replica', async () => {
    const files = await list();
    expect(files.get(`Readest/Books/${ORPHAN}/${ORPHAN}.epub`)?.['book_title']).toBeNull();
    expect(files.get('Readest/Dictionaries/d1/dict.mdx')?.['book_title']).toBeNull();
  });
});

describe('GET /api/storage/list search', () => {
  it('finds a hash-named book by its title, punctuation included', async () => {
    const files = await list('or, the whale (1851)');
    expect([...files.keys()].sort()).toEqual(
      [`Readest/Books/${HASH}/${HASH}.epub`, `Readest/Books/${HASH}/cover.png`].sort(),
    );
  });

  it("still finds files by key, and not by another user's book title", async () => {
    expect([...(await list('cover.png')).keys()]).toContain(`Readest/Books/${HASH}/${HASH}.epub`);
    expect([...(await list('ffff')).keys()]).toEqual([`Readest/Books/${ORPHAN}/${ORPHAN}.epub`]);
    expect([...(await list('Not yours')).keys()]).toEqual([]);
  });

  it('fails the listing when the title match fails, instead of finding nothing', async () => {
    failing.add('books');
    expect((await call('whale')).status).toBe(500);
  });
});
