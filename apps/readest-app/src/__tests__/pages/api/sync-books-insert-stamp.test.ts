// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextRequest } from 'next/server';
import type { Book } from '@/types/book';
import type { DBBook } from '@/types/records';

/**
 * A first push of a book row keeps the device's updated_at. The device merges
 * the returned row over its own copy by updated_at, and its upload often
 * finishes while this push is in flight. A server-clock stamp on the insert
 * sorts after that upload, so the echo wiped the device's uploadedAt and the
 * book was never marked uploaded anywhere.
 */

const db = vi.hoisted(() => ({ inserted: [] as DBBook[] }));
vi.mock('@/utils/access', () => ({
  validateUserAndToken: async () => ({ user: { id: 'test-user' }, token: 'test-token' }),
}));
vi.mock('@/utils/supabase', () => ({
  createSupabaseClient: () => ({
    from: () => ({
      select: () => ({ or: async () => ({ data: [], error: null }) }),
      insert: (rows: DBBook[]) => {
        db.inserted.push(...rows);
        return { select: async () => ({ data: rows, error: null }) };
      },
    }),
  }),
}));

import { POST } from '@/pages/api/sync';

const NOW = Date.UTC(2026, 10, 1, 11, 41, 10);

const push = (book: Partial<Book>) =>
  POST(
    new Request('https://example.com/api/sync', {
      method: 'POST',
      headers: { authorization: 'Bearer test-token', 'content-type': 'application/json' },
      body: JSON.stringify({
        books: [{ hash: 'h', format: 'EPUB', title: 'T', author: 'A', ...book }],
      }),
    }) as unknown as NextRequest,
  );

beforeEach(() => {
  db.inserted = [];
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('first push of a book row', () => {
  it("keeps the device's updated_at", async () => {
    const importedAt = NOW - 4_000;
    const response = await push({ createdAt: importedAt, updatedAt: importedAt });

    expect(response.status).toBe(200);
    expect(db.inserted).toHaveLength(1);
    expect(db.inserted[0]!.updated_at).toBe(new Date(importedAt).toISOString());
    expect((await response.json()).books[0].updated_at).toBe(new Date(importedAt).toISOString());
  });

  it('never stamps a row later than the server clock', async () => {
    const response = await push({ createdAt: NOW, updatedAt: NOW + 3_600_000 });

    expect(response.status).toBe(200);
    expect(db.inserted[0]!.updated_at).toBe(new Date(NOW).toISOString());
  });
});
