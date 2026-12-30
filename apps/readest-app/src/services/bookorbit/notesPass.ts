import type { BookNote, ReadingStatus } from '@/types/book';
import type { BookOrbitSettings } from '@/types/settings';
import { latestChangeAt } from '@/utils/booknoteStamp';
import {
  type AnnotationApplyPlan,
  applyAnnotationResult,
  buildAnnotationExchangeBook,
  type ChapterResolver,
  type NoteIdResolver,
  type PositionResolver,
} from './annotationExchange';
import { applyBookmarkResult, buildBookmarkExchangeBook } from './bookmarkExchange';
import type { BookOrbitClient } from './BookOrbitClient';
import type { BookOrbitNoteIdentity, BookOrbitWatermarkKind } from './BookOrbitSyncStore';
import {
  bookOrbitKey,
  bookOrbitNoteId,
  formatKoDate,
  formatKoDatetime,
  readingStatusToBookOrbit,
  shortenKoAnnotation,
} from './noteMapping';
import type { ExchangeKey, KoAnnotation, KoBookmark } from './types';

const MAX_CHANGES_PER_REQUEST = 50;
const MAX_EMPTY_PAGES = 10;

export interface NotesSyncStore {
  getIdentities(
    bookHash: string,
    replacedHashes?: string[],
  ): Promise<Map<string, BookOrbitNoteIdentity>>;
  setIdentity(bookHash: string, noteId: string, identity: BookOrbitNoteIdentity): Promise<void>;
  getWatermark(bookHash: string, kind: BookOrbitWatermarkKind): Promise<number>;
  setWatermark(bookHash: string, kind: BookOrbitWatermarkKind, value: number): Promise<void>;
  flush(): Promise<void>;
}

export interface NotesPassBook {
  hash: string;
  /** The versions of the book this one replaced, see BookConfig. */
  replacedHashes?: string[];
  title: string;
  author?: string;
  readingStatus?: ReadingStatus;
  readingStatusUpdatedAt?: number;
}

/** Notes that went each way in one pass. */
export interface NotesPassCounts {
  pushed: number;
  pulled: number;
  /** The server doesn't have this book. */
  unmatched?: boolean;
}

export interface NotesPassDeps {
  client: Pick<
    BookOrbitClient,
    | 'getVersion'
    | 'matchCheck'
    | 'exchangeAnnotations'
    | 'ackAnnotations'
    | 'exchangeBookmarks'
    | 'ackBookmarks'
    | 'uploadBookStates'
  >;
  store: NotesSyncStore;
  book: NotesPassBook;
  /** Current booknotes of the book, tombstones included. */
  getNotes: () => BookNote[];
  /**
   * Merge pulled/edited notes by id, tombstone the listed note ids, and save
   * them. The pass acks only after it resolves: BookOrbit deletes an acked note
   * that a later key list leaves out.
   */
  mergeNotes: (upserts: BookNote[], deleteNoteIds: string[]) => Promise<void>;
  resolvePosition: PositionResolver;
  /** Fill xpointer0/1 from cfi for the given notes (returns the enriched notes). */
  populateXPointers: (notes: BookNote[]) => Promise<BookNote[]>;
  /**
   * Chapter label of a note from the book's TOC, or null. BookOrbit files an
   * annotation under the chapter that arrives with it, so this has to be
   * stamped on the wire — the local note model does not carry it.
   */
  chapterForNote: ChapterResolver;
  /** Exchange highlights and bookmarks; off still match-checks the book. */
  syncNotes: boolean;
  syncBookStates: boolean;
  now: () => number;
  /** One-time hint that the book is not matched on the BookOrbit server. */
  onUnmatched: () => void;
}

const chunkChanges = <T>(changes: T[]): T[][] => {
  const chunks: T[][] = [];
  for (let i = 0; i < changes.length; i += MAX_CHANGES_PER_REQUEST) {
    chunks.push(changes.slice(i, i + MAX_CHANGES_PER_REQUEST));
  }
  if (chunks.length === 0) chunks.push([]);
  return chunks;
};

/**
 * Whether another page can bring anything new. What this device couldn't take
 * is offered again on every page, so a page of nothing else would come back
 * forever (#9372). An empty page is the server still converting positions.
 */
