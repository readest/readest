import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

const listGroups = vi.hoisted(() => vi.fn());
vi.mock('@/libs/readingGroups', () => ({ listGroups, addGroupBook: vi.fn() }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'ana' } }) }));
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
});
