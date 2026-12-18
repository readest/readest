import { NOTEBOOK_ID } from '@/app/reader/utils/notebookDocument';
import type { BookNote, ReadingStatus } from '@/types/book';
import { resolveGrimmoryBook } from './bookMatch';
import { GrimmoryRequestError, type GrimmoryClient } from './GrimmoryClient';
import type { GrimmoryBookMatch, GrimmorySyncStore } from './GrimmorySyncStore';
import {
  GRIMMORY_NOTEBOOK_TITLE,
  annotationCreateBody,
  annotationToRemoteNote,
  annotationUpdateBody,
  bookNoteV2ToRemoteNote,
  bookmarkCreateBody,
  bookmarkToRemoteNote,
  bookmarkUpdateBody,
  excerptCreateBody,
  planNotebookSync,
  planNotesSync,
  type GrimmoryNoteKind,
  type GrimmoryNoteLink,
  type HighlightPalette,
  type RemoteNote,
} from './notesSync';
import type { GrimmoryReadStatus } from './types';

const READ_STATUS: Record<ReadingStatus, GrimmoryReadStatus> = {
  unread: 'UNREAD',
  reading: 'READING',
  finished: 'READ',
  abandoned: 'PAUSED',
};

/** Notes that went each way in one pass. */
export interface GrimmoryPassCounts {
  pushed: number;
  pulled: number;
  /** The server doesn't have this book. */
  unmatched?: boolean;
}

export interface GrimmoryPassDeps {
  client: Pick<
    GrimmoryClient,
    | 'listBooks'
    | 'readContent'
    | 'contentLength'
    | 'getAnnotations'
    | 'createAnnotation'
    | 'updateAnnotation'
    | 'deleteAnnotation'
    | 'getBookmarks'
    | 'createBookmark'
    | 'updateBookmark'
    | 'deleteBookmark'
    | 'getBookNotes'
    | 'saveBookNote'
    | 'deleteBookNote'
    | 'getBookNotesV2'
    | 'createBookNoteV2'
    | 'deleteBookNoteV2'
    | 'updateReadStatus'
  >;
  store: Pick<GrimmorySyncStore, 'getBook' | 'setBook' | 'deleteBook' | 'getLinks' | 'setLinks'>;
  account: string;
  book: {
    hash: string;
    fileSize?: number;
    titles?: (string | undefined)[];
    readingStatus?: ReadingStatus;
    readingStatusUpdatedAt?: number;
  };
  /** Highlights, bookmarks and excerpts sync for reflowable books only; CFIs of a PDF differ. */
  syncNotes: boolean;
  /** The Notebook document has no position, so it syncs for every book. */
  syncNotebook: boolean;
  syncBookStates: boolean;
  /** Where a Notebook brought in from the server is anchored. */
  notebookCfi: string | null;
  /** Every note of the book, tombstones included. */
  getNotes: () => BookNote[];
  /** Merge notes by id and tombstone the listed ids. */
  mergeNotes: (upserts: BookNote[], deleteNoteIds: string[]) => void;
  chapterForNote: (note: BookNote) => string | undefined;
  palette: HighlightPalette;
  now: () => number;
  newId: () => string;
  onUnmatched: () => void;
}

const isStatus = (error: unknown, status: number) =>
  error instanceof GrimmoryRequestError && error.status === status;

/** The server calls for one kind of note. */
interface KindApi {
  list: () => Promise<RemoteNote[]>;
  /** Returns the server id. */
  create: (note: BookNote) => Promise<number>;
  /** None for excerpts: their note is written only in Grimmory. */
  update?: (serverId: number, note: BookNote) => Promise<unknown>;
  remove: (serverId: number) => Promise<void>;
}

const isRemoteNote = (note: RemoteNote | null): note is RemoteNote => !!note;

const kindApi = (deps: GrimmoryPassDeps, bookId: number, kind: GrimmoryNoteKind): KindApi => {
  const { client, palette } = deps;
  switch (kind) {
    case 'annotation':
      return {
        list: async () =>
          (await client.getAnnotations(bookId)).map((a) => annotationToRemoteNote(a, palette)),
        create: async (note) =>
          (
            await client.createAnnotation(
              annotationCreateBody(bookId, note, palette, deps.chapterForNote(note)),
            )
          ).id,
        update: (serverId, note) =>
          client.updateAnnotation(serverId, annotationUpdateBody(note, palette)),
        remove: (serverId) => client.deleteAnnotation(serverId),
      };
    case 'bookmark':
      return {
        list: async () =>
          (await client.getBookmarks(bookId)).map(bookmarkToRemoteNote).filter(isRemoteNote),
        create: async (note) => {
          const created = await client.createBookmark(bookmarkCreateBody(bookId, note));
          // A new bookmark takes no notes, so they follow in an update.
          if (note.note) await client.updateBookmark(created.id, bookmarkUpdateBody(note));
          return created.id;
        },
        update: (serverId, note) => client.updateBookmark(serverId, bookmarkUpdateBody(note)),
        remove: (serverId) => client.deleteBookmark(serverId),
      };
    case 'excerpt':
      return {
        list: async () =>
          (await client.getBookNotesV2(bookId)).map(bookNoteV2ToRemoteNote).filter(isRemoteNote),
        create: async (note) =>
          (
            await client.createBookNoteV2(
              excerptCreateBody(bookId, note, deps.chapterForNote(note)),
            )
          ).id,
        remove: (serverId) => client.deleteBookNoteV2(serverId),
      };
  }
};

