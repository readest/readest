// @vitest-environment happy-dom
import { afterEach, describe, expect, test } from 'vitest';
import { countSyncedRecords } from '@/hooks/useSync';
import type { BookDataRecord } from '@/types/book';

const rec = (over: Partial<BookDataRecord>): BookDataRecord => ({
  id: 'id',
  book_hash: 'hash',
  user_id: 'user',
  updated_at: 1,
  deleted_at: null,
  ...over,
});

describe('countSyncedRecords', () => {
  test('counts only uploaded, non-deleted books', () => {
    const records: BookDataRecord[] = [
      rec({ book_hash: 'a', uploaded_at: '2024-01-01' }), // uploaded → counted
      rec({ book_hash: 'b', uploaded_at: null }), // metadata-only → skipped
      rec({ book_hash: 'c', uploaded_at: undefined }), // metadata-only → skipped
      rec({ book_hash: 'd', uploaded_at: '2024-01-02', deleted_at: 123 }), // deleted → skipped
    ];
    expect(countSyncedRecords('books', records)).toBe(1);
  });

  test('does not require an upload state for non-book records', () => {
    // configs/notes have no upload concept; count every live (non-deleted) record.
    const records: BookDataRecord[] = [
      rec({ book_hash: 'a' }),
      rec({ book_hash: 'b', deleted_at: 5 }),
    ];
    expect(countSyncedRecords('configs', records)).toBe(1);
    expect(countSyncedRecords('notes', records)).toBe(1);
  });

  test('returns 0 for empty, null, or undefined records', () => {
    expect(countSyncedRecords('books', [])).toBe(0);
    expect(countSyncedRecords('books', null)).toBe(0);
    expect(countSyncedRecords('books', undefined)).toBe(0);
  });
});

describe('streamed archive sync count', () => {
  afterEach(() => localStorage.removeItem('user'));

  test('counts a new archive once, even though the original file was never uploaded', () => {
    localStorage.setItem('user', JSON.stringify({ id: 'account-a' }));
    const hash = 'oae5273795c15fc42ed01301b1017e6ed3' + '1'.repeat(32);
    const archive = {
      ...rec({ book_hash: hash, uploaded_at: null }),
      format: 'CBZ',
      metadata: JSON.stringify({
        opdsArchiveSource: {
          catalogId: 'a'.repeat(32),
          feedPath: '/opds?page=2',
          publicationId: 'b'.repeat(32),
          acquisitionId: 'c'.repeat(32),
          acquisitionIndex: 0,
        },
      }),
    };

    expect(countSyncedRecords('books', [archive])).toBe(1);
    expect(countSyncedRecords('books', [archive], new Set([hash]))).toBe(0);
    localStorage.setItem('user', JSON.stringify({ id: 'account-b' }));
    expect(countSyncedRecords('books', [archive])).toBe(0);
  });
});
