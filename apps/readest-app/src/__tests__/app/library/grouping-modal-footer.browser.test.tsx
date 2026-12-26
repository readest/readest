import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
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

it('keeps Confirm visible when scrolling the group list', () => {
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
  const list = screen.getByRole('list');
  const confirm = screen.getByRole('button', { name: 'Confirm' });
  const bottom = confirm.getBoundingClientRect().bottom;
  expect(bottom).toBeLessThanOrEqual(innerHeight);
  list.scrollTop = list.scrollHeight;
  expect(list.scrollTop).toBeGreaterThan(0);
  expect(confirm.getBoundingClientRect().bottom).toBe(bottom);
});
