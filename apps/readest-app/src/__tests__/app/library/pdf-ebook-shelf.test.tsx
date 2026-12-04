// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import PdfEbookShelf from '@/app/library/components/PdfEbookShelf';
import { ensurePdfEbookTask, updatePdfEbookTask, usePdfEbookTasks } from '@/services/pdfEbookTasks';
import type { Book } from '@/types/book';
import { eventDispatcher } from '@/utils/event';

const h = vi.hoisted(() => {
  const openBook = vi.fn();
  const makeBookAvailable = vi.fn(async () => true);
  return {
    openBook,
    makeBookAvailable,
    opener: { openBook, makeBookAvailable },
    context: { appService: { osPlatform: 'windows' }, envConfig: {} },
    auth: { user: null },
    start: vi.fn(),
    translate: (key: string, params?: { title: string }) =>
      key.replace('{{title}}', params?.title ?? ''),
  };
});

vi.mock('@/services/environment', () => ({
  isTauriAppPlatform: () => true,
  isWebAppPlatform: () => false,
  getBaseUrl: () => 'http://localhost',
  getAPIBaseUrl: () => 'http://localhost/api',
}));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => h.context }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => h.auth }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => h.translate }));
vi.mock('@/components/BookCover', () => ({ default: () => null }));
vi.mock('@/app/library/hooks/useOpenBook', () => ({ useOpenBook: () => h.opener }));
vi.mock('@/services/pdfEbookTasks', async (original) => ({
  ...(await original<typeof import('@/services/pdfEbookTasks')>()),
  startPdfEbookTask: h.start,
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const novel = {
  hash: '12f82726804147c0aa39ece36f6aaf16',
  format: 'PDF',
  title: '小说',
} as Book;

test('the unfinished EPUB on the shelf shows its circular progress and pauses or continues', () => {
  ensurePdfEbookTask(novel.hash, 4);
  updatePdfEbookTask(novel.hash, { done: 1 });
  const shelf = render(
    <PdfEbookShelf library={[novel]} setLoading={vi.fn()} handleBookDownload={vi.fn()} />,
  );
  const ring = shelf.getByRole('progressbar', { name: 'E-book conversion progress' });
  expect(ring.getAttribute('aria-valuenow')).toBe('25');
  expect(ring.classList.contains('radial-progress')).toBe(true);
  fireEvent.click(shelf.getByRole('button', { name: 'Pause conversion' }));
  expect(usePdfEbookTasks.getState().tasks[novel.hash]?.status).toBe('paused');
  expect(ring.getAttribute('aria-valuenow')).toBe('25');
  fireEvent.click(shelf.getByRole('button', { name: '小说 (E-book)' }));
  expect(h.openBook).toHaveBeenCalledWith(novel, undefined, { pdfEbook: true });
  fireEvent.click(shelf.getByRole('button', { name: 'Resume conversion' }));
  expect(usePdfEbookTasks.getState().tasks[novel.hash]?.status).toBe('running');
  expect(h.start).toHaveBeenCalledWith(novel, expect.objectContaining({ title: '小说 (E-book)' }));
  act(() => {
    updatePdfEbookTask(novel.hash, { status: 'complete', done: 4 });
  });
  expect(shelf.queryByRole('progressbar')).toBeNull();
});

test('the library handles conversion requested from the PDF context menu', async () => {
  render(<PdfEbookShelf library={[novel]} setLoading={vi.fn()} handleBookDownload={vi.fn()} />);
  await act(async () => eventDispatcher.dispatch('pdf-ebook-convert', { book: novel }));
  expect(h.makeBookAvailable).toHaveBeenCalledWith(novel);
  expect(h.start).toHaveBeenCalledWith(novel, expect.anything());
});
