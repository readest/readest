import { BookNote, NoteImageAttachment } from '@/types/book';
import { nextBooknoteStamp } from '@/utils/booknoteStamp';

export interface UpdateBooknoteAttachmentsResult {
  booknotes: BookNote[];
  updatedBooknote: BookNote;
}

/**
 * Replace the `attachments` of the live (`!deletedAt`) booknote identified
 * by `booknoteId`, without touching its text or any other field. Mirrors
 * `updateBooknoteNoteText`: a new booknotes array, `updatedAt` raised just
 * past the record's own stamp, and `null` when no matching live record
 * exists so the caller aborts instead of resurrecting a deleted note.
 * An empty array clears the attachments (stored as `undefined`, so the
 * record reads the same as one that never had images).
 */
export function updateBooknoteAttachments(
  booknotes: readonly BookNote[],
  booknoteId: string,
  attachments: readonly NoteImageAttachment[],
  now: number,
): UpdateBooknoteAttachmentsResult | null {
  const existingIndex = booknotes.findIndex(
    (booknote) => booknote.id === booknoteId && !booknote.deletedAt,
  );
  if (existingIndex === -1) return null;

  const existingBooknote = booknotes[existingIndex]!;
  const updatedBooknote: BookNote = {
    ...existingBooknote,
    attachments: attachments.length ? [...attachments] : undefined,
    updatedAt: nextBooknoteStamp(existingBooknote, now),
  };

  return {
    booknotes: booknotes.map((booknote, index) =>
      index === existingIndex ? updatedBooknote : booknote,
    ),
    updatedBooknote,
  };
}
