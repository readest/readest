// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { nextBooknoteStamp, withNewerPrivacy } from '@/utils/booknoteStamp';
import { BookNote } from '@/types/book';

const note = (updatedAt: number, deletedAt?: number): BookNote => ({
  id: 'n1',
  type: 'annotation',
  cfi: 'epubcfi(/6/4!/4/2,/1:0,/1:5)',
  note: '',
  createdAt: 1000,
  updatedAt,
  deletedAt,
});

describe('nextBooknoteStamp', () => {
  it('uses the device time when it is ahead of the record', () => {
    expect(nextBooknoteStamp(note(1000), 5000)).toBe(5000);
  });

  // A synced record can carry a server stamp ahead of a lagging device clock;
  // a change stamped with that clock would sort before the version it changes
  // and lose to it in sync (#6544).
  it('sorts after the record when the device clock lags behind it', () => {
    expect(nextBooknoteStamp(note(9000), 5000)).toBe(9001);
  });

  // Restoring a deleted record (a bookmark toggled back on) changes it after
  // its deletion, so the restore must outrank the tombstone.
  it('sorts after a deletion that is ahead of the device clock', () => {
    expect(nextBooknoteStamp(note(1000, 9000), 5000)).toBe(9001);
  });
});

describe('withNewerPrivacy', () => {
  const base = { id: 'n1', type: 'annotation', cfi: 'c', note: '', createdAt: 1 } as BookNote;
  const locked = { ...base, updatedAt: 10, private: true, privateUpdatedAt: 10 };
  const staleEdit = { ...base, updatedAt: 20, text: 'edited', private: false };

  it("keeps a lock set on another device under a newer edit that didn't see it", () => {
    const merged = withNewerPrivacy({ ...locked, ...staleEdit }, locked, staleEdit);
    expect(merged).toMatchObject({ text: 'edited', private: true, privateUpdatedAt: 10 });
  });

  it('takes a newer change of visibility from either side', () => {
    const shared = { ...base, updatedAt: 5, private: false, privateUpdatedAt: 30 };
    expect(withNewerPrivacy({ ...shared, ...locked }, shared, locked)).toMatchObject({
      private: false,
      privateUpdatedAt: 30,
    });
  });

  it('leaves a note whose visibility never changed as it is', () => {
    const merged = { ...base, updatedAt: 20 };
    expect(withNewerPrivacy(merged, base as BookNote, merged)).toBe(merged);
  });
});
