// @vitest-environment happy-dom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import type { Book } from '@/types/book';
import { useTransferStore } from '@/store/transferStore';

const uploadBook = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: { uploadBook } }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (text: string) => text }));
vi.mock('@/components/BookCoverImage', () => ({ BookCoverImage: () => null }));
vi.mock('@/components/Dialog', () => ({
  default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('@/services/sync/cloudSyncProvider', async (original) => ({
  ...(await original<typeof import('@/services/sync/cloudSyncProvider')>()),
  isReadestCloudStorageActive: () => false,
}));
vi.mock('@/libs/share', async (original) => ({
  ...(await original<typeof import('@/libs/share')>()),
  createShare: vi.fn(async () => ({ url: 'https://example.com/s/1', expiresAt: 1 })),
}));

import ShareBookDialog from '@/app/library/components/ShareBookDialog';

test('sharing a book drops its failed cloud delete, which would remove the shared file', async () => {
  const book = { hash: 'h1', title: 'Book', author: 'A', format: 'EPUB', uploadedAt: 1 } as Book;
  const { addTransfer, setTransferStatus } = useTransferStore.getState();
  setTransferStatus(addTransfer('h1', 'Book', 'delete'), 'failed', 'Failed to fetch');
  const other = addTransfer('h2', 'Other', 'delete');

  render(<ShareBookDialog isOpen book={book} onClose={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: /Create|Generate/ }));

  await waitFor(() => expect(uploadBook).toHaveBeenCalled());
  expect(Object.keys(useTransferStore.getState().transfers)).toEqual([other]);
});
