// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextRequest } from 'next/server';
import type { DBBookConfig } from '@/types/records';

const db = vi.hoisted(() => ({
  config: null as DBBookConfig | null,
  writes: [] as DBBookConfig[],
}));
vi.mock('@/utils/access', () => ({
  validateUserAndToken: async () => ({ user: { id: 'test-user' }, token: 'test-token' }),
}));
vi.mock('@/utils/supabase', () => ({
  createSupabaseClient: () => ({
    from: (table: string) => {
      if (table === 'books') {
        return {
          update: () => ({
            eq: () => ({ eq: () => ({ lt: async () => ({ error: null }) }) }),
          }),
        };
      }
      const write = (rows: DBBookConfig[]) => {
        db.writes.push(...rows);
        db.config = rows[0] ?? null;
        return { select: async () => ({ data: rows, error: null }) };
      };
      return {
        select: () => ({
          or: async () => ({ data: db.config ? [db.config] : [], error: null }),
        }),
        insert: write,
        upsert: write,
      };
    },
  }),
}));

import { POST } from '@/pages/api/sync';

const iso = (ms: number) => new Date(ms).toISOString();

// Device B read ahead to page 80 and saved it at t=2000.
const deviceB: DBBookConfig = {
  user_id: 'test-user',
  book_hash: 'test-book',
  meta_hash: 'test-meta',
  location: 'device-b-cfi',
  progress: '[80,100]',
  updated_at: iso(2000),
};

const push = (config: Record<string, unknown>) =>
  POST(
    new Request('https://example.com/api/sync', {
      method: 'POST',
      headers: { authorization: 'Bearer test-token', 'content-type': 'application/json' },
      body: JSON.stringify({
        configs: [{ bookHash: 'test-book', metaHash: 'test-meta', ...config }],
      }),
    }) as unknown as NextRequest,
  );

beforeEach(() => {
  db.config = { ...deviceB };
  db.writes = [];
});

describe('a position push based on the revision the reader last saw (#8129)', () => {
  it('keeps a position another device saved after that revision', async () => {
    // Reader A last saw t=1000 and turns a page at t=3000, still on page 10.
    const response = await push({
      location: 'stale-cfi',
      progress: [10, 100],
      updatedAt: 3000,
      baseUpdatedAts: [1000],
    });

    expect(response.status).toBe(200);
    expect(db.writes).toEqual([]);
    expect((await response.json()).configs).toEqual([deviceB]);
  });

  it('saves a backward move made on top of the current revision', async () => {
    await push({
      location: 'earlier-cfi',
      progress: [10, 100],
      updatedAt: 3000,
      baseUpdatedAts: [2000],
    });

    expect(db.writes).toHaveLength(1);
    expect(db.config).toMatchObject({ location: 'earlier-cfi', updated_at: iso(3000) });
    expect(db.config).not.toHaveProperty('baseUpdatedAts');
  });

  it("saves a move made while the reader's own earlier push was in flight", async () => {
    // The row at t=2000 is this reader's own push: it last saw t=1000, pushed
    // t=2000, and moved again before that reply came back.
    await push({
      location: 'next-cfi',
      progress: [12, 100],
      updatedAt: 3000,
      baseUpdatedAts: [1000, 2000],
    });

    expect(db.config).toMatchObject({ location: 'next-cfi', updated_at: iso(3000) });
  });

  it('keeps last-writer-wins for a client that sends no revision', async () => {
    await push({ location: 'stale-cfi', progress: [10, 100], updatedAt: 3000 });

    expect(db.config).toMatchObject({ location: 'stale-cfi', updated_at: iso(3000) });
  });
});
