import type { SupabaseClient } from '@supabase/supabase-js';
import { mergeEntries } from '@/services/vocabulary/entry';
import { entryToRow, rowToEntry, type VocabularyRow } from '@/services/vocabulary/wire';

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

/**
 * Saves well-formed rows to the user's vocabulary, each merged with the stored
 * row (state and hint from the newer edit, sentences unioned) instead of
 * overwriting it. Returns the saved rows and the ids too large to store, or
 * the message of the error that failed the save.
 */
export const saveVocabularyRows = async (
  supabase: SupabaseClient,
  userId: string,
  incoming: VocabularyRow[],
  retry = true,
): Promise<{ rows: VocabularyRow[]; rejected: string[]; error: string | null }> => {
  const stored = new Map<string, VocabularyRow>();
  for (const ids of lookupChunks(incoming.map((r) => r.id))) {
    const { data: existing, error: readError } = await supabase
      .from('vocabulary')
      .select('*')
      .eq('user_id', userId)
      .in('id', ids);
    if (readError) {
      console.error('read vocabulary failed', readError);
      return { rows: [], rejected: [], error: 'Failed to read vocabulary' };
    }
    for (const r of (existing as VocabularyRow[] | null) ?? []) stored.set(r.id, r);
  }

  const updatedAt = new Date().toISOString();
  const merged = new Map<string, VocabularyRow & { user_id: string; updated_at: string }>();
  for (const r of incoming) {
    const prior = merged.get(r.id) ?? stored.get(r.id);
    const entry = prior ? mergeEntries(rowToEntry(prior), rowToEntry(r)) : rowToEntry(r);
    merged.set(r.id, { ...entryToRow(entry), user_id: userId, updated_at: updatedAt });
  }

  const toSave = [...merged.values()];
  const rejected: string[] = [];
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
  if (error?.code === '40001' && retry) {
    return saveVocabularyRows(supabase, userId, incoming, false);
  }
  if (error) {
    console.error('upsert vocabulary failed', error);
    return { rows: [], rejected: [], error: 'Failed to save vocabulary' };
  }
  return { rows: (data as VocabularyRow[] | null) ?? [], rejected, error: null };
};
