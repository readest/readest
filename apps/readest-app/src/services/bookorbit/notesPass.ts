import type { BookNote, BookNoteType, ReadingStatus } from '@/types/book';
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
import { formatKoDate, formatKoDatetime, readingStatusToBookOrbit } from './noteMapping';
import type { ExchangeKey, KoAnnotation, KoBookmark } from './types';

const MAX_CHANGES_PER_REQUEST = 50;
const MAX_PULL_PAGES = 20;
const SYNCABLE_NOTE_TYPES = new Set<BookNoteType>(['annotation', 'bookmark']);

export interface SentBookState {
  status: 'reading' | 'complete' | 'abandoned';
  statusModified: string;
}

export interface MergeNotesOptions {
  /** Note IDs from remote `toApply.add` that may revive a pre-pass local tombstone. */
  reviveIds?: ReadonlySet<string>;
  /** Timestamp when the phase started; tombstones created at or after this are never revived. */
  passStart?: number;
  /** Persist only freshly derived xpointer0/xpointer1 onto unchanged live notes without replaying other fields. */
  xpointersOnly?: boolean;
}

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
  /** Merge pulled/edited notes by id and tombstone the listed note ids, persisting before ack. */
  mergeNotes: (
    upserts: BookNote[],
    deleteNoteIds: string[],
    options?: MergeNotesOptions,
  ) => void | Promise<void>;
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
  /** Last book state pushed for this book in the current session, to avoid redundant uploads. */
  lastSentBookState?: SentBookState | null;
  onBookStateSent?: (state: SentBookState) => void;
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
  passStart: number;
  keys: ExchangeKey[];
  changes: TChange[];
  keyToNote: Map<string, BookNote>;
  exchange: (
    request: {
      hash: string;
      keys: ExchangeKey[];
      keysComplete: boolean;
      changes: TChange[];
    },
    passStart: number,
  ) => Promise<{ more: boolean; unmatched: boolean } | null>;
}

