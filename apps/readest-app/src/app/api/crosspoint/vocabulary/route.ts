import { NextResponse } from 'next/server';
import { iso6392 } from 'iso-639-2';
import { createSupabaseAdminClient } from '@/utils/supabase';
import {
  authenticateDevice,
  findBookByTitle,
  parseMetadata,
  type LibraryBook,
} from '@/libs/crosspoint';
import { saveVocabularyRows } from '@/libs/vocabulary';
import { EDGE_PUNCT, entryId, normalizeWordKey } from '@/services/vocabulary/entry';
import {
  MAX_PUSH_ROWS,
  entryToRow,
  stripNul,
  validateRow,
  type VocabularyRow,
} from '@/services/vocabulary/wire';

// The language Readest files a book's lookups under: vocabularyLang of the
// book's getPrimaryLanguage (an ISO 639-1 code where there is one, English
// when the book declares none Readest knows). Those live in utils/book and
// utils/lang, which load the document readers and language detection.
const bookLanguage = (book: LibraryBook): string => {
  const { language } = (parseMetadata(book.metadata) ?? {}) as { language?: unknown };
  const tag = Array.isArray(language) ? language[0] : language;
  const code = typeof tag === 'string' ? tag.split('-')[0]!.toLowerCase() : '';
  if (['und', 'mul', 'mis', 'zxx'].includes(code)) return 'en';
  const known = iso6392.find(
    (l) => l.iso6391 === code || l.iso6392B === code || l.iso6392T === code,
  );
  return known ? known.iso6391 || code : 'en';
};

// POST /api/crosspoint/vocabulary {lookups: [{word, title, author, timestamp}]}
// Words the reader looked up with Save Vocabulary Lookups on, read from its
// /vocabulary.jsonl by the plugin's web card (the reader sends no event for
// them). Each is added to the Vocabulary as a lookup in Readest is: under the
// language of the library book with that title, or none, never changing a
// word's mark. The reader saves no sentence, so the looked-up text stands in
// for it, as in Readest when no sentence is found.
export async function POST(request: Request) {
  const supabase = createSupabaseAdminClient();
  const userId = await authenticateDevice(request, supabase);
  if (typeof userId !== 'string') return userId;

  const body = await request.json().catch(() => null);
  const lookups = (body as { lookups?: unknown } | null)?.lookups;
  if (!Array.isArray(lookups)) {
    return NextResponse.json({ error: '"lookups" must be an array' }, { status: 400 });
  }
  if (lookups.length > MAX_PUSH_ROWS) {
    return NextResponse.json({ error: `at most ${MAX_PUSH_ROWS} lookups` }, { status: 413 });
  }

  // Lookups come in runs from one book: find each book once.
  const books = new Map<string, LibraryBook | null>();
  const rows: VocabularyRow[] = [];
  for (const lookup of lookups) {
    const { word, title, author, timestamp } = (lookup ?? {}) as Record<string, unknown>;
    // Saved as printed, with the punctuation next to it ("it,"), which the
    // reader's lookup left out.
    const text = typeof word === 'string' ? word.replace(EDGE_PUNCT, '') : '';
    const key = normalizeWordKey(text);
    if (!key) continue;
    const bookKey = JSON.stringify([title, author]);
    if (!books.has(bookKey)) {
      const found = await findBookByTitle(supabase, userId, title, author);
      if (found.error) {
        return NextResponse.json({ error: 'Could not read the library' }, { status: 500 });
      }
      books.set(bookKey, found.book);
    }
    const book = books.get(bookKey);
    const lang = book ? bookLanguage(book) : 'und';
    // Unix seconds, or null when the reader's clock wasn't set. Never later
    // than now: a lookup dated after a delete brings the word back.
    const at =
      typeof timestamp === 'number' && Number.isSafeInteger(timestamp) && timestamp > 0
        ? Math.min(timestamp * 1000, Date.now())
        : Date.now();
    const row = entryToRow({
      id: entryId(lang, key),
      lang,
      key,
      word: text,
      state: 'none',
      occurrences: [
        {
          sentence: text,
          bookHash: book?.book_hash,
          bookTitle: book?.title ?? (typeof title === 'string' && title ? title : undefined),
          bookAuthor: book?.author ?? (typeof author === 'string' && author ? author : undefined),
          at,
        },
      ],
      createdAt: at,
      modifiedAt: 0,
      deletedAt: null,
    });
    if (!validateRow(row)) rows.push(stripNul(row));
  }
  if (!rows.length) return NextResponse.json({ words: 0 });

  const saved = await saveVocabularyRows(supabase, userId, rows);
  if (saved.error) return NextResponse.json({ error: saved.error }, { status: 500 });
  return NextResponse.json({ words: saved.rows.length });
}
