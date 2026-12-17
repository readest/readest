import { md5 } from 'js-md5';
import { NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { BookFormat } from '@/types/book';
import { isAbsEbook } from '@/utils/audiobook';

// Server side of the CrossPoint SD plugin (routes under /api/crosspoint). A
// reader links to an account with a device code, then authenticates every
// request with its own key: as a Bearer token from the plugin's catalog and
// events, and as the KOReader Sync password from the reader's built-in KOSync
// client. The key alone identifies the device, so the KOSync username (the
// account email) is only a label and survives an email change.

export const BOOK_HASH = /^[0-9a-f]{32}$/;

// Page count for books no Readest app has paginated yet: whole percents.
export const PERCENT_PAGES = 100;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (value: string) => UUID.test(value);

const toHex = (bytes: ArrayBuffer | Uint8Array) =>
  Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('');

export const newSecret = () => toHex(crypto.getRandomValues(new Uint8Array(32)));

export const sha256Hex = async (text: string) =>
  toHex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));

/** What crosspoint_devices stores for a key: sha256 of its md5 hex, the form KOSync clients send. */
export const hashDeviceKey = (key: string) => sha256Hex(md5(key));

// The md5 hex of the device key. KOSync clients send it as x-auth-key, and
// CrossPoint also sends the key as the HTTP Basic password; the catalog and
// events send the key itself as a Bearer token.
const readKeyMd5 = (headers: Headers) => {
  const keyMd5 = headers.get('x-auth-key');
  if (keyMd5) return keyMd5.toLowerCase();
  const [, scheme, value] = headers.get('authorization')?.match(/^(\w+) (.+)$/) ?? [];
  if (!scheme || !value) return null;
  if (/^bearer$/i.test(scheme)) return md5(value);
  if (!/^basic$/i.test(scheme)) return null;
  try {
    const decoded = atob(value);
    const sep = decoded.indexOf(':');
    return sep >= 0 ? md5(decoded.slice(sep + 1)) : null;
  } catch {
    return null;
  }
};

/** The user id a CrossPoint request authenticates as, or the error response to send. */
export const authenticateDevice = async (
  request: Request,
  supabase: SupabaseClient,
): Promise<string | NextResponse> => {
  const keyMd5 = readKeyMd5(request.headers);
  if (keyMd5) {
    const { data, error } = await supabase
      .from('crosspoint_devices')
      .select('user_id')
      .eq('key_hash', await sha256Hex(keyMd5))
      .limit(1);
    // An outage is not a wrong key: the reader must not ask the user to sign in again.
    if (error) return NextResponse.json({ message: 'Could not check the key' }, { status: 500 });
    const userId = data?.[0]?.user_id as string | undefined;
    if (userId) return userId;
  }
  return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
};

// A reader's KOSync document id is the partial MD5 of its file. CrossPoint's
// "Optimize EPUB" upload rewrites a book, and an ebook streamed from
// Audiobookshelf is keyed by its abs:// path rather than its bytes, so the
// copy's id matches no Readest book. Its first progress upload links it to
// the library book by title and author (sent with KOSync "Send metadata");
// later syncs and reading sessions follow the link. Both helpers report a
// database error, like a query, so a route never syncs a linked copy under its
// own id instead.

interface Link {
  bookHash: string | null;
  error: unknown;
}

const NO_LINK: Link = { bookHash: null, error: null };

/** The library book a rewritten copy was linked to (null if none). */
const linkedBook = async (
  supabase: SupabaseClient,
  userId: string,
  document: string,
): Promise<Link> => {
  const { data, error } = await supabase
    .from('crosspoint_documents')
    .select('book_hash')
    .eq('user_id', userId)
    .eq('document', document)
    .maybeSingle();
  return { bookHash: (data?.book_hash as string | undefined) ?? null, error };
};

const recent = (book: { updated_at?: unknown }) => Date.parse(String(book.updated_at)) || 0;

const saveLink = async (
  supabase: SupabaseClient,
  userId: string,
  document: string,
  bookHash: string,
): Promise<Link> => {
  // The reader syncs clippings before progress, so the copy's first clippings
  // were saved under its own id. They move before the link is saved: once
  // linked, the copy's id is never read again, so a failed move fails this
  // sync and the next one tries again.
  const { error: moveError } = await supabase
    .from('book_notes')
    .update({ book_hash: bookHash, updated_at: new Date().toISOString() })
    .eq('user_id', userId)
    .eq('book_hash', document)
    .not('crosspoint', 'is', null);
  if (moveError) return { bookHash: null, error: moveError };
  const { error: linkError } = await supabase
    .from('crosspoint_documents')
    .upsert(
      { user_id: userId, document, book_hash: bookHash },
      { onConflict: 'user_id,document', ignoreDuplicates: true },
    );
  return linkError ? { bookHash: null, error: linkError } : { bookHash, error: null };
};

// PostgREST answers at most this many rows a request (Supabase's db-max-rows).
const PAGE_ROWS = 1000;

/**
 * The library book a reader's document is (null if none, or if it is the
 * book's own id): a linked copy, or the book imported under the file name it
 * is the md5 of. A reader set to match documents by file name sends that, as
 * KOReader does, and its first request links it.
 */