const watchPages = () => {
  const offered = new Set<string>();
  let emptyPages = 0;
  return (toApply: Record<string, { serverId: number; version?: number }[]>): boolean => {
    const known = offered.size;
    let isEmpty = true;
    for (const [kind, entries] of Object.entries(toApply)) {
      for (const { serverId, version } of entries) {
        isEmpty = false;
        offered.add(`${kind}:${serverId}:${version}`);
      }
    }
    emptyPages = isEmpty ? emptyPages + 1 : 0;
    return isEmpty ? emptyPages < MAX_EMPTY_PAGES : offered.size > known;
  };
};

interface ExchangePhase<TChange> {
  kind: BookOrbitWatermarkKind;
  keys: ExchangeKey[];
  changes: TChange[];
  /**
   * Resolves to whether to ask for more, or why the server took nothing.
   * Until `allSent` its answer is left alone: it offers the notes still to be
   * sent as new ones. What isn't acked is offered again.
   */
  exchange: (
    request: {
      hash: string;
      keys: ExchangeKey[];
      keysComplete: boolean;
      changes: TChange[];
    },
    allSent: boolean,
  ) => Promise<{ more: boolean } | 'unmatched' | 'left-out'>;
}

/** Annotation exchange (+ack), then bookmark exchange when the server supports it. */
const exchangeNotes = async (deps: NotesPassDeps, counts: NotesPassCounts): Promise<void> => {
  const { client, store } = deps;
  const { hash, replacedHashes = [] } = deps.book;

  // Notes created in Readest carry only a CFI until a sync path needs the
  // KOReader position; fill the cache before building keys. The enriched
  // notes are overlaid locally so this pass doesn't depend on the merge
  // having landed in the store yet.
  // A drawing or a form answer never gets one: the KOReader plugin would
  // import it as a highlight (see useNotesSync).
  const needsPointers = deps
    .getNotes()
    .filter(
      (note) =>
        note.type !== 'ink' &&
        note.type !== 'form' &&
        !note.deletedAt &&
        note.cfi &&
        !note.xpointer0,
    );
  const gainedById = new Map<string, BookNote>();
  if (needsPointers.length > 0) {
    const enriched = await deps.populateXPointers(needsPointers);
    // The pointers go on the note as it is now, so an edit or delete made
    // while they were filled is kept.
    const stored = new Map(deps.getNotes().map((note) => [note.id, note]));
    const gained = enriched.flatMap((note) => {
      const latest = stored.get(note.id);
      if (!note.xpointer0 || !latest || latest.deletedAt || latest.cfi !== note.cfi) return [];
      const { xpointer0, xpointer1 } = note;
      return [
        { ...latest, xpointer0, xpointer1, updatedAt: Math.max(latest.updatedAt, note.updatedAt) },
      ];
    });
    if (gained.length > 0) await deps.mergeNotes(gained, []);
    for (const note of gained) gainedById.set(note.id, note);
  }
  // Each phase reads the notes right before runPhase stamps its start, with no
  // await between. A change made while the pass is out then either goes in
  // this phase or is newer than the watermark and goes in the next pass; read
  // any earlier, it would be older than the watermark and never sent (#8871).
  const currentNotes = () =>
    deps.getNotes().map((note) => (note.xpointer0 ? note : (gainedById.get(note.id) ?? note)));

  // Tells what the reader changed during a phase from what the phase pulled.
  // Called where the phase reads the notes, with no await between. It keeps
  // times, not notes: the reader edits some notes in place.
  const watchLocalNotes = () => {
    const seen = new Map(deps.getNotes().map((note) => [note.id, latestChangeAt(note)]));
    const changeAt = (noteId: string) => {
      const note = deps.getNotes().find((entry) => entry.id === noteId);
      return note && latestChangeAt(note);
    };
    return {
      changedHere: (noteId: string) => seen.has(noteId) && changeAt(noteId) !== seen.get(noteId),
      merge: async (upserts: BookNote[], deleteNoteIds: string[]) => {
        if (upserts.length === 0 && deleteNoteIds.length === 0) return;
        const saved = deps.mergeNotes(upserts, deleteNoteIds);
        // Before the save is waited for, while only the merge has touched them.
        for (const id of [...upserts.map((note) => note.id), ...deleteNoteIds]) {
          const at = changeAt(id);
          if (at !== undefined) seen.set(id, at);
        }
        await saved;
        counts.pulled += upserts.length + deleteNoteIds.length;
      },
    };
  };

  // The notes of a version this one replaced keep the ids they were pulled
  // under, which came from the hash of that version.
  const noteIdOf: NoteIdResolver = (...position) => {
    const ids = [hash, ...replacedHashes].map((version) => bookOrbitNoteId(version, ...position));
    const known = deps.getNotes().filter((note) => ids.includes(note.id));
    return (known.find((note) => !note.deletedAt) ?? known[0])?.id ?? ids[0]!;
  };

  const identities = await store.getIdentities(hash, replacedHashes);
  const identityOf = (note: BookNote): string =>
    identities.get(note.id)?.datetime ?? formatKoDatetime(note.createdAt);

  // A later page of the phase can edit or delete what an earlier one added.
  const rememberAdds = async (
    adds: AnnotationApplyPlan['identities'],
    keyToNote: Map<string, BookNote>,
  ) => {
    for (const { noteId, datetime, serverId } of adds) {
      await store.setIdentity(hash, noteId, { datetime, serverId });
      identities.set(noteId, { datetime, serverId });
      const note = deps.getNotes().find((entry) => entry.id === noteId);
      if (note?.xpointer0) keyToNote.set(bookOrbitKey(datetime, note.xpointer0), note);
    }
  };

  const runPhase = async <TChange extends KoAnnotation | KoBookmark>(
    phase: ExchangePhase<TChange>,
  ): Promise<void> => {
    const passStart = deps.now();
    const chunks = chunkChanges(phase.changes);
    let more = false;
    try {
      for (let i = 0; i < chunks.length || more; i++) {
        const changes = chunks[i] ?? [];
        const outcome = await phase.exchange(
          { hash, keys: i === 0 ? phase.keys : [], keysComplete: i === 0, changes },
          i >= chunks.length - 1,
        );
        if (outcome === 'unmatched') {
          deps.onUnmatched();
          counts.unmatched = true;
          return;
        }
        // BookOrbit has the book, but this copy differs from its own and it
        // can't place the notes. They go again once it can.
        if (outcome === 'left-out') return;
        counts.pushed += changes.length;
        more = outcome.more;
      }
      await store.setWatermark(hash, phase.kind, passStart);
    } finally {
      // However the phase ended: BookOrbit knows the notes that earlier pages
      // added by these identities.
      await store.flush();
    }
  };

  const capabilities = await client
    .getVersion()
    .then((version) => version.capabilities)
    .catch(() => null);

  // Annotations.
  {
    const watermark = await store.getWatermark(hash, 'annotations');
    const local = watchLocalNotes();
    const bringsMore = watchPages();
    const { request, keyToNote } = buildAnnotationExchangeBook(
      hash,
      currentNotes(),
      identityOf,
      deps.chapterForNote,
      watermark,
      Number.MAX_SAFE_INTEGER,
    );
    let changes = request.changes;
    if (!capabilities?.includes('annotationExchangeLongText')) {
      changes = changes.map(shortenKoAnnotation);
      // Shortened for a server that takes it in full, the text would be lost
      // there and on the other devices.
      if (!capabilities && changes.some((change, i) => change !== request.changes[i])) {
        throw new Error('BookOrbit did not say whether it takes long notes');
      }
    }
    await runPhase<KoAnnotation>({
      kind: 'annotations',
      keys: request.keys,
      changes,
      exchange: async (chunkRequest, allSent) => {
        const response = await client.exchangeAnnotations([chunkRequest]);
        if (response.unmatched.includes(hash)) return 'unmatched';
        const result = response.results.find((entry) => entry.hash === hash);
        if (!result) return 'left-out';
        if (!allSent) return { more: true };
        const plan = await applyAnnotationResult(
          hash,
          result,
          keyToNote,
          deps.resolvePosition,
          deps.now(),
          local.changedHere,
          noteIdOf,
        );
        await local.merge(plan.upserts, plan.deleteNoteIds);
        if (plan.ack.applied.length > 0 || plan.ack.deleted.length > 0) {
          await client.ackAnnotations([plan.ack]);
        }
        await rememberAdds(plan.identities, keyToNote);
        return { more: result.more && bringsMore(result.toApply) };
      },
    });
  }

  // Bookmarks, only against servers that advertise the capability.
  if (capabilities?.includes('bookmarkSync')) {
    const watermark = await store.getWatermark(hash, 'bookmarks');
    const local = watchLocalNotes();
    const bringsMore = watchPages();
    const { request, keyToNote } = buildBookmarkExchangeBook(
      hash,
      currentNotes(),
      identityOf,
      deps.chapterForNote,
      watermark,
      Number.MAX_SAFE_INTEGER,
      replacedHashes,
    );
    await runPhase<KoBookmark>({
      kind: 'bookmarks',
      keys: request.keys,
      changes: request.changes,
      exchange: async (chunkRequest, allSent) => {
        const response = await client.exchangeBookmarks([chunkRequest]);
        if (response.unmatched.includes(hash)) return 'unmatched';
        const result = response.results.find((entry) => entry.hash === hash);
        if (!result) return 'left-out';
        if (!allSent) return { more: true };
        const plan = await applyBookmarkResult(
          hash,
          result,
          keyToNote,
          deps.resolvePosition,
          deps.now(),
          local.changedHere,
          noteIdOf,
        );
        await local.merge(plan.upserts, plan.deleteNoteIds);
        if (plan.ack.applied.length > 0 || plan.ack.deleted.length > 0) {
          await client.ackBookmarks([plan.ack]);
        }
        await rememberAdds(plan.identities, keyToNote);
        return { more: result.more && bringsMore(result.toApply) };
      },
    });
  }
};

