import type { BookNote, BookNoteType } from '@/types/book';
import {
  bookOrbitKey,
  bookOrbitNoteId,
  colorForKoColor,
  keepFullText,
  MAX_LEGACY_NOTE_LENGTH,
  MAX_LEGACY_TEXT_LENGTH,
  noteToKoAnnotation,
  parseKoDatetime,
  styleForDrawer,
} from './noteMapping';
import type {
  ExchangeAckApplied,
  ExchangeAckBook,
  ExchangeBookRequest,
  ExchangeBookResult,
  KoAnnotation,
} from './types';

/** Returns the KOReader identity datetime for a note. */
export type IdentityResolver = (note: BookNote) => string;

/** Returns the id that a note pulled at this position goes by here. */
export type NoteIdResolver = (type: BookNoteType, pos0: string, pos1?: string) => string;

/** Returns the note's chapter label, or null when the TOC has none. */
export type ChapterResolver = (note: BookNote) => string | null;

export interface BuiltExchange {
  request: ExchangeBookRequest;
  keyToNote: Map<string, BookNote>;
}

const MAX_CHANGES_PER_REQUEST = 50;

const liveAnnotations = (notes: BookNote[]): BookNote[] =>
  notes.filter((note) => note.type === 'annotation' && !note.deletedAt && note.xpointer0);

/**
 * Builds one book's exchange request: the complete identity key list of live
 * annotations (tombstones are omitted so the server detects device deletions)
 * plus the changes that crossed the watermark since the last successful pass.
 * Each pushed change carries its TOC label so other BookOrbit clients can file
 * it under the same chapter as their natively created annotations.
 */
export const buildAnnotationExchangeBook = (
  hash: string,
  notes: BookNote[],
  identityOf: IdentityResolver,
  chapterForNote: ChapterResolver,
  watermark: number,
  maxChanges = MAX_CHANGES_PER_REQUEST,
): BuiltExchange => {
  const live = liveAnnotations(notes);
  const keys = [];
  const keyToNote = new Map<string, BookNote>();
  for (const note of live) {
    const dt = identityOf(note);
    const k = bookOrbitKey(dt, note.xpointer0!);
    keys.push({ k, dt });
    keyToNote.set(k, note);
  }
  const changes = live
    .filter((note) => note.createdAt > watermark || note.updatedAt > watermark)
    .slice(0, maxChanges)
    .map((note) => noteToKoAnnotation(note, identityOf(note), chapterForNote(note)))
    .filter((annotation): annotation is KoAnnotation => annotation !== null);
  return { request: { hash, keys, keysComplete: true, changes }, keyToNote };
};

export interface ResolvedPosition {
  cfi: string;
  page?: number;
  /** True when the resolved range's text matches the server's text (or there is nothing to compare). */
  verified: boolean;
  correctedPos0?: string;
  correctedPos1?: string;
}

export type PositionResolver = (
  pos0: string,
  pos1: string | null,
  text: string | null,
) => Promise<ResolvedPosition | null>;

export interface AnnotationApplyPlan {
  /** Pulled adds and edits, ready to merge into booknotes by id. */
  upserts: BookNote[];
  /** Local note ids to tombstone. */
  deleteNoteIds: string[];
  ack: ExchangeAckBook;
  identities: { noteId: string; datetime: string; serverId: number }[];
}

/** Whether a note changed on this device after the pass read it. */
export type ChangedHere = (noteId: string) => boolean;

/**
 * Leaves out what would replace a note changed here meanwhile. An add left out
 * is still acked: the next pass then sends the edit under the add's identity,
 * or leaves its key out so the server deletes it. A delete that came with it
 * is left out too, or the note would be gone here and then on the server.
 */
export const keepLocalChanges = (
  upserts: BookNote[],
  deleteNoteIds: string[],
  changedHere: ChangedHere,
) => {
  const kept = new Set(upserts.map((note) => note.id).filter(changedHere));
  return {
    upserts: upserts.filter((note) => !kept.has(note.id)),
    deleteNoteIds: deleteNoteIds.filter((id) => !kept.has(id)),
  };
};

/**
 * Turns one book's exchange result into local note mutations and the ack the
 * server needs. Pure aside from the injected position resolver.
 */
export const applyAnnotationResult = async (
  bookHash: string,
  result: ExchangeBookResult,
  keyToNote: Map<string, BookNote>,
  resolvePosition: PositionResolver,
  now: number,
  changedHere: ChangedHere = () => false,
  noteIdOf: NoteIdResolver = (...position) => bookOrbitNoteId(bookHash, ...position),
): Promise<AnnotationApplyPlan> => {
  const upserts: BookNote[] = [];
  const deleteNoteIds: string[] = [];
  const applied: ExchangeAckApplied[] = [];
  const identities: AnnotationApplyPlan['identities'] = [];

  for (const add of result.toApply.add) {
    const resolved = await resolvePosition(add.pos0, add.pos1, add.text || null);
    if (!resolved) {
      applied.push({ serverId: add.serverId, version: add.version, status: 'failed' });
      continue;
    }
    const id = noteIdOf('annotation', add.pos0, add.pos1 ?? undefined);
    upserts.push({
      id,
      type: 'annotation',
      cfi: resolved.cfi,
      xpointer0: add.pos0,
      xpointer1: add.pos1 ?? undefined,
      text: add.text,
      note: add.note ?? '',
      style: styleForDrawer(add.drawer),
      color: colorForKoColor(add.color),
      page: resolved.page,
      createdAt: parseKoDatetime(add.datetime),
      updatedAt: now,
      // Ids come from the position, so a highlight made again where this device
      // deleted one lands on its tombstone; the add must bring it back.
      deletedAt: null,
    });
    const ack: ExchangeAckApplied = {
      serverId: add.serverId,
      version: add.version,
      status: 'applied',
      verified: resolved.verified,
    };
    if (resolved.correctedPos0) {
      ack.corrected = true;
      ack.pos0 = resolved.correctedPos0;
      if (resolved.correctedPos1) ack.pos1 = resolved.correctedPos1;
    }
    applied.push(ack);
    identities.push({ noteId: id, datetime: add.datetime, serverId: add.serverId });
  }

  for (const edit of result.toApply.edit) {
    const local = keyToNote.get(edit.key);
    if (!local) {
      applied.push({ serverId: edit.serverId, version: edit.version, status: 'failed' });
      continue;
    }
    // Not acked, so the server offers it again after it has taken the change
    // made here, and joins the two field by field.
    if (changedHere(local.id)) continue;
    upserts.push({
      ...local,
      style: styleForDrawer(edit.drawer),
      color: colorForKoColor(edit.color) ?? local.color,
      text: edit.text ? keepFullText(edit.text, local.text, MAX_LEGACY_TEXT_LENGTH) : local.text,
      note: keepFullText(edit.note ?? '', local.note, MAX_LEGACY_NOTE_LENGTH),
      updatedAt: now,
    });
    applied.push({ serverId: edit.serverId, version: edit.version, status: 'applied' });
  }

  const deleted = result.toApply.delete.map((entry) => {
    const local = keyToNote.get(entry.key);
    if (local) deleteNoteIds.push(local.id);
    // Nothing to delete locally still satisfies the server's intent.
    return { serverId: entry.serverId, status: 'applied' as const };
  });

  return {
    ...keepLocalChanges(upserts, deleteNoteIds, changedHere),
    ack: { hash: result.hash, applied, deleted },
    identities,
  };
};
