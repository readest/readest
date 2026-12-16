import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GroupNotesResponse } from '@/types/readingGroup';

const pending = vi.hoisted(() => [] as ((data: GroupNotesResponse) => void)[]);
vi.mock('@/libs/readingGroups', () => ({
  getGroupNotes: () => new Promise<GroupNotesResponse>((resolve) => pending.push(resolve)),
}));

import { useGroupNotesStore } from '@/store/groupNotesStore';

const response = (group: string): GroupNotesResponse => ({
  groups: [{ id: group, name: group }],
  members: [],
  notes: [],
});
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const groupsOf = () => useGroupNotesStore.getState().byBook['book']?.data?.groups.map((g) => g.id);

beforeEach(() => {
  pending.length = 0;
  useGroupNotesStore.setState({ byBook: {} });
});

describe('groupNotesStore', () => {
  it('drops a response that comes back after the book was cleared', async () => {
    const { loadGroupNotes, clearGroupNotes } = useGroupNotesStore.getState();
    void loadGroupNotes('book', 'hash');
    // Signed into another account: the reader clears the book and loads it again.
    clearGroupNotes('book');
    void loadGroupNotes('book', 'hash');

    pending[1]!(response('new-account'));
    await flush();
    pending[0]!(response('old-account'));
    await flush();

    expect(groupsOf()).toEqual(['new-account']);
  });

  it('does not recreate a cleared book from a late response', async () => {
    const { loadGroupNotes, clearGroupNotes } = useGroupNotesStore.getState();
    void loadGroupNotes('book', 'hash');
    clearGroupNotes('book');
    pending[0]!(response('old'));
    await flush();
    expect(useGroupNotesStore.getState().byBook['book']).toBeUndefined();
  });

  it('loads again when asked while a load was in flight', async () => {
    const { loadGroupNotes } = useGroupNotesStore.getState();
    void loadGroupNotes('book', 'hash');
    // The book was just added to a group: the in-flight response predates it.
    void loadGroupNotes('book', 'hash');

    pending[0]!({ groups: [], members: [], notes: [] });
    await flush();
    expect(pending).toHaveLength(2);
    pending[1]!(response('club'));
    await flush();
    expect(groupsOf()).toEqual(['club']);
  });
});
