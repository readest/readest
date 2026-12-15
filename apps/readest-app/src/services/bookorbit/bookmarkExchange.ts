import type { BookNote } from '@/types/book';
import type { ChapterResolver, IdentityResolver, PositionResolver } from './annotationExchange';
import { bookOrbitKey, bookOrbitNoteId, formatKoDatetime, normalizeKoChapter } from './noteMapping';
import type {
  BookmarkAckApplied,
  BookmarkAckBook,
  BookmarkExchangeBookRequest,
  BookmarkExchangeBookResult,
  KoBookmark,
} from './types';

export interface BuiltBookmarkExchange {
  request: BookmarkExchangeBookRequest;
  keyToNote: Map<string, BookNote>;
}

const MAX_CHANGES_PER_REQUEST = 50;
/** BookOrbit validates the bookmark `note` with @MaxLength(500). */
const MAX_NOTE_LENGTH = 500;

const liveBookmarks = (notes: BookNote[]): BookNote[] =>
  notes.filter((note) => note.type === 'bookmark' && !note.deletedAt && note.xpointer0);

/**
 * BookOrbit titles a synced dogear by its note, else its chapter, else a page
 * label, so the chapter has to travel with the change. The local `text` is the
 * page context Readest shows in the notes panel — or the title the server sent
 * down — not the user's note, so it must not go as the wire note: that would
 * keep a snippet ahead of the chapter for the title. A pulled dogear is the
 * exception: if it is ever re-pushed (e.g. after a local edit), the server
 * treats a differing derived title as a device edit, so its server title is
 * echoed back when `note` is empty on initial sync.
 */
export const buildBookmarkExchangeBook = (
  hash: string,
  notes: BookNote[],
  identityOf: IdentityResolver,
  chapterForNote: ChapterResolver,
  watermark: number,
  maxChanges = MAX_CHANGES_PER_REQUEST,
  forcePushIds?: ReadonlySet<string>,
): BuiltBookmarkExchange => {
  const live = liveBookmarks(notes);
  const keys = [];
  const keyToNote = new Map<string, BookNote>();
  for (const note of live) {
    const dt = identityOf(note);
    const k = bookOrbitKey(dt, note.xpointer0!);
    keys.push({ k, dt });
    keyToNote.set(k, note);
  }
  const changes = live
    .filter(
      (note) =>
        note.createdAt > watermark ||
        note.updatedAt > watermark ||
        Boolean(forcePushIds?.has(note.id)),
    )
    .slice(0, maxChanges)
    .map((note): KoBookmark => {
      const bookmark: KoBookmark = { datetime: identityOf(note), pos: note.xpointer0! };
      const edited = note.updatedAt > note.createdAt;
      if (edited) bookmark.datetimeUpdated = formatKoDatetime(note.updatedAt);
      if (note.page != null) bookmark.pageno = note.page;
      const pulled = note.id === bookOrbitNoteId(hash, 'bookmark', note.xpointer0!);
      if (edited && note.note === '' && (!pulled || note.noteCleared)) {
        bookmark.note = '';
      } else {
        const label = pulled ? note.note || note.text : note.note;
        if (label) bookmark.note = label.slice(0, MAX_NOTE_LENGTH);
      }
      const chapter = normalizeKoChapter(chapterForNote(note));
      if (chapter) bookmark.chapter = chapter;
      return bookmark;
    });
  return { request: { hash, keys, keysComplete: true, changes }, keyToNote };
};

export interface BookmarkApplyPlan {
  upserts: BookNote[];
  deleteNoteIds: string[];
  /** Note ids from remote `toApply.add` that may revive a pre-pass local tombstone. */
  reviveNoteIds: string[];
  ack: BookmarkAckBook;
  identities: { noteId: string; datetime: string; serverId: number }[];
}

/**
 * Applies one book's bookmark exchange result. Applied acks must carry the
 * device identity (key/datetime/pos) the note was stored under — the server
 * links its row to that identity and the next keys list must match it.
 */
export const applyBookmarkResult = async (
  bookHash: string,
  result: BookmarkExchangeBookResult,
  keyToNote: Map<string, BookNote>,
  resolvePosition: PositionResolver,
  now: number,
): Promise<BookmarkApplyPlan> => {
  const upserts: BookNote[] = [];
  const deleteNoteIds: string[] = [];
  const reviveNoteIds: string[] = [];
  const applied: BookmarkAckApplied[] = [];
  const identities: BookmarkApplyPlan['identities'] = [];

  for (const add of result.toApply.add) {
    const resolved = await resolvePosition(add.pos, null, add.title || null);
    if (!resolved) {
      applied.push({ serverId: add.serverId, status: 'failed' });
      continue;
    }
    const id = bookOrbitNoteId(bookHash, 'bookmark', add.pos);
    const identityDatetime = formatKoDatetime(now);
    upserts.push({
      id,
      type: 'bookmark',
      cfi: resolved.cfi,
      xpointer0: add.pos,
      text: add.title,
      note: '',
      page: resolved.page ?? add.pageno ?? undefined,
      createdAt: now,
      updatedAt: now,
      deletedAt: undefined,
    });
    reviveNoteIds.push(id);
    applied.push({
      serverId: add.serverId,
      status: 'applied',
      key: bookOrbitKey(identityDatetime, add.pos),
      datetime: identityDatetime,
      pos: add.pos,
    });
    identities.push({ noteId: id, datetime: identityDatetime, serverId: add.serverId });
  }

  const deleted = result.toApply.delete.map((entry) => {
    const local = keyToNote.get(entry.key);
    if (local) deleteNoteIds.push(local.id);
    return { serverId: entry.serverId, status: 'applied' as const };
  });

  return {
    upserts,
    deleteNoteIds,
    reviveNoteIds,
    ack: { hash: result.hash, applied, deleted },
    identities,
  };
};
