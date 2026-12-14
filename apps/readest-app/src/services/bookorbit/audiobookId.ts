// Recognising a BookOrbit audiobook inside an ordinary OPDS catalog, and
// encoding/parsing BookOrbit bookshelf sync identities (#8704).
//
// The user configures one BookOrbit for sync and browses the same server
// through OPDS. When those are the same host, the audiobook API can serve the
// entry far better than its OPDS links can: real chapters, byte ranges and a
// shared listening position, none of which OPDS can express. BookOrbit's
// acquisition href carries the book id, so no extra lookup is needed to tell.
import type { BookOrbitSettings } from '@/types/settings';
import { md5 } from '@/utils/md5';

/** Scheme prefix for the synthetic filePath of a BookOrbit streaming audiobook. */
export const BOOKORBIT_AUDIO_SCHEME = 'bookorbit://';

/** Scheme prefix for the remote source metadata of a BookOrbit synced ebook (#8704). */
const BOOKORBIT_EBOOK_SCHEME = 'bookorbit-ebook://';

/** `/api/v1/opds/<bookId>/download?fileId=<n>` — the id is the book, not the file. */
const OPDS_DOWNLOAD = /\/api\/v1\/opds\/(\d+)\/download(?:[?#]|$)/;

const sameHost = (url: string, serverUrl: string): boolean => {
  try {
    const a = new URL(url);
    const b = new URL(serverUrl);
    return a.host === b.host && a.protocol === b.protocol;
  } catch {
    return false;
  }
};

/**
 * The BookOrbit book these acquisition links belong to, or null when the
 * native path does not apply and the generic OPDS audio path should be used.
 */
export const matchBookOrbitAudiobook = (
  hrefs: string[],
  settings: Pick<BookOrbitSettings, 'serverUrl' | 'password' | 'apiKey'>,
): { bookId: number } | null => {
  // The audiobook API needs a JWT from the real password, or an API key. A
  // sync set up with only a `userkey` cannot sign in, so stay on OPDS.
  if (!settings.serverUrl || !(settings.password || settings.apiKey)) return null;
  if (hrefs.length === 0) return null;

  const ids = new Set<number>();
  for (const href of hrefs) {
    if (!sameHost(href, settings.serverUrl)) return null;
    let pathname: string;
    try {
      pathname = new URL(href).pathname;
    } catch {
      return null;
    }
    const id = OPDS_DOWNLOAD.exec(pathname)?.[1];
    if (!id) return null;
    const numId = Number(id);
    if (!Number.isSafeInteger(numId) || numId <= 0) return null;
    ids.add(numId);
  }
  // Tracks spread across several books is not something we can model; the
  // OPDS path handles whatever that entry actually is.
  return ids.size === 1 ? { bookId: [...ids][0]! } : null;
};

export const normalizeBookOrbitServerUrl = (serverUrl: string | undefined): string => {
  const raw = (serverUrl ?? '').trim().replace(/\/+$/, '');
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
    }
  } catch {
    // Fall through to trimmed string when URL parsing fails.
  }
  return raw;
};

export const makeBookOrbitServerKey = (serverUrl: string | undefined): string | undefined => {
  const normalized = normalizeBookOrbitServerUrl(serverUrl);
  if (!normalized) return undefined;
  return md5(normalized).slice(0, 12);
};

export const makeBookOrbitAudioFilePath = (bookId: number, serverKey?: string): string =>
  serverKey
    ? `${BOOKORBIT_AUDIO_SCHEME}${serverKey}/${bookId}`
    : `${BOOKORBIT_AUDIO_SCHEME}${bookId}`;

export const isBookOrbitAudioFilePath = (filePath: string | undefined): boolean =>
  !!filePath && filePath.startsWith(BOOKORBIT_AUDIO_SCHEME);

export const parseBookOrbitAudioSource = (
  filePath: string | undefined,
): { bookId: number; serverKey?: string } | null => {
  if (!isBookOrbitAudioFilePath(filePath)) return null;
  const raw = filePath!.slice(BOOKORBIT_AUDIO_SCHEME.length);
  const scopedMatch = /^([a-f0-9]+)\/(\d+)$/.exec(raw);
  if (scopedMatch) {
    const id = Number(scopedMatch[2]);
    return Number.isSafeInteger(id) && id > 0 ? { bookId: id, serverKey: scopedMatch[1] } : null;
  }
  if (!/^\d+$/.test(raw)) return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? { bookId: id } : null;
};

export const parseBookOrbitAudioFilePath = (filePath: string | undefined): number | null =>
  parseBookOrbitAudioSource(filePath)?.bookId ?? null;

export const makeBookOrbitEbookSource = (
  bookId: number,
  fileId: number,
  serverKey?: string,
): string =>
  serverKey
    ? `${BOOKORBIT_EBOOK_SCHEME}${serverKey}/${bookId}/${fileId}`
    : `${BOOKORBIT_EBOOK_SCHEME}${bookId}/${fileId}`;

export const parseBookOrbitEbookSource = (
  source: string | undefined,
): { bookId: number; fileId: number; serverKey?: string } | null => {
  if (!source || !source.startsWith(BOOKORBIT_EBOOK_SCHEME)) return null;
  const rest = source.slice(BOOKORBIT_EBOOK_SCHEME.length);
  const scopedMatch = /^([a-f0-9]+)\/(\d+)\/(\d+)$/.exec(rest);
  if (scopedMatch) {
    const bookId = Number(scopedMatch[2]);
    const fileId = Number(scopedMatch[3]);
    if (!Number.isSafeInteger(bookId) || bookId <= 0) return null;
    if (!Number.isSafeInteger(fileId) || fileId <= 0) return null;
    return { bookId, fileId, serverKey: scopedMatch[1] };
  }
  const match = /^(\d+)\/(\d+)$/.exec(rest);
  if (!match) return null;
  const bookId = Number(match[1]);
  const fileId = Number(match[2]);
  if (!Number.isSafeInteger(bookId) || bookId <= 0) return null;
  if (!Number.isSafeInteger(fileId) || fileId <= 0) return null;
  return { bookId, fileId };
};

export const isBookOrbitEbook = (
  book: { metadata?: { bookOrbitSource?: string } } | null | undefined,
): boolean => parseBookOrbitEbookSource(book?.metadata?.bookOrbitSource) !== null;

/**
 * True for any book managed by BookOrbit (synced remote/downloaded ebook or
 * streaming BookOrbit audiobook). Used to exclude BookOrbit entries from
 * Readest Cloud file uploads.
 */
export const isBookOrbitSyncedBook = (
  book:
    | {
        format?: string;
        filePath?: string;
        metadata?: { bookOrbitSource?: string };
      }
    | null
    | undefined,
): boolean => {
  if (!book) return false;
  return (
    isBookOrbitEbook(book) || book.format === 'BOOKORBIT' || isBookOrbitAudioFilePath(book.filePath)
  );
};