/** Annotation exchange (+ack), then bookmark exchange when the server supports it. */
const exchangeNotes = async (deps: NotesPassDeps, counts: NotesPassCounts): Promise<void> => {
  const { client, store } = deps;
  const hash = deps.book.hash;

  // Notes created in Readest carry only a CFI until a sync path needs the
  // KOReader position; fill the cache per phase and persist it only after that
  // phase succeeds so a failed network exchange still re-enriches and pushes
  // pre-watermark notes on retry. Non-syncable types (ink/notebook/excerpt) are
  // never touched.
  const enrichForType = async (noteType: 'annotation' | 'bookmark'): Promise<BookNote[]> => {
    const needsPointers = deps
      .getNotes()
      .filter(
        (note) =>
          !note.deletedAt &&
          note.type === noteType &&
          SYNCABLE_NOTE_TYPES.has(note.type) &&
          note.cfi &&
          !note.xpointer0,
      );
    if (needsPointers.length === 0) return [];
    const enriched = await deps.populateXPointers(needsPointers);
    return enriched.filter((note) => Boolean(note.xpointer0));
  };

  const snapshotNotesWith = (withPointers: BookNote[]): BookNote[] => {
    if (withPointers.length === 0) return deps.getNotes();
    const byId = new Map(withPointers.map((note) => [note.id, note]));
    return deps.getNotes().map((note) => {
      if (note.xpointer0 || note.deletedAt) return note;
      const enriched = byId.get(note.id);
      return enriched
        ? { ...note, xpointer0: enriched.xpointer0, xpointer1: enriched.xpointer1 }
        : note;
    });
  };

  const identities = await store.getIdentities(hash);
  const identityOf = (note: BookNote): string =>
    identities.get(note.id)?.datetime ?? formatKoDatetime(note.createdAt);

  const persistIdentities = async (
    entries: { noteId: string; datetime: string; serverId: number }[],
  ): Promise<void> => {
    if (entries.length === 0) return;
    for (const identity of entries) {
      await store.setIdentity(hash, identity.noteId, {
        datetime: identity.datetime,
        serverId: identity.serverId,
      });
      identities.set(identity.noteId, {
        datetime: identity.datetime,
        serverId: identity.serverId,
      });
    }
    await store.flush();
  };

  const runPhase = async <TChange extends KoAnnotation | KoBookmark>(
    phase: ExchangePhase<TChange>,
  ): Promise<boolean> => {
    const { passStart } = phase;
    let unmatched = false;
    let more = false;

    const chunks = chunkChanges(phase.changes);
    for (let i = 0; i < chunks.length; i++) {
      const outcome = await phase.exchange(
        {
          hash,
          keys: i === 0 ? phase.keys : [],
          keysComplete: i === 0,
          changes: chunks[i]!,
        },
        passStart,
      );
      if (!outcome) {
        unmatched = true;
        break;
      }
      counts.pushed += chunks[i]!.length;
      more = outcome.more;
    }
    let pullPages = 0;
    while (!unmatched && more && pullPages < MAX_PULL_PAGES) {
      pullPages += 1;
      const outcome = await phase.exchange(
        { hash, keys: [], keysComplete: false, changes: [] },
        passStart,
      );
      if (!outcome) {
        unmatched = true;
        break;
      }
      more = outcome.more;
    }
    if (unmatched) {
      deps.onUnmatched();
      counts.unmatched = true;
      return false;
    }
    if (more) {
      console.warn(
        '[BookOrbit] pull pagination cap reached; remaining items deferred to next pass',
        { hash, kind: phase.kind, pullPages },
      );
    }
    await store.setWatermark(hash, phase.kind, passStart);
    await store.flush();
    return true;
  };

  // Annotations. Sample passStart synchronously right before snapshotting
  // getNotes() so concurrent local edits made during async work above never
  // fall behind the watermark.
  {
    const withPointers = await enrichForType('annotation');
    const watermark = await store.getWatermark(hash, 'annotations');
    const passStart = deps.now();
    const notes = snapshotNotesWith(withPointers);
    const { request, keyToNote } = buildAnnotationExchangeBook(
      hash,
      notes,
      identityOf,
      deps.chapterForNote,
      watermark,
      Number.MAX_SAFE_INTEGER,
      withPointers.length > 0 ? new Set(withPointers.map((n) => n.id)) : undefined,
    );
    const completed = await runPhase<KoAnnotation>({
      kind: 'annotations',
      passStart,
      keys: request.keys,
      changes: request.changes,
      keyToNote,
      exchange: async (chunkRequest, phaseStart) => {
        const response = await client.exchangeAnnotations([chunkRequest]);
        if (response.unmatched.includes(hash)) return null;
        const result = response.results.find((entry) => entry.hash === hash);
        if (!result) return { more: false, unmatched: false };
        const plan = await applyAnnotationResult(
          hash,
          result,
          keyToNote,
          deps.resolvePosition,
          phaseStart,
        );
        if (plan.upserts.length > 0 || plan.deleteNoteIds.length > 0) {
          await deps.mergeNotes(plan.upserts, plan.deleteNoteIds, {
            reviveIds: new Set(plan.reviveNoteIds),
            passStart: phaseStart,
          });
          counts.pulled += plan.upserts.length + plan.deleteNoteIds.length;
        }
        await persistIdentities(plan.identities);
        if (plan.ack.applied.length > 0 || plan.ack.deleted.length > 0) {
          await client.ackAnnotations([plan.ack]);
        }
        return { more: result.more, unmatched: false };
      },
    });
    if (completed && withPointers.length > 0) {
      await deps.mergeNotes(withPointers, [], { xpointersOnly: true });
    }
  }

  // Bookmarks, only against servers that advertise the capability.
  const capabilities = await client
    .getVersion()
    .then((version) => version.capabilities)
    .catch((): string[] => []);
  if (capabilities.includes('bookmarkSync')) {
    const withPointers = await enrichForType('bookmark');
    const watermark = await store.getWatermark(hash, 'bookmarks');
    const passStart = deps.now();
    const notes = snapshotNotesWith(withPointers);
    const { request, keyToNote } = buildBookmarkExchangeBook(
      hash,
      notes,
      identityOf,
      deps.chapterForNote,
      watermark,
      Number.MAX_SAFE_INTEGER,
      withPointers.length > 0 ? new Set(withPointers.map((n) => n.id)) : undefined,
    );
    const completed = await runPhase<KoBookmark>({
      kind: 'bookmarks',
      passStart,
      keys: request.keys,
      changes: request.changes,
      keyToNote,
      exchange: async (chunkRequest, phaseStart) => {
        const response = await client.exchangeBookmarks([chunkRequest]);
        if (response.unmatched.includes(hash)) return null;
        const result = response.results.find((entry) => entry.hash === hash);
        if (!result) return { more: false, unmatched: false };
        const plan = await applyBookmarkResult(
          hash,
          result,
          keyToNote,
          deps.resolvePosition,
          phaseStart,
        );
        if (plan.upserts.length > 0 || plan.deleteNoteIds.length > 0) {
          await deps.mergeNotes(plan.upserts, plan.deleteNoteIds, {
            reviveIds: new Set(plan.reviveNoteIds),
            passStart: phaseStart,
          });
          counts.pulled += plan.upserts.length + plan.deleteNoteIds.length;
        }
        await persistIdentities(plan.identities);
        if (plan.ack.applied.length > 0 || plan.ack.deleted.length > 0) {
          await client.ackBookmarks([plan.ack]);
        }
        return { more: result.more, unmatched: false };
      },
    });
    if (completed && withPointers.length > 0) {
      await deps.mergeNotes(withPointers, [], { xpointersOnly: true });
    }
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
      const statusModified = formatKoDate(book.readingStatusUpdatedAt ?? deps.now());
      const prev = deps.lastSentBookState;
      const alreadySent =
        prev != null &&
        prev.status === status &&
        (book.readingStatusUpdatedAt == null || prev.statusModified === statusModified);
      if (!alreadySent) {
        try {
          await client.uploadBookStates([
            {
              hash,
              status,
              statusModified,
            },
          ]);
          deps.onBookStateSent?.({ status, statusModified });
        } catch (error) {
          console.warn('[BookOrbit] book-states push failed', error);
        }
      }
    }
  }
  return counts;
};
