import type { BookNote, ReadingStatus } from '@/types/book';
import type { BookOrbitSettings } from '@/types/settings';
import {
  applyAnnotationResult,
  buildAnnotationExchangeBook,
  type ChapterResolver,
  type PositionResolver,
} from './annotationExchange';
import { applyBookmarkResult, buildBookmarkExchangeBook } from './bookmarkExchange';
import type { BookOrbitClient } from './BookOrbitClient';
import type { BookOrbitNoteIdentity, BookOrbitWatermarkKind } from './BookOrbitSyncStore';
import {
  formatKoDate,
  formatKoDatetime,
  readingStatusToBookOrbit,
  shortenKoAnnotation,
} from './noteMapping';
import type { ExchangeKey, KoAnnotation, KoBookmark } from './types';

const MAX_CHANGES_PER_REQUEST = 50;

export interface NotesSyncStore {
  getIdentities(bookHash: string): Promise<Map<string, BookOrbitNoteIdentity>>;
  setIdentity(bookHash: string, noteId: string, identity: BookOrbitNoteIdentity): Promise<void>;
  getWatermark(bookHash: string, kind: BookOrbitWatermarkKind): Promise<number>;
  setWatermark(bookHash: string, kind: BookOrbitWatermarkKind, value: number): Promise<void>;
  flush(): Promise<void>;
}

export interface NotesPassBook {
  hash: string;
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

interface ExchangePhase<TChange> {
  kind: BookOrbitWatermarkKind;
  keys: ExchangeKey[];
  changes: TChange[];
  keyToNote: Map<string, BookNote>;
  exchange: (request: {
    hash: string;
    keys: ExchangeKey[];
    keysComplete: boolean;
    changes: TChange[];
  }) => Promise<{ more: boolean; unmatched: boolean } | null>;
}

/** Annotation exchange (+ack), then bookmark exchange when the server supports it. */
const exchangeNotes = async (deps: NotesPassDeps, counts: NotesPassCounts): Promise<void> => {
  const { client, store } = deps;
  const hash = deps.book.hash;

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

  const identities = await store.getIdentities(hash);
  const identityOf = (note: BookNote): string =>
    identities.get(note.id)?.datetime ?? formatKoDatetime(note.createdAt);

  const runPhase = async <TChange extends KoAnnotation | KoBookmark>(
    phase: ExchangePhase<TChange>,
  ): Promise<void> => {
    const passStart = deps.now();
    let unmatched = false;
    let more = false;

    const chunks = chunkChanges(phase.changes);
    for (let i = 0; i < chunks.length; i++) {
      const outcome = await phase.exchange({
        hash,
        keys: i === 0 ? phase.keys : [],
        keysComplete: i === 0,
        changes: chunks[i]!,
      });
      if (!outcome) {
        unmatched = true;
        break;
      }
      counts.pushed += chunks[i]!.length;
      more = outcome.more;
    }
    while (!unmatched && more) {
      const outcome = await phase.exchange({ hash, keys: [], keysComplete: false, changes: [] });
      if (!outcome) break;
      more = outcome.more;
    }
    if (unmatched) {
      deps.onUnmatched();
      counts.unmatched = true;
      return;
    }
    await store.setWatermark(hash, phase.kind, passStart);
    await store.flush();
  };

  const capabilities = await client
    .getVersion()
    .then((version) => version.capabilities)
    .catch(() => null);

  // Annotations.
  {
    const watermark = await store.getWatermark(hash, 'annotations');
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
      keyToNote,
      exchange: async (chunkRequest) => {
        const response = await client.exchangeAnnotations([chunkRequest]);
        if (response.unmatched.includes(hash)) return null;
        const result = response.results.find((entry) => entry.hash === hash);
        if (!result) return { more: false, unmatched: false };
        const plan = await applyAnnotationResult(
          hash,
          result,
          keyToNote,
          deps.resolvePosition,
          deps.now(),
        );
        if (plan.upserts.length > 0 || plan.deleteNoteIds.length > 0) {
          await deps.mergeNotes(plan.upserts, plan.deleteNoteIds);
          counts.pulled += plan.upserts.length + plan.deleteNoteIds.length;
        }
        if (plan.ack.applied.length > 0 || plan.ack.deleted.length > 0) {
          await client.ackAnnotations([plan.ack]);
        }
        for (const identity of plan.identities) {
          await store.setIdentity(hash, identity.noteId, {
            datetime: identity.datetime,
            serverId: identity.serverId,
          });
          identities.set(identity.noteId, {
            datetime: identity.datetime,
            serverId: identity.serverId,
          });
        }
        return { more: result.more, unmatched: false };
      },
    });
  }

  // Bookmarks, only against servers that advertise the capability.
  if (capabilities?.includes('bookmarkSync')) {
    const watermark = await store.getWatermark(hash, 'bookmarks');
    const { request, keyToNote } = buildBookmarkExchangeBook(
      hash,
      currentNotes(),
      identityOf,
      deps.chapterForNote,
      watermark,
      Number.MAX_SAFE_INTEGER,
    );
    await runPhase<KoBookmark>({
      kind: 'bookmarks',
      keys: request.keys,
      changes: request.changes,
      keyToNote,
      exchange: async (chunkRequest) => {
        const response = await client.exchangeBookmarks([chunkRequest]);
        if (response.unmatched.includes(hash)) return null;
        const result = response.results.find((entry) => entry.hash === hash);
        if (!result) return { more: false, unmatched: false };
        const plan = await applyBookmarkResult(
          hash,
          result,
          keyToNote,
          deps.resolvePosition,
          deps.now(),
        );
        if (plan.upserts.length > 0 || plan.deleteNoteIds.length > 0) {
          await deps.mergeNotes(plan.upserts, plan.deleteNoteIds);
          counts.pulled += plan.upserts.length + plan.deleteNoteIds.length;
        }
        if (plan.ack.applied.length > 0 || plan.ack.deleted.length > 0) {
          await client.ackBookmarks([plan.ack]);
        }
        for (const identity of plan.identities) {
          await store.setIdentity(hash, identity.noteId, {
            datetime: identity.datetime,
            serverId: identity.serverId,
          });
          identities.set(identity.noteId, {
            datetime: identity.datetime,
            serverId: identity.serverId,
          });
        }
        return { more: result.more, unmatched: false };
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
    if (status) {
      try {
        await client.uploadBookStates([
          {
            hash,
            status,
            statusModified: formatKoDate(book.readingStatusUpdatedAt ?? deps.now()),
          },
        ]);
      } catch (error) {
        console.warn('[BookOrbit] book-states push failed', error);
      }
    }
  }
  return counts;
};
