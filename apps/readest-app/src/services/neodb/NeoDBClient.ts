import { fetch as tauriFetch } from '@tauri-apps/plugin-http';
import { isTauriAppPlatform } from '@/services/environment';
import type { FetchFn } from '@/services/sync/providers/oauth/tokenEndpoint';
import type { Book, BookConfig, BookNote, NeoDBBookLink } from '@/types/book';
import type { NeoDBSettings } from '@/types/settings';
import { stubTranslation as _ } from '@/utils/misc';

// NeoDB is federated: every server runs the same API (https://neodb.net), and
// a catalog uuid only means something on the server that issued it.
// The API answers CORS for any origin, so the web app calls it directly.

export const platformFetch: FetchFn = (input, init) =>
  isTauriAppPlatform() ? tauriFetch(input, init) : window.fetch(input, init);

/** The server refused the token; the user has to sign in again. */
export class NeoDBAuthError extends Error {}

/** NeoDB can't take this one book. The connection itself is fine. */
export class NeoDBUnmatchedError extends Error {}

export interface NeoDBBookCandidate {
  uuid: string;
  title: string;
  author: string;
  /** Publisher and year, to tell editions apart. */
  edition: string;
  coverUrl: string | null;
  isbn: string | null;
}

export interface NeoDBNotesResult {
  link: NeoDBBookLink;
  posted: number;
  updated: number;
  deleted: number;
  /** Why the sync stopped early; `link` still records the notes posted before. */
  failure?: unknown;
}

type CatalogItem = {
  uuid: string;
  title: string;
  category: string;
  author?: string[] | null;
  publisher?: string[] | null;
  pub_year?: number | null;
  cover_image_url?: string | null;
  isbn?: string | null;
};

type Mark = {
  shelf_type: 'wishlist' | 'progress' | 'complete' | 'dropped';
  visibility?: number;
  rating_grade?: number | null;
  comment_text?: string | null;
  tags?: string[];
};

type RemoteNote = { uuid: string; content: string };

