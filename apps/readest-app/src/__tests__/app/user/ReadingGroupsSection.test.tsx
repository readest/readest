import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

const api = vi.hoisted(() => ({
  listGroups: vi.fn(),
  createGroup: vi.fn(),
}));
vi.mock('@/libs/readingGroups', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/libs/readingGroups')>()),
  listGroups: api.listGroups,
  createGroup: api.createGroup,
}));
// Stable, like the real hook: a new function per render would re-run the reload effect.
const translate = vi.hoisted(
  () => (key: string, vars?: Record<string, unknown>) =>
    key.replace(/\{\{(\w+)\}\}/g, (_: string, name: string) => String(vars?.[name])),
);
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => translate }));

import ReadingGroupsSection from '@/app/user/components/ReadingGroupsSection';
import { GroupApiError } from '@/libs/readingGroups';
import { eventDispatcher } from '@/utils/event';

const flush = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

beforeEach(() => {
  api.listGroups.mockReset();
  api.createGroup.mockReset();
  api.listGroups.mockResolvedValue({ groups: [], pendingInvites: [] });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const submitName = (name: string) => {
  fireEvent.change(screen.getByLabelText('New group name'), { target: { value: name } });
  fireEvent.submit(screen.getByLabelText('New group name').closest('form')!);
};

describe('ReadingGroupsSection', () => {
  it('explains a limit the server reports in the reader’s language', async () => {
    const dispatch = vi.spyOn(eventDispatcher, 'dispatch');
    api.createGroup.mockRejectedValue(
      new GroupApiError(409, 'group_limit', 'You can be in at most 50 groups'),
    );
    render(<ReadingGroupsSection userId='ana' />);
    await flush();

    submitName('Club');
    await flush();

    expect(dispatch).toHaveBeenCalledWith(
      'toast',
      expect.objectContaining({ type: 'error', message: 'You can be in at most 50 groups.' }),
    );
  });

  it('creates a group once while Create is pending', async () => {
    let resolve: (v: unknown) => void = () => {};
    api.createGroup.mockReturnValue(new Promise((r) => (resolve = r)));
    render(<ReadingGroupsSection userId='ana' />);
    await flush();

    submitName('Club');
    submitName('Club');
    expect(api.createGroup).toHaveBeenCalledTimes(1);
    resolve({ id: 'g1' });
    await flush();
  });

  it('keeps the latest list when an earlier reload answers last', async () => {
    let answerFirst: (v: unknown) => void = () => {};
    api.listGroups
      .mockReturnValueOnce(new Promise((r) => (answerFirst = r)))
      .mockResolvedValueOnce({ groups: [], pendingInvites: [] });
    api.createGroup.mockResolvedValue({ id: 'g1' });
    render(<ReadingGroupsSection userId='ana' />);

    submitName('Club');
    await flush();
    answerFirst({
      groups: [
        {
          id: 'stale',
          name: 'Deleted club',
          ownerId: 'ana',
          role: 'owner',
          createdAt: '',
          members: [],
          books: [],
          invites: [],
        },
      ],
      pendingInvites: [],
    });
    await flush();

    expect(screen.queryByText('Deleted club')).toBeNull();
  });
});
