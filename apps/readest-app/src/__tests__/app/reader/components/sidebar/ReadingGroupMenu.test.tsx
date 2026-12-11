import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

const listGroups = vi.hoisted(() => vi.fn());
vi.mock('@/libs/readingGroups', () => ({ listGroups, addGroupBook: vi.fn() }));
const auth = vi.hoisted(() => ({ user: { id: 'ana' } }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('@/hooks/useAppRouter', () => ({ useAppRouter: () => ({ push: vi.fn() }) }));
const translate = vi.hoisted(
  () => (key: string, vars?: Record<string, unknown>) =>
    key.replace(/\{\{(\w+)\}\}/g, (_: string, name: string) => String(vars?.[name])),
);
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => translate }));
vi.mock('@/store/bookDataStore', () => ({
  useBookData: () => ({ book: { hash: 'hash', title: 'Metamorphosis', author: 'Kafka' } }),
}));

import ReadingGroupMenu from '@/app/reader/components/sidebar/ReadingGroupMenu';

const flush = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

afterEach(() => {
  cleanup();
  listGroups.mockReset();
  auth.user = { id: 'ana' };
});

describe('ReadingGroupMenu', () => {
  it('offers a retry when the groups fail to load, not an empty list', async () => {
    listGroups.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({
      groups: [{ id: 'g1', name: 'Kafka Club', books: [] }],
      pendingInvites: [],
    });
    render(<ReadingGroupMenu bookKey='book' />);
    await flush();

    fireEvent.click(screen.getByText('Could not load your groups. Retry'));
    await flush();

    expect(screen.getByText('Add to Kafka Club')).toBeTruthy();
    expect(screen.queryByText('Could not load your groups. Retry')).toBeNull();
  });

  it('loads the groups of the account signed in after a switch', async () => {
    listGroups
      .mockResolvedValueOnce({ groups: [{ id: 'g1', name: 'Ana Club', books: [] }] })
      .mockResolvedValueOnce({ groups: [{ id: 'g2', name: 'Bia Club', books: [] }] });
    const { rerender } = render(<ReadingGroupMenu bookKey='book' />);
    await flush();
    expect(screen.getByText('Add to Ana Club')).toBeTruthy();

    auth.user = { id: 'bia' };
    rerender(<ReadingGroupMenu bookKey='book' />);
    await flush();

    expect(screen.queryByText('Add to Ana Club')).toBeNull();
    expect(screen.getByText('Add to Bia Club')).toBeTruthy();
  });
});
