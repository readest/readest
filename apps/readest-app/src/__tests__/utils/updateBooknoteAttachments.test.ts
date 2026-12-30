// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { updateBooknoteAttachments } from '@/utils/updateBooknoteAttachments';
import { BookNote } from '@/types/book';

const makeBooknote = (overrides: Partial<BookNote> = {}): BookNote => ({
  id: 'note-1',
  type: 'annotation',
  cfi: 'epubcfi(/6/4!/4/2,/1:0,/1:5)',
  note: 'original note',
  createdAt: 1000,
  updatedAt: 1000,
  ...overrides,
});

const makeAttachment = (overrides = {}) => ({
  id: 'img-1',
  contentId: 'content-1',
  filename: 'photo.png',
  mimeType: 'image/png',
  byteSize: 1234,
  width: 800,
  height: 600,
  createdAt: 2000,
  ...overrides,
});

describe('updateBooknoteAttachments', () => {
  it('replaces the attachments of the booknote matching the given id', () => {
    const booknotes = [makeBooknote({ attachments: [] })];
    const attachments = [makeAttachment()];

    const result = updateBooknoteAttachments(booknotes, 'note-1', attachments, 5000);

    expect(result!.updatedBooknote.attachments).toEqual(attachments);
  });

  it('leaves the note text and other fields untouched', () => {
    const booknotes = [makeBooknote({ note: 'keep me' })];

    const result = updateBooknoteAttachments(booknotes, 'note-1', [makeAttachment()], 5000);

    expect(result!.updatedBooknote.note).toBe('keep me');
    expect(result!.updatedBooknote.cfi).toBe('epubcfi(/6/4!/4/2,/1:0,/1:5)');
  });

  it('bumps updatedAt past the previous stamp', () => {
    const booknotes = [makeBooknote({ updatedAt: 6000 })];

    const result = updateBooknoteAttachments(booknotes, 'note-1', [makeAttachment()], 5000);

    expect(result!.updatedBooknote.updatedAt).toBe(6001);
  });

  it('clears attachments when given an empty array', () => {
    const booknotes = [makeBooknote({ attachments: [makeAttachment()] })];

    const result = updateBooknoteAttachments(booknotes, 'note-1', [], 5000);

    expect(result!.updatedBooknote.attachments).toBeUndefined();
  });

  it('does not mutate the input booknotes array or the original booknote', () => {
    const original = makeBooknote({ updatedAt: 1000 });
    const booknotes = [original];
    const snapshotBeforeCall = JSON.parse(JSON.stringify(booknotes));

    updateBooknoteAttachments(booknotes, 'note-1', [makeAttachment()], 5000);

    expect(booknotes).toEqual(snapshotBeforeCall);
    expect(original.attachments).toBeUndefined();
    expect(original.updatedAt).toBe(1000);
  });

  it('returns null when no matching live record exists', () => {
    const booknotes = [makeBooknote({ id: 'note-2' })];
    expect(updateBooknoteAttachments(booknotes, 'note-1', [makeAttachment()], 5000)).toBeNull();

    const tombstoned = [makeBooknote({ deletedAt: 3000 })];
    expect(updateBooknoteAttachments(tombstoned, 'note-1', [makeAttachment()], 5000)).toBeNull();
  });
});
