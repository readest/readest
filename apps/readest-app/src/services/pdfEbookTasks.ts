import { invoke } from '@tauri-apps/api/core';
import { create } from 'zustand';
import type { BookDoc } from '@/libs/document';
import type { Book } from '@/types/book';
import type { AppService } from '@/types/system';
import { useBookDataStore } from '@/store/bookDataStore';
import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';
import { getCoverFilename } from '@/utils/book';
import type { EnvConfigType } from './environment';
import {
  buildPdfEbook,
  createPdfEbookPages,
  findPdfEbook,
  mapPdfEbookPosition,
  pdfEbookPage,
  type PdfPageBlock,
} from './pdfEbook';
import { isReadestCloudStorageActive } from './sync/cloudSyncProvider';
import { transferManager } from './transferManager';

type Status = 'running' | 'paused' | 'failed' | 'complete';
export interface PdfEbookTask {
  status: Status;
  done: number;
  total: number;
  ebookHash?: string;
}

const prefix = 'readest-pdf-ebook-task-v1:';
export const usePdfEbookTasks = create<{ tasks: Record<string, PdfEbookTask> }>(() => ({
  tasks: {},
}));

const parseTask = (value: string | null): PdfEbookTask | undefined => {
  try {
    const task = value ? (JSON.parse(value) as PdfEbookTask) : undefined;
    return task && ['running', 'paused', 'failed', 'complete'].includes(task.status)
      ? task
      : undefined;
  } catch {
    return undefined;
  }
};

let initialized = false;
export function initPdfEbookTasks() {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;
  try {
    const tasks = { ...usePdfEbookTasks.getState().tasks };
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(prefix)) continue;
      const task = parseTask(localStorage.getItem(key));
      if (task) tasks[key.slice(prefix.length)] = task;
    }
    usePdfEbookTasks.setState({ tasks });
  } catch {
    // The current window can still convert if local storage is unavailable.
  }
  window.addEventListener('storage', (event) => {
    if (!event.key?.startsWith(prefix)) return;
    const task = parseTask(event.newValue);
    if (!task) return;
    const hash = event.key.slice(prefix.length);
    const current = readTask(hash) ?? task;
    usePdfEbookTasks.setState(({ tasks }) => ({ tasks: { ...tasks, [hash]: current } }));
  });
}

const readTask = (hash: string) => {
  try {
    const saved = parseTask(localStorage.getItem(prefix + hash));
    if (saved) return saved;
  } catch {
    // A session without storage still tracks progress in memory.
  }
  return usePdfEbookTasks.getState().tasks[hash];
};

export function updatePdfEbookTask(hash: string, patch: Partial<PdfEbookTask>) {
  const task: PdfEbookTask = { status: 'running', total: 0, done: 0, ...readTask(hash), ...patch };
  try {
    localStorage.setItem(prefix + hash, JSON.stringify(task));
  } catch {
    // Keep the task usable for this session.
  }
  usePdfEbookTasks.setState(({ tasks }) => ({ tasks: { ...tasks, [hash]: task } }));
  return task;
}

export function ensurePdfEbookTask(hash: string, total: number) {
  initPdfEbookTasks();
  return readTask(hash) ?? updatePdfEbookTask(hash, { total });
}

export function setPdfEbookTaskStatus(hash: string, status: 'paused' | 'running') {
  const task = readTask(hash);
  if (task && task.status !== 'complete') updatePdfEbookTask(hash, { status });
}

export async function waitForPdfEbookResume(hash: string) {
  if (readTask(hash)?.status !== 'paused') return;
  await new Promise<void>((resolve) => {
    const unsubscribe = usePdfEbookTasks.subscribe(() => {
      if (readTask(hash)?.status === 'paused') return;
      unsubscribe();
      resolve();
    });
  });
}

type TaskOptions = {
  appService: AppService;
  envConfig: EnvConfigType;
  title: string;
  isLoggedIn: boolean;
  startIndex?: number;
};

const createSession = (book: Book, appService: AppService) => {
  const controller = new AbortController();
  let pdf: Promise<BookDoc> | undefined;
  let path: Promise<string | null> | undefined;
  const loadPdf = () =>
    (pdf ??= (async () => {
      const { DocumentLoader } = await import('@/libs/document');
      const { file } = await appService.loadBookContent(book);
      return (await new DocumentLoader(file).open()).book;
    })());
  const pages = createPdfEbookPages(
    async (index) => {
      await waitForPdfEbookResume(book.hash);
      const filePath = await (path ??= appService.resolveNativeBookFilePath(book));
      if (!filePath) throw new Error('The PDF file is not available locally.');
      return invoke<PdfPageBlock[]>('read_pdf_reflow_page', { filePath, pageNumber: index + 1 });
    },
    async (index) => (await loadPdf()).getPageThumbnail?.(index, 2400) ?? null,
    controller.signal,
  );
  return {
    loadPdf,
    pages,
    signal: controller.signal,
    dispose: () => {
      controller.abort();
      void pdf?.then((doc) => doc.destroy?.()).catch(() => {});
    },
  };
};

