import type { NextApiRequest, NextApiResponse } from 'next';
import { NextRequest, NextResponse } from 'next/server';
import { createSupabaseClient } from '@/utils/supabase';
import { validateUserAndToken } from '@/utils/access';
import { runMiddleware, corsAllMethods } from '@/utils/cors';
import type { StatSpeedRecord } from '@/libs/sync';

// Reading speed sync (#8023). One row per book, language and unit for each
// quarter hour a device read in, keyed by that device's first sample there, in
// `public.stat_speeds` (migration 036). The pull is keyset-paged on the
// server-stamped (updated_at, book_hash, start_time_ms); the push goes through
// upsert_stat_speeds, which keeps the longer of two copies of a row.

const MAX_ROWS = 1000;
const MAX_INT = 2 ** 31 - 1;
const COLUMNS = 'book_hash,start_time_ms,lang,unit,count,duration_ms,updated_at';

const errorResponse = (status: number, message: string) =>
  NextResponse.json({ error: message }, { status });

// PostgREST filter values: quote so a book hash or a timestamp holding `+`
// can't break the `or=(…)` grammar.
const quote = (v: string) => `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

const isPositive = (v: unknown, max: number): v is number =>
  Number.isSafeInteger(v) && (v as number) > 0 && (v as number) <= max;

const isValid = (r: Partial<StatSpeedRecord> | null) =>
  typeof r === 'object' &&
  r !== null &&
  typeof r.book_hash === 'string' &&
  r.book_hash.length > 0 &&
  r.book_hash.length <= 128 &&
  isPositive(r.start_time_ms, Number.MAX_SAFE_INTEGER) &&
  typeof r.lang === 'string' &&
  r.lang.length <= 35 &&
  (r.unit === 'words' || r.unit === 'characters') &&
  isPositive(r.count, MAX_INT) &&
  isPositive(r.duration_ms, MAX_INT);

export async function GET(req: NextRequest) {
  const { user, token } = await validateUserAndToken(req.headers.get('authorization'));
  if (!user || !token) return errorResponse(401, 'Not authenticated');
  const supabase = createSupabaseClient(token);

  const params = new URL(req.url).searchParams;
  const sinceTs = params.get('since_ts');
  const sinceStart = Number(params.get('since_start') ?? 0);
  if (sinceTs && Number.isNaN(Date.parse(sinceTs))) return errorResponse(400, 'Invalid since_ts');
  if (!Number.isSafeInteger(sinceStart)) return errorResponse(400, 'Invalid since_start');
  const requested = Math.floor(Number(params.get('limit')));
  const limit = requested > 0 ? Math.min(requested, MAX_ROWS) : MAX_ROWS;

  let query = supabase.from('stat_speeds').select(COLUMNS).eq('user_id', user.id);
  if (sinceTs) {
    const ts = quote(sinceTs);
    const book = quote(params.get('since_book') ?? '');
    query = query.or(
      `updated_at.gt.${ts},and(updated_at.eq.${ts},book_hash.gt.${book}),` +
        `and(updated_at.eq.${ts},book_hash.eq.${book},start_time_ms.gt.${sinceStart})`,
    );
  }
  const { data, error } = await query
    .order('updated_at', { ascending: true })
    .order('book_hash', { ascending: true })
    .order('start_time_ms', { ascending: true })
    .limit(limit);
  if (error) {
    console.error('pull stat_speeds failed', error);
    return errorResponse(500, 'Failed to pull reading speed');
  }

  // A book's statistics are deleted (#7494) by setting deleted_at on its
  // stat_books row: its speed read before then is gone too.
  const rows = (data ?? []) as StatSpeedRecord[];
  const books = [...new Set(rows.map((r) => r.book_hash))];
  if (books.length) {
    const { data: deletions, error: deletionsError } = await supabase
      .from('stat_books')
      .select('book_hash,deleted_at')
      .eq('user_id', user.id)
      .in('book_hash', books)
      .not('deleted_at', 'is', null);
    if (deletionsError) {
      console.error('read stat_books deletions failed', deletionsError);
      return errorResponse(500, 'Failed to pull reading speed');
    }
    const deletedAt = new Map(
      ((deletions ?? []) as { book_hash: string; deleted_at: string }[]).map((b) => [
        b.book_hash,
        Date.parse(b.deleted_at),
      ]),
    );
    for (const r of rows) {
      if (r.start_time_ms < (deletedAt.get(r.book_hash) ?? -Infinity)) r.deleted = true;
    }
  }
  return NextResponse.json({ rows }, { status: 200 });
}

export async function POST(req: NextRequest) {
  const { user, token } = await validateUserAndToken(req.headers.get('authorization'));
  if (!user || !token) return errorResponse(401, 'Not authenticated');

  let rows: unknown;
  try {
    rows = ((await req.json()) as { rows?: unknown }).rows;
  } catch {
    return errorResponse(400, 'Invalid JSON body');
  }
  if (!Array.isArray(rows)) return errorResponse(400, '"rows" must be an array');
  if (rows.length > MAX_ROWS) return errorResponse(413, `at most ${MAX_ROWS} rows`);
  // A malformed row is skipped and reported rather than failing the batch:
  // otherwise one bad row would block every later push from that device.
  const valid: StatSpeedRecord[] = [];
  const rejected: string[] = [];
  for (const r of rows as (Partial<StatSpeedRecord> | null)[]) {
    if (isValid(r)) {
      const { book_hash, start_time_ms, lang, unit, count, duration_ms } = r as StatSpeedRecord;
      valid.push({ book_hash, start_time_ms, lang, unit, count, duration_ms });
    } else {
      rejected.push(`${r?.book_hash ?? ''}:${r?.start_time_ms ?? ''}`);
    }
  }
  if (valid.length) {
    const { error } = await createSupabaseClient(token).rpc('upsert_stat_speeds', {
      p_rows: valid,
    });
    if (error) {
      console.error('upsert stat_speeds failed', error);
      return errorResponse(500, 'Failed to save reading speed');
    }
  }
  return NextResponse.json({ rejected }, { status: 200 });
}

const handler = async (req: NextApiRequest, res: NextApiResponse) => {
  if (!req.url) {
    return res.status(400).json({ error: 'Invalid request URL' });
  }
  const protocol = process.env['PROTOCOL'] || 'http';
  const host = process.env['HOST'] || 'localhost:3000';
  const url = new URL(req.url, `${protocol}://${host}`);

  await runMiddleware(req, res, corsAllMethods);

  try {
    let response: Response;
    if (req.method === 'GET') {
      const nextReq = new NextRequest(url.toString(), {
        headers: new Headers(req.headers as Record<string, string>),
        method: 'GET',
      });
      response = await GET(nextReq);
    } else if (req.method === 'POST') {
      const nextReq = new NextRequest(url.toString(), {
        headers: new Headers(req.headers as Record<string, string>),
        method: 'POST',
        body: JSON.stringify(req.body),
      });
      response = await POST(nextReq);
    } else {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({ error: 'Method Not Allowed' });
    }

    res.status(response.status);
    response.headers.forEach((value, key) => {
      res.setHeader(key, value);
    });
    res.send(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    console.error('Error processing /api/sync/speeds request:', error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
};

export default handler;