/** Whether the reader should run the pass: connected, with any sync option on. */
export const isBookOrbitPassEnabled = (bookorbit: BookOrbitSettings): boolean =>
  bookorbit.enabled &&
  !!bookorbit.serverUrl &&
  !!bookorbit.username &&
  !!bookorbit.userkey &&
  (bookorbit.syncProgress ||
    bookorbit.syncNotes ||
    bookorbit.syncStats ||
    bookorbit.syncBookStates);

/**
 * One sync pass for the open book against a BookOrbit server: match-check,
 * then the note exchange and book-state push the user enabled. The
 * match-check runs whenever any BookOrbit sync is on: it is what lists an
 * unmatched book in BookOrbit for manual linking, without which progress and
 * stats are silently rejected. Watermarks only advance after a phase
 * completes, so a failed pass repeats its changes next time.
 */
export const runBookOrbitNotesPass = async (
  deps: NotesPassDeps,
  counts: NotesPassCounts = { pushed: 0, pulled: 0 },
): Promise<NotesPassCounts> => {
  const { client, book } = deps;
  const hash = book.hash;

  // Same shape the BookOrbit koplugin sends for the open document: `source`
  // is what gets the book listed under "Unmatched KOReader Books" so the user
  // can link it by hand, and `lastOpen` labels that entry.
  const matchResult = await client.matchCheck([
    {
      hash,
      title: book.title,
      authors: book.author,
      lastOpen: Math.floor(deps.now() / 1000),
      source: 'current_file',
    },
  ]);
  if (!matchResult.matches.some((match) => match.hash === hash)) {
    deps.onUnmatched();
    counts.unmatched = true;
    return counts;
  }

  if (deps.syncNotes) await exchangeNotes(deps, counts);

  if (deps.syncBookStates) {
    const status = readingStatusToBookOrbit(book.readingStatus);
    // BookOrbit keeps the status with the later date. One without a time isn't
    // known to be newer than the server's, so it isn't sent.
    if (status && book.readingStatusUpdatedAt) {
      try {
        await client.uploadBookStates([
          {
            hash,
            status,
            statusModified: formatKoDate(book.readingStatusUpdatedAt),
          },
        ]);
      } catch (error) {
        console.warn('[BookOrbit] book-states push failed', error);
      }
    }
  }
  return counts;
};