const sessions = new Map<string, ReturnType<typeof createSession>>();
const jobs = new Map<string, Promise<void>>();

export function startPdfEbookTask(book: Book, options: TaskOptions) {
  ensurePdfEbookTask(book.hash, book.pageCount ?? 0);
  const session = sessions.get(book.hash) ?? createSession(book, options.appService);
  sessions.set(book.hash, session);
  if (jobs.has(book.hash) || readTask(book.hash)?.status !== 'running') return session.pages;

  const run = async () => {
    const { appService, envConfig, title } = options;
    const { library, updateBooks } = useLibraryStore.getState();
    if (readTask(book.hash)?.status === 'complete') return;
    const existing = findPdfEbook(book, library);
    if (existing) {
      updatePdfEbookTask(book.hash, { status: 'complete', ebookHash: existing.hash });
      return;
    }
    await waitForPdfEbookResume(book.hash);
    const settings = useSettingsStore.getState().settings;
    const state = () => useBookDataStore.getState().getConfig(book.hash);
    const config = await appService.loadBookConfig(book, settings);
    const pdf = await session.loadPdf();
    const total = pdf.sections.length;
    if (!total) throw new Error('The PDF has no pages');
    const index = options.startIndex ?? (pdfEbookPage(config.location, total) ?? 1) - 1;
    updatePdfEbookTask(book.hash, { total });
    const cover = appService
      .readFile(getCoverFilename(book), 'Books', 'binary')
      .then((bytes) => {
        if (typeof bytes === 'string') throw new Error('Invalid cover');
        const header = new Uint8Array(bytes);
        const mime = header[0] === 0xff && header[1] === 0xd8 ? 'image/jpeg' : 'image/png';
        return new Blob([bytes], { type: mime });
      })
      .catch(() => pdf.getCover())
      .catch(() => null);
    const epub = await buildPdfEbook(
      { sourceHash: book.hash, title, author: book.author, language: book.primaryLanguage || 'zh' },
      total,
      Math.max(0, Math.min(total - 1, index)),
      async (page) => {
        await waitForPdfEbookResume(book.hash);
        const result = await session.pages(page);
        await waitForPdfEbookResume(book.hash);
        return result;
      },
      cover,
      session.signal,
      (done) =>
        updatePdfEbookTask(book.hash, { done: Math.max(done, readTask(book.hash)?.done ?? 0) }),
    );
    await waitForPdfEbookResume(book.hash);
    const latest = useLibraryStore.getState().library;
    const sourceBook = latest.find((item) => item.hash === book.hash);
    if (!sourceBook || sourceBook.deletedAt) return;
    let ebook = findPdfEbook(book, latest);
    if (!ebook) {
      const file = new File([epub], `${title}.epub`, { type: 'application/epub+zip' });
      ebook = (await appService.importBook(file, latest)) ?? undefined;
      if (!ebook) throw new Error('Unable to import the generated EPUB');
      const storedSource = await appService.loadBookConfig(book, settings);
      const liveSource = state();
      const source =
        liveSource && liveSource.updatedAt >= storedSource.updatedAt ? liveSource : storedSource;
      const location = mapPdfEbookPosition(source.location, source.pdfEbookDraftLocation, total);
      if (location) {
        const current = await appService.loadBookConfig(ebook, settings);
        await appService.saveBookConfig(
          ebook,
          { ...current, location, updatedAt: source.updatedAt },
          settings,
        );
      }
      await updateBooks(envConfig, [ebook]);
    }
    updatePdfEbookTask(book.hash, { status: 'complete', done: total, ebookHash: ebook.hash });
    if (
      options.isLoggedIn &&
      !ebook.uploadedAt &&
      settings.syncCategories?.book !== false &&
      isReadestCloudStorageActive(settings)
    ) {
      transferManager.queueUpload(ebook);
    }
  };
  const promise = (
    typeof navigator !== 'undefined' && navigator.locks
      ? navigator.locks.request(prefix + book.hash, run)
      : run()
  )
    .catch((error) => {
      console.warn('Could not generate PDF ebook', error);
      updatePdfEbookTask(book.hash, { status: 'failed' });
    })
    .finally(() => {
      jobs.delete(book.hash);
      sessions.delete(book.hash);
      session.dispose();
    });
  jobs.set(book.hash, promise);
  return session.pages;
}
