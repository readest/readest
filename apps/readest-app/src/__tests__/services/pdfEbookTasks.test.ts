import { expect, test, vi } from 'vitest';
import { getBookContextMenuItemIds } from '@/app/library/utils/libraryUtils';
import {
  ensurePdfEbookTask,
  setPdfEbookTaskStatus,
  updatePdfEbookTask,
  waitForPdfEbookResume,
  usePdfEbookTasks,
} from '@/services/pdfEbookTasks';
import type { Book } from '@/types/book';

test('conversion stops before the next page and resumes at the current count', async () => {
  const hash = 'e90da3c384fa4a9f9bfbd60456ae20d5';
  ensurePdfEbookTask(hash, 4);
  updatePdfEbookTask(hash, { done: 1 });
  setPdfEbookTaskStatus(hash, 'paused');
  const turn = vi.fn();
  const pending = waitForPdfEbookResume(hash).then(turn);
  await Promise.resolve();
  expect(turn).not.toHaveBeenCalled();
  expect(usePdfEbookTasks.getState().tasks[hash]).toMatchObject({ status: 'paused', done: 1 });
  setPdfEbookTaskStatus(hash, 'running');
  await pending;
  expect(turn).toHaveBeenCalledOnce();
  expect(usePdfEbookTasks.getState().tasks[hash]?.done).toBe(1);
});

test('the format conversion menu appears for PDF on the supported desktop', () => {
  const book = { format: 'PDF' } as Book;
  expect(getBookContextMenuItemIds(book, { pdfEbook: true })).toContain('convertPdfEbook');
  expect(getBookContextMenuItemIds(book)).not.toContain('convertPdfEbook');
  expect(getBookContextMenuItemIds({ ...book, format: 'EPUB' }, { pdfEbook: true })).not.toContain(
    'convertPdfEbook',
  );
});