export const resolveDocument = async (
  supabase: SupabaseClient,
  userId: string,
  document: string,
): Promise<Link> => {
  const link = await linkedBook(supabase, userId, document);
  if (link.error || link.bookHash) return link;
  const { data: own, error: ownError } = await supabase
    .from('books')
    .select('book_hash')
    .eq('user_id', userId)
    .eq('book_hash', document)
    .maybeSingle();
  if (ownError) return { bookHash: null, error: ownError };
  if (own?.book_hash === document) return NO_LINK;
  const named: { book_hash: string; updated_at?: unknown }[] = [];
  for (let from = 0; ; from += PAGE_ROWS) {
    const { data, error } = await supabase
      .from('books')
      .select('book_hash, original_filename, updated_at')
      .eq('user_id', userId)
      .not('original_filename', 'is', null)
      .is('deleted_at', null)
      .order('book_hash')
      .range(from, from + PAGE_ROWS - 1);
    if (error) return { bookHash: null, error };
    const page = data ?? [];
    named.push(
      ...page.filter(
        (b) => typeof b.original_filename === 'string' && md5(b.original_filename) === document,
      ),
    );
    if (page.length < PAGE_ROWS) break;
  }
  const [book] = named.sort((a, b) => recent(b) - recent(a));
  return book ? saveLink(supabase, userId, document, book.book_hash) : NO_LINK;
};

// The books row stores metadata as a JSON string.
export const parseMetadata = (value: unknown) => {
  try {
    return typeof value === 'string' ? JSON.parse(value) : value;
  } catch {
    return null;
  }
};

const normalizeText = (value: unknown) =>
  typeof value === 'string' ? value.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase() : '';

export interface LibraryBook {
  book_hash: string;
  title: string;
  author: string;
  metadata: unknown;
}

// The user's EPUBs and Audiobookshelf entries titled like `title` (and the
// book with id `document`, when given): commas and parentheses are or()
// syntax, and %, *, \ and " are pattern or quoting characters, so each
// becomes a one-character wildcard. The exact comparison happens in pickByTitle.
const booksTitled = (
  supabase: SupabaseClient,
  userId: string,
  title: string,
  document?: string,
) => {
  const pattern = title.trim().replace(/[,()%*\\"]/g, '_');
  const filters = [`source_title.ilike.${pattern}`, `title.ilike.${pattern}`];
  return supabase
    .from('books')
    .select('book_hash, title, source_title, author, updated_at, format, metadata')
    .eq('user_id', userId)
    .or([...(document ? [`book_hash.eq.${document}`] : []), ...filters].join(','))
    .in('format', ['EPUB', 'ABS'])
    .is('deleted_at', null);
};

/**
 * Of the books booksTitled found, the EPUB or Audiobookshelf ebook a reader's
 * copy titled `title` by `authors` is. When titles collide, the book must also
 * share the copy's first author, and of several such books (the same book
 * imported twice, another edition) the most recently read one wins.
 */
const pickByTitle = (
  books: (LibraryBook & { source_title?: unknown; updated_at?: unknown; format: BookFormat })[],
  title: unknown,
  authors: unknown,
) => {
  const wanted = normalizeText(title);
  // An Audiobookshelf audiobook of the same title is not the copy's book.
  let matches = books.filter(
    (book) =>
      (book.format === 'EPUB' ||
        isAbsEbook({ format: book.format, metadata: parseMetadata(book.metadata) })) &&
      (normalizeText(book.source_title) === wanted || normalizeText(book.title) === wanted),
  );
  // The reader joins every dc:creator with ", "; Readest lists a book's
  // authors with ", ", " and ", " & " or "、" between them.
  const author = normalizeText(authors).split(', ')[0];
  const firstAuthor = (book: (typeof matches)[number]) =>
    normalizeText(book.author).split(/, | and | & |、/)[0];
  if (matches.length > 1) {
    matches = author ? matches.filter((book) => firstAuthor(book) === author) : [];
  }
  return matches.sort((a, b) => recent(b) - recent(a))[0] ?? null;
};

/** The library book a reader's book titled `title` by `authors` is, or null. */
export const findBookByTitle = async (
  supabase: SupabaseClient,
  userId: string,
  title: unknown,
  authors: unknown,
): Promise<{ book: LibraryBook | null; error: unknown }> => {
  if (!normalizeText(title)) return { book: null, error: null };
  const { data, error } = await booksTitled(supabase, userId, String(title));
  if (error) return { book: null, error };
  return { book: pickByTitle(data ?? [], title, authors), error: null };
};

/**
 * Links a copy to the library EPUB or Audiobookshelf ebook with its title
 * (pickByTitle). No book when the copy is Readest's own file or none fits.
 */
export const linkCopy = async (
  supabase: SupabaseClient,
  userId: string,
  document: string,
  metadata: unknown,
): Promise<Link> => {
  const { title, authors } = (metadata ?? {}) as Record<string, unknown>;
  if (!normalizeText(title)) return NO_LINK;
  const { data, error } = await booksTitled(supabase, userId, String(title), document);
  if (error) return { bookHash: null, error };
  if (!data || data.some((book) => book.book_hash === document)) return NO_LINK;
  const book = pickByTitle(data, title, authors);
  return book ? saveLink(supabase, userId, document, book.book_hash) : NO_LINK;
};

/** A book config's `[current, total]` progress, stored as a JSON string. */
export const parseConfigProgress = (value: unknown): [number, number] | null => {
  try {
    const parsed = typeof value === 'string' ? JSON.parse(value) : value;
    return Array.isArray(parsed) &&
      parsed.length === 2 &&
      typeof parsed[0] === 'number' &&
      typeof parsed[1] === 'number' &&
      parsed[1] > 0
      ? [parsed[0], parsed[1]]
      : null;
  } catch {
    return null;
  }
};
