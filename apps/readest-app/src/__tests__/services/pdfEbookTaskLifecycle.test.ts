import { expect, test, vi } from 'vitest';
import {
  setPdfEbookTaskStatus,
  startPdfEbookTask,
  usePdfEbookTasks,
} from '@/services/pdfEbookTasks';
import { useLibraryStore } from '@/store/libraryStore';
import type { Book } from '@/types/book';
import type { AppService } from '@/types/system';
import type { PdfPageBlock } from '@/services/pdfEbook';

const h = vi.hoisted(() => ({
  read: vi.fn(),
  destroy: vi.fn(),
}));

vi.mock('@tauri-apps/api/core', async (original) => ({
  ...(await original<typeof import('@tauri-apps/api/core')>()),
  invoke: h.read,
}));
vi.mock('@/libs/document', async (original) => ({
  ...(await original<typeof import('@/libs/document')>()),
  DocumentLoader: class {
    async open() {
      return { book: { sections: [{}, {}], getCover: async () => null, destroy: h.destroy } };
    }
  },
}));

test('preview shares the running task, pausing prevents packaging, and resume imports once', async () => {
  const hash = '84f62121ebb44d1ba7bb79e09dcbabce';
  const book = { hash, format: 'PDF', title: '小说', author: '', pageCount: 2 } as Book;
  const finished = { hash: 'e96c5cbbf4384c98afe43a03c99755eb', format: 'EPUB' } as Book;
  const first = Promise.withResolvers<PdfPageBlock[]>();
  h.read.mockImplementation((_command, args: { pageNumber: number }) =>
    args.pageNumber === 1 ? first.promise : Promise.resolve([{ kind: 'text', text: '第二页' }]),
  );
  const importBook = vi.fn(async () => finished);
  const appService = {
    importBook,
    loadBookContent: async () => ({ file: new File(['PDF'], 'source.pdf') }),
    resolveNativeBookFilePath: async () => 'C:/QA/source.pdf',
    loadBookConfig: async () => ({ location: 'epubcfi(/6/2)', updatedAt: 1 }),
    saveBookConfig: async () => {},
    saveLibraryBooks: async () => {},
    readFile: async () => {
      throw new Error('No stored cover');
    },
  } as unknown as AppService;
  useLibraryStore.getState().setLibrary([book]);
  const options = {
    appService,
    envConfig: { getAppService: async () => appService },
    title: '小说（电子书版）',
    isLoggedIn: false,
  };
  const getPage = startPdfEbookTask(book, options);
  expect(startPdfEbookTask(book, options)).toBe(getPage);
  await vi.waitFor(() => expect(h.read).toHaveBeenCalledTimes(1));
  setPdfEbookTaskStatus(hash, 'paused');
  first.resolve([{ kind: 'text', text: '第一页' }]);
  const page = await getPage(0);
  expect(page.chapter.html).toContain('第一页');
  expect(h.read).toHaveBeenCalledTimes(1);
  expect(importBook).not.toHaveBeenCalled();
  setPdfEbookTaskStatus(hash, 'running');
  await vi.waitFor(() =>
    expect(usePdfEbookTasks.getState().tasks[hash]).toMatchObject({
      status: 'complete',
      done: 2,
      ebookHash: finished.hash,
    }),
  );
  expect(h.read).toHaveBeenCalledTimes(2);
  expect(importBook).toHaveBeenCalledTimes(1);
  expect(useLibraryStore.getState().library.map((entry) => entry.format)).toEqual(['PDF', 'EPUB']);
});