const syncKind = async (
  deps: GrimmoryPassDeps,
  match: GrimmoryBookMatch,
  kind: GrimmoryNoteKind,
  counts: GrimmoryPassCounts,
): Promise<void> => {
  const { store, account, palette } = deps;
  const { hash } = deps.book;
  const api = kindApi(deps, match.bookId, kind);
  const remote = await api.list();
  const links = (await store.getLinks(account, hash)).filter((link) => link.kind === kind);
  const plan = planNotesSync({
    kind,
    notes: deps.getNotes(),
    remote,
    links,
    palette,
    now: deps.now(),
    newId: deps.newId,
  });

  if (plan.upsertLocal.length > 0 || plan.deleteLocal.length > 0) {
    deps.mergeNotes(plan.upsertLocal, plan.deleteLocal);
    counts.pulled += plan.upsertLocal.length + plan.deleteLocal.length;
  }

  // An edit stays marked as unsent (localUpdatedAt 0) until the server takes
  // it, so a pass that stops early sends it next time instead of letting the
  // server copy overwrite it.
  const pending = new Set(plan.updateRemote.map(({ note }) => note.id));
  const nextLinks: GrimmoryNoteLink[] = plan.links.map((link) =>
    pending.has(link.noteId) ? { ...link, localUpdatedAt: 0 } : link,
  );
  try {
    for (const serverId of plan.deleteRemote) {
      await api.remove(serverId);
      counts.pushed++;
    }
    for (const { note, serverId } of plan.updateRemote) {
      try {
        await api.update?.(serverId, note);
        counts.pushed++;
        const link = nextLinks.find((l) => l.noteId === note.id);
        if (link) link.localUpdatedAt = note.updatedAt;
      } catch (error) {
        if (isStatus(error, 401)) throw error;
        console.warn('[Grimmory] update failed', error);
      }
    }
    for (const note of plan.createRemote) {
      try {
        const serverId = await api.create(note);
        nextLinks.push({ noteId: note.id, kind, serverId, localUpdatedAt: note.updatedAt });
        counts.pushed++;
      } catch (error) {
        if (isStatus(error, 401)) throw error;
        // 409: created at this CFI by another client meanwhile; the next pass
        // pairs the two. Anything else is retried by the next pass.
        if (!isStatus(error, 409)) console.warn('[Grimmory] create failed', error);
      }
    }
  } finally {
    await store.setLinks(account, hash, kind, nextLinks);
  }
};

const syncNotebook = async (
  deps: GrimmoryPassDeps,
  match: GrimmoryBookMatch,
  counts: GrimmoryPassCounts,
): Promise<void> => {
  const { client, store, account } = deps;
  const { hash } = deps.book;
  const link = (await store.getLinks(account, hash)).find((l) => l.kind === 'notebook');
  const remote = await client.getBookNotes(match.bookId);
  // Read the Notebook after the request, so an edit saved meanwhile counts.
  const plan = planNotebookSync({
    notes: deps.getNotes(),
    remote,
    link,
    cfi: deps.notebookCfi,
    now: deps.now(),
  });
  let nextLink = plan.link;
  if (plan.upsertLocal) {
    deps.mergeNotes([plan.upsertLocal], []);
    counts.pulled++;
  }
  if (plan.deleteRemote !== undefined) {
    await client.deleteBookNote(plan.deleteRemote);
    counts.pushed++;
  }
  if (plan.save) {
    try {
      const saved = await client.saveBookNote({
        id: plan.save.serverId,
        bookId: match.bookId,
        title: GRIMMORY_NOTEBOOK_TITLE,
        content: plan.save.content,
      });
      nextLink = {
        noteId: NOTEBOOK_ID,
        kind: 'notebook',
        serverId: saved.id,
        localUpdatedAt: plan.save.localUpdatedAt,
      };
      counts.pushed++;
    } catch (error) {
      if (isStatus(error, 401)) throw error;
      // The old link stays, so the next pass sends the edit again.
      console.warn('[Grimmory] notebook save failed', error);
      nextLink = link;
    }
  }
  await store.setLinks(account, hash, 'notebook', nextLink ? [nextLink] : []);
};

/**
 * One Grimmory pass for an open book: find it on the server, sync its
 * highlights, bookmarks, excerpts and Notebook both ways, and send its
 * reading status.
 */
export const runGrimmoryPass = async (
  deps: GrimmoryPassDeps,
  counts: GrimmoryPassCounts = { pushed: 0, pulled: 0 },
): Promise<GrimmoryPassCounts> => {
  const { client, store, account, book } = deps;
  const match = await resolveGrimmoryBook({
    client,
    store,
    account,
    hash: book.hash,
    fileSize: book.fileSize,
    titles: book.titles,
  });
  if (!match) {
    deps.onUnmatched();
    counts.unmatched = true;
    return counts;
  }

  try {
    if (deps.syncNotes) {
      await syncKind(deps, match, 'annotation', counts);
      await syncKind(deps, match, 'bookmark', counts);
      await syncKind(deps, match, 'excerpt', counts);
    }
    if (deps.syncNotebook) await syncNotebook(deps, match, counts);
    const statusAt = book.readingStatusUpdatedAt ?? 0;
    if (deps.syncBookStates && book.readingStatus && statusAt > match.statusPushedAt) {
      await client.updateReadStatus(match.bookId, READ_STATUS[book.readingStatus]);
      await store.setBook(account, book.hash, { ...match, statusPushedAt: statusAt });
    }
  } catch (error) {
    // The book was removed from Grimmory: forget it so the next pass looks again.
    if (isStatus(error, 404)) await store.deleteBook(account, book.hash);
    throw error;
  }
  return counts;
};
