import type { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  row: {} as Record<string, unknown>,
  beforeWrite: null as (() => void) | null,
}));

vi.mock('@/utils/access', () => ({
  validateUserAndToken: async () => ({ user: { id: 'reader' }, token: 'test-token' }),
}));
vi.mock('@/utils/supabase', async () => {
  const { createClient } = await import('@supabase/supabase-js');
  return {
    createSupabaseClient: () =>
      createClient('http://postgrest.test', 'test-key', {
        global: {
          fetch: async (input, init) => {
            const url = new URL(input.toString());
            const json = (rows: unknown[]) =>
              new Response(JSON.stringify(rows), {
                headers: { 'content-type': 'application/json' },
              });
            if (url.pathname.endsWith('/books')) return json([]);
            if (init?.method === 'GET') return json([db.row]);
            db.beforeWrite?.();
            db.beforeWrite = null;
            if (
              init?.method === 'PATCH' &&
              url.searchParams.get('updated_at') !== `eq.${db.row['updated_at']}`
            ) {
              return json([]);
            }
            const packs = url.searchParams.get('tts_packs');
            const expectedPacks =
              db.row['tts_packs'] == null ? 'is.null' : `eq.${JSON.stringify(db.row['tts_packs'])}`;
            if (init?.method === 'PATCH' && packs && packs !== expectedPacks) return json([]);
            const payload = JSON.parse(String(init?.body));
            db.row = { ...db.row, ...(Array.isArray(payload) ? payload[0] : payload) };
            return json([db.row]);
          },
        },
        auth: { persistSession: false, autoRefreshToken: false },
      }),
  };
});

import { POST } from '@/pages/api/sync';

const earlier = 'epubcfi(/6/8!/4/10/1:4)';
const later = 'epubcfi(/6/8!/4/18/1:6)';
const revision = '2026-01-02T10:00:00.000+00:00';
const previousRevision = '2026-01-02T09:59:00.000+00:00';

beforeEach(() => {
  db.row = {
    user_id: 'reader',
    book_hash: 'ebook',
    meta_hash: 'edition',
    location: later,
    xpointer: '/body/DocFragment[4]/body/p[9]/text().6',
    progress: '[84,337]',
    updated_at: revision,
  };
  db.beforeWrite = null;
});

const pushConfig = async (config: Record<string, unknown>) => {
  const response = await POST(
    new Request('https://example.com/api/sync', {
      method: 'POST',
      headers: { authorization: 'Bearer test-token', 'content-type': 'application/json' },
      body: JSON.stringify({ configs: [{ bookHash: 'ebook', metaHash: 'edition', ...config }] }),
    }) as unknown as NextRequest,
  );
  expect(response.status).toBe(200);
  return (await response.json()).configs[0];
};

const push = (readestPositionBase?: string) =>
  pushConfig({
    progress: [80, 337],
    location: earlier,
    xpointer: '/body/DocFragment[4]/body/p[5]/text().4',
    updatedAt: Date.parse('2026-01-02T10:02:00Z'),
    readestPositionBase,
  });

describe('Readest cloud position handoff', () => {
  it('returns the stored position when a later push was based on an older position', async () => {
    expect(await push(previousRevision)).toMatchObject({ location: later, progress: '[84,337]' });
    expect(db.row).toMatchObject({ location: later, progress: '[84,337]' });
  });

  it('lets a reader return to an earlier page from the current version', async () => {
    expect(await push(revision)).toMatchObject({ location: earlier, progress: '[80,337]' });
    expect(db.row).toMatchObject({ location: earlier, progress: '[80,337]' });
  });

  it('accepts a newer save from a client that does not send a revision', async () => {
    expect(await push()).toMatchObject({ location: earlier, progress: '[80,337]' });
    expect(db.row).toMatchObject({ location: earlier, progress: '[80,337]' });
  });

  it('keeps a position another reader saves between the read and the write', async () => {
    const concurrent = 'epubcfi(/6/8!/4/20/1:3)';
    db.beforeWrite = () => {
      db.row = {
        ...db.row,
        location: concurrent,
        progress: '[85,337]',
        updated_at: '2026-01-02T10:01:00.500+00:00',
      };
    };
    expect(await push(revision)).toMatchObject({ location: concurrent, progress: '[85,337]' });
    expect(db.row).toMatchObject({ location: concurrent, progress: '[85,337]' });
  });

  it('keeps the position saved while a read-aloud pack is registering', async () => {
    const concurrent = 'epubcfi(/6/8!/4/20/1:3)';
    db.beforeWrite = () => {
      db.row = {
        ...db.row,
        location: concurrent,
        progress: '[85,337]',
        updated_at: '2026-01-02T10:01:00.500+00:00',
      };
    };

    await pushConfig({ updatedAt: 0, ttsPacks: { readest: ['1-a.mp3'] } });
    expect(db.row).toMatchObject({
      location: concurrent,
      progress: '[85,337]',
      tts_packs: '{"readest":["1-a.mp3"]}',
    });
  });

  it('keeps a read-aloud pack that is registered during a position write', async () => {
    db.row = { ...db.row, tts_packs: '{"readest":["1-a.mp3"]}' };
    db.beforeWrite = () => {
      db.row = { ...db.row, tts_packs: '{"readest":["1-a.mp3","2-b.mp3"]}' };
    };

    await push(revision);
    expect(db.row).toMatchObject({
      location: earlier,
      progress: '[80,337]',
      tts_packs: '{"readest":["1-a.mp3","2-b.mp3"]}',
    });
  });
});
