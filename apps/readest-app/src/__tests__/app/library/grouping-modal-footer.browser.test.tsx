import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@/styles/globals.css';
import type { Book } from '@/types/book';
import { md5Fingerprint } from '@/utils/md5';
import { useLibraryStore } from '@/store/libraryStore';
import GroupingModal from '@/app/library/components/GroupingModal';

vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: null, envConfig: {} }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));
vi.mock('@/services/bookshelves/persistence', () => ({ saveBookshelfDraft: vi.fn() }));

afterEach(cleanup);

const library = Array.from({ length: 80 }, (_, i): Book => {
  const groupName = `Shelf ${i + 1}`;
  return {
    hash: `book-${i}`,
    title: groupName,
    author: 'Writer',
    format: 'EPUB',
    createdAt: 1,
    updatedAt: 1,
    groupId: md5Fingerprint(groupName),
    groupName,
  };
});

const renderGroups = () => {
  useLibraryStore.setState({ library, libraryLoaded: true, groups: {} });
  render(
    <GroupingModal
      libraryBooks={library}
      selectedBooks={['book-0']}
      parentGroupName=''
      onCancel={vi.fn()}
      onConfirm={vi.fn()}
    />,
  );
  return screen.getByRole('list');
};

it('keeps Confirm visible when scrolling the group list', () => {
  const list = renderGroups();
  const confirm = screen.getByRole('button', { name: 'Confirm' });
  const bottom = confirm.getBoundingClientRect().bottom;
  expect(bottom).toBeLessThanOrEqual(innerHeight);
  list.scrollTop = list.scrollHeight;
  expect(list.scrollTop).toBeGreaterThan(0);
  expect(confirm.getBoundingClientRect().bottom).toBe(bottom);
});

it('shows a new group created while the list is scrolled down', () => {
  const list = renderGroups();
  list.scrollTop = list.scrollHeight;
  fireEvent.click(screen.getByRole('button', { name: 'Create New Group' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  const { top, bottom } = list.getBoundingClientRect();
  const created = screen.getByRole('button', { name: 'Untitled Group 1' }).getBoundingClientRect();
  expect(created.top).toBeGreaterThanOrEqual(top);
  expect(created.bottom).toBeLessThanOrEqual(bottom);
});