/** "neodb.social" or "https://neodb.social/" → "https://neodb.social". */
export const normalizeNeoDBServer = (input: string): string => {
  const trimmed = input.trim();
  if (!trimmed) return '';
  try {
    return new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`).origin;
  } catch {
    return '';
  }
};

// NeoDB indexes ISBN-13 only; an ISBN-10 search finds nothing.
const toIsbn13 = (isbn: string) => {
  const digits = isbn.replace(/[-\s]/g, '').toUpperCase();
  if (!/^\d{9}[\dX]$/.test(digits)) return digits;
  const core = `978${digits.slice(0, 9)}`;
  const sum = [...core].reduce((acc, d, i) => acc + Number(d) * (i % 2 ? 3 : 1), 0);
  return `${core}${(10 - (sum % 10)) % 10}`;
};

const looksLikeIsbn = (query: string) => /^(\d{9}[\dX]|\d{13})$/i.test(query.replace(/[-\s]/g, ''));

const normalizeTitle = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

const nameWords = (name: string) =>
  name
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

// Whether `name` is a whole run of the book's author words: "Mary Shelley" is in
// "Percy Shelley, Mary Shelley" and "J.R.R. Tolkien" in "JRR Tolkien", but
// "Ann" is not in "Joanne Smith".
const hasAuthor = (bookAuthorWords: string[], name: string) => {
  const target = nameWords(name).join('');
  if (!target) return false;
  for (let start = 0; start < bookAuthorWords.length; start++) {
    let run = '';
    for (let end = start; end < bookAuthorWords.length && run.length < target.length; end++) {
      run += bookAuthorWords[end];
      if (run === target) return true;
    }
  }
  return false;
};

const toCandidate = (item: CatalogItem): NeoDBBookCandidate => ({
  uuid: item.uuid,
  title: item.title,
  author: (item.author ?? []).join(', '),
  edition: [item.publisher?.[0], item.pub_year].filter(Boolean).join(' · '),
  coverUrl: item.cover_image_url || null,
  isbn: item.isbn || null,
});

// A highlight goes to NeoDB as a note quoting the passage, followed by the
// reader's own note.
const noteContent = (note: BookNote) => {
  const quote = note
    .text!.trim()
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n');
  const thought = note.note?.trim();
  return thought ? `${quote}\n\n${thought}` : quote;
};

const sameContent = (a: string, b: string) =>
  a.replace(/\r\n/g, '\n').trim() === b.replace(/\r\n/g, '\n').trim();

const readJson = async (res: Response): Promise<Record<string, unknown> | null> => {
  try {
    return (await res.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
};

export class NeoDBClient {
  private server: string;
  private accessToken: string;
  private fetchFn: FetchFn;
  private visibility: Promise<number> | null = null;

  constructor(
    settings: Pick<NeoDBSettings, 'server' | 'accessToken'>,
    fetchFn: FetchFn = platformFetch,
  ) {
    this.server = settings.server;
    this.accessToken = settings.accessToken;
    this.fetchFn = fetchFn;
  }

  private fetchApi(path: string, method = 'GET', body?: unknown) {
    return this.fetchFn(`${this.server}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.accessToken}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  private async check(res: Response) {
    if (res.status === 401) throw new NeoDBAuthError(_('NeoDB rejected the access token'));
    const data = await readJson(res);
    if (!res.ok) {
      const message = typeof data?.['message'] === 'string' ? `: ${data['message']}` : '';
      throw new Error(`NeoDB API error (HTTP ${res.status})${message}`);
    }
    return data;
  }

  private async request<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
    return (await this.check(await this.fetchApi(path, method, body))) as T;
  }

  /** The signed-in account; throws when the token no longer works. */
  async getMe(): Promise<{ username: string }> {
    const me = await this.request<{ username: string }>('/api/me');
    return { username: me.username };
  }

  // Marks and notes are posts on the user's timeline, so they go out with the
  // visibility the user picked for posts in their NeoDB preferences.
  private defaultVisibility() {
    this.visibility ??= this.request<{ default_visibility: number }>('/api/me/preference').then(
      (p) => p.default_visibility,
    );
    return this.visibility;
  }

  private async search(query: string): Promise<CatalogItem[]> {
    const params = new URLSearchParams({ query, category: 'book' });
    const data = await this.request<{ data: CatalogItem[] }>(`/api/catalog/search?${params}`);
    return data.data.filter((item) => item.category === 'book');
  }

  // A link from NeoDB itself or from a site it imports from (Goodreads, Google
  // Books, Open Library, Douban…), for a book its search does not surface.
  private async fetchByUrl(url: string): Promise<CatalogItem[]> {
    const res = await this.fetchApi(`/api/catalog/fetch?${new URLSearchParams({ url })}`);
    if (res.status === 202) {
      throw new Error(_('NeoDB is still importing this book. Try again in a minute.'));
    }
    if (res.status === 422) throw new Error(_('NeoDB can’t import books from this site.'));
    const item = (await this.check(res)) as CatalogItem;
    return item.category === 'book' ? [item] : [];
  }

  /** Search by title, author or ISBN, or resolve a pasted link. */
  async searchBooks(query: string): Promise<NeoDBBookCandidate[]> {
    const trimmed = query.trim();
    if (!trimmed) return [];
    if (/^https?:\/\//i.test(trimmed)) return (await this.fetchByUrl(trimmed)).map(toCandidate);
    const text = looksLikeIsbn(trimmed) ? toIsbn13(trimmed) : trimmed;
    return (await this.search(text)).map(toCandidate);
  }

  // An ISBN the server confirms is taken as is. Otherwise the title and an
  // author have to match: a wrong match would post the reader's notes on
  // someone else's book, so an entry with no author is left to Link Book.
  private async resolveLink(book: Book, config: BookConfig): Promise<NeoDBBookLink> {
    if (config.neodb?.server === this.server) return config.neodb;
    const toLink = (item: CatalogItem) => ({
      server: this.server,
      uuid: item.uuid,
      title: item.title,
    });

    const isbn = book.metadata?.isbn;
    if (isbn) {
      const target = toIsbn13(isbn);
      const hit = (await this.search(target)).find((i) => i.isbn && toIsbn13(i.isbn) === target);
      if (hit) return toLink(hit);
    }

    const title = normalizeTitle(book.title);
    const authorWords = nameWords(book.author ?? '');
    const queries = new Set([`${book.title} ${book.author ?? ''}`.trim(), book.title]);
    for (const query of queries) {
      const hit = (await this.search(query)).find(
        (item) =>
          normalizeTitle(item.title) === title &&
          !!item.author?.some((name) => hasAuthor(authorWords, name)),
      );
      if (hit) return toLink(hit);
    }
    throw new NeoDBUnmatchedError(
      _('Unable to find this book on NeoDB. Use Link Book to choose it.'),
    );
  }

  private async getMark(uuid: string): Promise<Mark | null> {
    const res = await this.fetchApi(`/api/me/shelf/item/${encodeURIComponent(uuid)}`);
    if (res.status === 404) return null;
    return (await this.check(res)) as Mark;
  }

  // NeoDB replaces a mark wholesale: a write without the rating, comment and
  // tags clears them, so an existing mark's are sent back unchanged.
  private async saveMark(uuid: string, shelf: Mark['shelf_type'], existing: Mark | null) {
    const body = existing
      ? {
          shelf_type: shelf,
          visibility: existing.visibility ?? (await this.defaultVisibility()),
          rating_grade: existing.rating_grade ?? 0,
          comment_text: existing.comment_text ?? '',
          tags: existing.tags ?? [],
        }
      : { shelf_type: shelf, visibility: await this.defaultVisibility() };
    await this.request(`/api/me/shelf/item/${encodeURIComponent(uuid)}`, 'POST', body);
  }

  /**
   * Puts the book on the Reading shelf (Finished at the end) and sends the
   * percentage read. Returns the NeoDB book it went to, so the caller can
   * remember the match. A book the user put on Finished or Dropped stays there.
   */
  async pushProgress(book: Book, config: BookConfig): Promise<NeoDBBookLink> {
    const link = await this.resolveLink(book, config);
    const mark = await this.getMark(link.uuid);

    const [current = 0, total = 0] = config.progress ?? book.progress ?? [];
    const percent = total > 0 ? Math.floor(Math.min(Math.max(current / total, 0), 1) * 100) : null;
    const shelf = percent === 100 ? 'complete' : 'progress';
    if (
      !mark ||
      mark.shelf_type === 'wishlist' ||
      (mark.shelf_type === 'progress' && shelf === 'complete')
    ) {
      await this.saveMark(link.uuid, shelf, mark);
    }
    if (percent !== null) {
      // Progress is not a post: setting it doesn't touch the timeline.
      await this.request(`/api/me/shelf/item/${encodeURIComponent(link.uuid)}/progress`, 'POST', {
        type: 'percentage',
        value: String(percent),
      });
    }
    return link;
  }

  private async listNotes(uuid: string): Promise<RemoteNote[]> {
    const notes: RemoteNote[] = [];
    for (let page = 1; ; page++) {
      const data = await this.request<{ data: RemoteNote[]; pages: number }>(
        `/api/me/note/item/${encodeURIComponent(uuid)}/?page=${page}`,
      );
      notes.push(...data.data);
      if (page >= data.pages) return notes;
    }
  }

  private async postNote(uuid: string, content: string) {
    const note = await this.request<RemoteNote>(
      `/api/me/note/item/${encodeURIComponent(uuid)}/`,
      'POST',
      { title: '', content, visibility: await this.defaultVisibility() },
    );
    return note.uuid;
  }

  private deleteNote(noteUuid: string) {
    return this.request(`/api/me/note/${encodeURIComponent(noteUuid)}`, 'DELETE');
  }

  /**
   * Mirrors the book's highlights and their notes to NeoDB notes: new ones are
   * posted, changed ones replaced and deleted ones removed. Only notes this
   * sync posted, kept by uuid in the link, are ever replaced or removed: a
   * note written on NeoDB or by another app stays, whatever it quotes.
   */
  async syncNotes(book: Book, config: BookConfig): Promise<NeoDBNotesResult> {
    const link = await this.resolveLink(book, config);
    const remote = new Map((await this.listNotes(link.uuid)).map((note) => [note.uuid, note]));
    const posted: Record<string, string> = { ...link.notes };
    const taken = new Set(Object.values(posted));
    const result = { posted: 0, updated: 0, deleted: 0 };

    const highlights = (config.booknotes ?? []).filter(
      (note) => (note.type === 'annotation' || note.type === 'excerpt') && note.text?.trim(),
    );
    // A request failing partway still returns the notes posted before it, so
    // the next sync can replace or remove them.
    let failure: unknown;
    try {
      for (const note of highlights) {
        const mine = posted[note.id] ? remote.get(posted[note.id]!) : undefined;
        if (note.deletedAt) {
          if (mine) {
            await this.deleteNote(mine.uuid);
            result.deleted++;
          }
          delete posted[note.id];
          continue;
        }
        const content = noteContent(note);
        if (mine && sameContent(mine.content, content)) continue;
        // Another device posted it, or this edit of it: the record of which
        // note is whose stays on each device.
        const twin = [...remote.values()].find(
          (r) => !taken.has(r.uuid) && sameContent(r.content, content),
        );
        if (twin) {
          if (mine) {
            await this.deleteNote(mine.uuid);
            result.updated++;
          }
          posted[note.id] = twin.uuid;
          taken.add(twin.uuid);
          continue;
        }
        // The web app can't send PUT (NeoDB's CORS allows GET, POST and DELETE),
        // so a changed note is replaced on every platform alike.
        if (mine) await this.deleteNote(mine.uuid);
        posted[note.id] = await this.postNote(link.uuid, content);
        taken.add(posted[note.id]!);
        if (mine) result.updated++;
        else result.posted++;
      }
    } catch (error) {
      failure = error;
    }
    return { link: { ...link, notes: posted }, ...result, failure };
  }
}
