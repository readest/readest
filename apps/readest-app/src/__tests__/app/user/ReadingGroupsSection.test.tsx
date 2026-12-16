import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

const api = vi.hoisted(() => ({
  listGroups: vi.fn(),
  createGroup: vi.fn(),
  createGroupInvite: vi.fn(),
  renameGroup: vi.fn(),
}));
vi.mock('@/libs/readingGroups', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/libs/readingGroups')>()),
  listGroups: api.listGroups,
  createGroup: api.createGroup,
  createGroupInvite: api.createGroupInvite,
  renameGroup: api.renameGroup,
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
import type { ReadingGroup } from '@/types/readingGroup';

const flush = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

beforeEach(() => {
  Object.values(api).forEach((fn) => fn.mockReset());
  api.listGroups.mockResolvedValue({ groups: [], pendingInvites: [] });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const group = (overrides: Partial<ReadingGroup> = {}): ReadingGroup => ({
  id: 'g1',
  name: 'Kafka Club',
  ownerId: 'ana',
  role: 'owner',
  createdAt: '',
  members: [
    { userId: 'ana', displayName: 'Ana', role: 'owner', joinedAt: '' },
    { userId: 'bia', displayName: 'Bia', role: 'member', joinedAt: '' },
    { userId: 'caio', displayName: 'Caio', role: 'member', joinedAt: '' },
  ],
  books: [],
  invites: [],
  ...overrides,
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

  it('counts the members in the group’s summary', async () => {
    api.listGroups.mockResolvedValue({ groups: [group()], pendingInvites: [] });
    render(<ReadingGroupsSection userId='ana' />);
    await flush();
    expect(screen.getByText(/3 members/)).toBeTruthy();
  });

  it('sends one email invite while the first is pending', async () => {
    api.listGroups.mockResolvedValue({ groups: [group()], pendingInvites: [] });
    let resolve: (v: unknown) => void = () => {};
    api.createGroupInvite.mockReturnValue(new Promise((r) => (resolve = r)));
    render(<ReadingGroupsSection userId='ana' />);
    await flush();

    const input = screen.getByLabelText('Invite by email');
    fireEvent.change(input, { target: { value: 'bia@example.com' } });
    fireEvent.submit(input.closest('form')!);
    fireEvent.submit(input.closest('form')!);
    expect(api.createGroupInvite).toHaveBeenCalledTimes(1);
    resolve({ id: 'i1' });
    await flush();
  });

  it('shows a new invite link to copy instead of copying it after the request', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const invite = {
      id: 'i1',
      token: 'tok',
      url: 'https://web.readest.com/g/tok',
      email: null,
      expiresAt: '',
      createdAt: '',
    };
    api.listGroups
      .mockResolvedValueOnce({ groups: [group()], pendingInvites: [] })
      .mockResolvedValue({ groups: [group({ invites: [invite] })], pendingInvites: [] });
    api.createGroupInvite.mockResolvedValue(invite);
    render(<ReadingGroupsSection userId='ana' />);
    await flush();

    fireEvent.click(screen.getByText('Create invite link'));
    await flush();
    // Safari drops a clipboard write that starts after an await.
    expect(writeText).not.toHaveBeenCalled();
    expect(screen.getByText(invite.url)).toBeTruthy();

    fireEvent.click(screen.getByLabelText('Copy link'));
    expect(writeText).toHaveBeenCalledWith(invite.url);
  });

  it('lets the owner rename the group', async () => {
    api.listGroups.mockResolvedValue({ groups: [group()], pendingInvites: [] });
    api.renameGroup.mockResolvedValue(undefined);
    render(<ReadingGroupsSection userId='ana' />);
    await flush();

    fireEvent.click(screen.getByLabelText('Rename group'));
    const input = screen.getByLabelText('Group name');
    fireEvent.change(input, { target: { value: 'Kafka Readers' } });
    fireEvent.submit(input.closest('form')!);
    await flush();

    expect(api.renameGroup).toHaveBeenCalledWith('g1', 'Kafka Readers');
  });

  it('shows the name read-only to a member', async () => {
    api.listGroups.mockResolvedValue({ groups: [group({ role: 'member' })], pendingInvites: [] });
    render(<ReadingGroupsSection userId='bia' />);
    await flush();
    expect(screen.getByText('Kafka Club')).toBeTruthy();
    expect(screen.queryByLabelText('Rename group')).toBeNull();
  });

  it('gives the primary submit actions the contrast treatment', async () => {
    api.listGroups.mockResolvedValue({ groups: [group()], pendingInvites: [] });
    render(<ReadingGroupsSection userId='ana' />);
    await flush();
    for (const form of ['New group name', 'Invite link', 'Invite by email']) {
      const submit = screen.getByLabelText(form).closest('form')!.querySelector('[type=submit]');
      expect(submit?.className, form).toContain('btn-contrast');
    }
  });

  it('retries loading the groups after a failure', async () => {
    api.listGroups
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ groups: [group()], pendingInvites: [] });
    render(<ReadingGroupsSection userId='ana' />);
    await flush();

    fireEvent.click(screen.getByText('Retry'));
    await flush();

    expect(screen.getByText('Kafka Club')).toBeTruthy();
    expect(screen.queryByText('Retry')).toBeNull();
  });

  it('drops the previous account’s groups when another account signs in', async () => {
    api.listGroups
      .mockResolvedValueOnce({ groups: [group()], pendingInvites: [] })
      .mockReturnValueOnce(new Promise(() => {}));
    const { rerender } = render(<ReadingGroupsSection userId='ana' />);
    await flush();
    expect(screen.getByText('Kafka Club')).toBeTruthy();

    rerender(<ReadingGroupsSection userId='bia' />);
    await flush();

    expect(screen.queryByText('Kafka Club')).toBeNull();
    expect(api.listGroups).toHaveBeenCalledTimes(2);
  });
});
