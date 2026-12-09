import type { NextApiRequest, NextApiResponse } from 'next';
import { NextRequest, NextResponse } from 'next/server';
import { createSupabaseClient } from '@/utils/supabase';
import { validateUserAndToken } from '@/utils/access';
import { throttleSync } from '@/libs/syncThrottle';
import { runMiddleware, corsAllMethods } from '@/utils/cors';
import { mergeEntries } from '@/services/vocabulary/entry';
import {
  MAX_PULL_ROWS,
  MAX_PUSH_ROWS,
  entryToRow,
  rowToEntry,
  stripNul,
  validateRow,
  type VocabularyRow,
} from '@/services/vocabulary/wire';

// Vocabulary builder sync (#789). One row per word in `public.vocabulary`
// (migration 032). The pull is keyset-paged on the server-stamped
// (updated_at, id), so a page cut inside a run of rows sharing one timestamp
// can't skip any. The push merges each row with the stored one (state and hint
// from the newer edit, sentences unioned) instead of overwriting it.

// Postgres program_limit_exceeded: here, an index row over the btree maximum.
const ROW_TOO_LARGE = '54000';

// The stored-row lookup lists ids in its URL. A batch of long "words" (whole
// passages) made that URL longer than the server accepts, so each request's
// list stays under this many URL-encoded characters (self-hosted Kong refuses
// request lines over 8 KB). A longer single id still goes alone.
const LOOKUP_URL_CHARS = 6000;

const lookupChunks = (ids: string[]): string[][] => {
  const chunks: string[][] = [];
  let chunk: string[] = [];
  let size = 0;
  for (const id of new Set(ids)) {
    // The quoted id and its comma, encoded as postgrest-js sends them.
    const len = new URLSearchParams({ v: `"${id}",` }).toString().length - 2;
    if (chunk.length && size + len > LOOKUP_URL_CHARS) {
      chunks.push(chunk);
      chunk = [];
      size = 0;
    }
    chunk.push(id);
    size += len;
  }
  if (chunk.length) chunks.push(chunk);
  return chunks;
};

const errorResponse = (status: number, message: string) =>
  NextResponse.json({ error: message }, { status });

// PostgREST filter values: quote so ids holding commas or parentheses, and
// timestamps holding `+`, can't break the `or=(…)` grammar.
const quote = (v: string) => `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

export async function GET(req: NextRequest) {
  const { user, token } = await validateUserAndToken(req.headers.get('authorization'));
  if (!user || !token) return errorResponse(401, 'Not authenticated');
  const throttled = await throttleSync(user.id, 'other');
  if (throttled) return throttled;
  const supabase = createSupabaseClient(token);

  const params = new URL(req.url).searchParams;
  const sinceTs = params.get('since_ts');
  const sinceId = params.get('since_id') ?? '';
  if (sinceTs && Number.isNaN(Date.parse(sinceTs))) return errorResponse(400, 'Invalid since_ts');
  const requested = Math.floor(Number(params.get('limit')));
  const limit = requested > 0 ? Math.min(requested, MAX_PULL_ROWS) : MAX_PULL_ROWS;

  let query = supabase.from('vocabulary').select('*').eq('user_id', user.id);
  if (sinceTs) {
    const ts = quote(sinceTs);
    query = query.or(`updated_at.gt.${ts},and(updated_at.eq.${ts},id.gt.${quote(sinceId)})`);
  }
  const { data, error } = await query
    .order('updated_at', { ascending: true })
    .order('id', { ascending: true })
    .limit(limit);
  if (error) {
    console.error('pull vocabulary failed', error);
    return errorResponse(500, 'Failed to pull vocabulary');
  }
  return NextResponse.json({ rows: data ?? [] }, { status: 200 });
}

export async function POST(req: NextRequest) {
  const { user, token } = await validateUserAndToken(req.headers.get('authorization'));
  if (!user || !token) return errorResponse(401, 'Not authenticated');
  const throttled = await throttleSync(user.id, 'other');
  if (throttled) return throttled;

  let rows: unknown;
  try {
    rows = ((await req.json()) as { rows?: unknown }).rows;
  } catch {
    return errorResponse(400, 'Invalid JSON body');
  }
  if (!Array.isArray(rows)) return errorResponse(400, '"rows" must be an array');
  if (rows.length > MAX_PUSH_ROWS) return errorResponse(413, `at most ${MAX_PUSH_ROWS} rows`);
  // A malformed row is skipped and reported rather than failing the batch:
  // otherwise one bad word would block every later push from that device.
  const incoming: VocabularyRow[] = [];
  const rejected: string[] = [];
  for (const r of rows) {
    if (validateRow(r)) rejected.push(String((r as { id?: unknown })?.id ?? ''));
    else incoming.push(stripNul(r as VocabularyRow));
  }
  if (!incoming.length) return NextResponse.json({ rows: [], rejected }, { status: 200 });

  const supabase = createSupabaseClient(token);
  const stored = new Map<string, VocabularyRow>();
  for (const ids of lookupChunks(incoming.map((r) => r.id))) {
    const { data: existing, error: readError } = await supabase
      .from('vocabulary')
      .select('*')
      .eq('user_id', user.id)
      .in('id', ids);
    if (readError) {
      console.error('read vocabulary failed', readError);
      return errorResponse(500, 'Failed to read vocabulary');
    }
    for (const r of (existing as VocabularyRow[] | null) ?? []) stored.set(r.id, r);
  }

  const updatedAt = new Date().toISOString();
  const merged = new Map<string, VocabularyRow & { user_id: string; updated_at: string }>();
  for (const r of incoming) {
    const prior = merged.get(r.id) ?? stored.get(r.id);
    const entry = prior ? mergeEntries(rowToEntry(prior), rowToEntry(r)) : rowToEntry(r);
    merged.set(r.id, { ...entryToRow(entry), user_id: user.id, updated_at: updatedAt });
  }

  const toSave = [...merged.values()];
  const upsert = (rows: typeof toSave) =>
    supabase.from('vocabulary').upsert(rows, { onConflict: 'user_id,id' }).select('*');
  let { data, error } = await upsert(toSave);
  // An id too long for the table's indexes (54000: a whole passage saved as a
  // word) fails the whole statement. Save the rows one at a time and report the
  // ones Postgres refuses, so the device stops resending them. Any other error
  // still fails the push, so the device keeps its words.
  if (error?.code === ROW_TOO_LARGE) {
    data = [];
    error = null;
    for (const row of toSave) {
      const one = await upsert([row]);
      if (one.error?.code === ROW_TOO_LARGE) rejected.push(row.id);
      else if (one.error) {
        error = one.error;
        break;
      } else data.push(...(one.data ?? []));
    }
  }
  if (error) {
    console.error('upsert vocabulary failed', error);
    return errorResponse(500, 'Failed to save vocabulary');
  }
  return NextResponse.json({ rows: data ?? [], rejected }, { status: 200 });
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
    console.error('Error processing /api/sync/vocabulary request:', error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
};

export default handler;
