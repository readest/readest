import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Book, BookConfig } from '@/types/book';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));
const envMock = vi.hoisted(() => ({ appService: undefined as unknown }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => envMock }));
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: vi.fn() }));
vi.mock('@/libs/storage', () => ({
  downloadFile: vi.fn(),
  uploadFile: vi.fn(),
  deleteFile: vi.fn(),
  createProgressHandler: vi.fn(),
  batchGetDownloadUrls: vi.fn(),
}));

import ComicFolder from '@/app/library/components/ComicFolder';
import ImportMenu from '@/app/library/components/ImportMenu';
import { DocumentLoader } from '@/libs/document';
import { BaseAppService } from '@/services/appService';
import { buildBookLookupIndex } from '@/services/bookService';
import { useLibraryStore } from '@/store/libraryStore';
import { getConfigFilename } from '@/utils/book';

/** The real import code on an in-memory Books folder. */
class TestAppService extends BaseAppService {
  files = new Map<string, File | string>();
  protected fs = {
    openFile: async (path: string) => this.files.get(path) as File,
    readFile: async (path: string) => this.files.get(path) as string,
    writeFile: async (path: string, _base: string, content: File | string) => {
      this.files.set(path, content);
    },
    copyFile: vi.fn(),
    removeFile: async (path: string) => {
      this.files.delete(path);
    },
    readDir: async () => [],
    createDir: vi.fn(),
    removeDir: async (dir: string) => {
      for (const path of [...this.files.keys()]) {
        if (path.startsWith(`${dir}/`)) this.files.delete(path);
      }
    },
    exists: async (path: string) =>
      [...this.files.keys()].some((file) => file === path || file.startsWith(`${path}/`)),
    stats: async (path: string) => ({ size: (this.files.get(path) as File).size }),
    resolvePath: vi.fn(),
    getURL: vi.fn(),
    getBlobURL: vi.fn().mockResolvedValue(''),
    getImageURL: vi.fn(),
    getPrefix: vi.fn(),
  } as unknown as BaseAppService['fs'];

  protected resolvePath() {
    return { baseDir: 0, basePrefix: async () => '', fp: '', base: 'Books' as const };
  }
  async init() {}
  async setCustomRootDir() {}
  selectDirectory = async () => '';
  selectFiles = async () => [];
  saveFile = async () => false;
  saveImageToGallery = async () => false;
  ask = async () => false;
  openDatabase = async () => ({}) as ReturnType<BaseAppService['openDatabase']>;
  async createWindow() {}
  getCacheDir = async () => '';
  async clearWebviewCache() {}
  async showNotification() {}
}

/** An image of `kb` kilobytes whose bytes depend on its name. */
const page = (path: string, kb = 1, folder = 'Chapter 1') => {
  const bytes = new Uint8Array(kb * 1024).fill([...path].reduce((n, c) => n + c.charCodeAt(0), 0));
  const file = new File([bytes], path.split('/').pop()!, { type: 'image/jpeg' });
  Object.defineProperty(file, 'webkitRelativePath', { value: `${folder}/${path}` });
  return file;
};
const numbered = (from: number, to: number, kb?: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => page(`${from + i}.jpg`, kb));

let service: TestAppService;
let library: Book[];
const onImport = vi.fn(async (archive: File, _isReconnect: boolean) => {
  const book = await service.importBook(archive, library, {
    lookupIndex: buildBookLookupIndex(library),
  });
  useLibraryStore.setState({ library: [...library] });
  return !!book;
});

const pick = (files: File[]) => {
  const input = document.querySelector<HTMLInputElement>('input[type=file]')!;
  fireEvent.change(input, { target: { files } });
};
const importPicked = async () => {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /^Import · / }));
  });
  await waitFor(() => {
    const button = screen.queryByRole<HTMLButtonElement>('button', { name: /^Import · / });
    expect(!button || !button.disabled || screen.queryByRole('alert')).toBeTruthy();
  });
};
const importNew = async (files: File[]) => {
  pick(files);
  await importPicked();
  return library.at(-1)!;
};
const reconnect = async (book: Book, files: File[]) => {
  pick(files);
  fireEvent.change(screen.getByLabelText('Reconnect Folder'), { target: { value: book.hash } });
  await importPicked();
};

const live = () => library.filter((book) => !book.deletedAt);
const readConfig = (book: Book): BookConfig =>
  JSON.parse(service.files.get(getConfigFilename(book)) as string);
const pageNames = async (book: Book) => {
  const { file } = await service.loadBookContent(book);
  return (await new DocumentLoader(file).open()).book.sections.map((section) => section.id);
};
const cfi = (pageNumber: number, rest = '') => `epubcfi(/6/${pageNumber * 2}${rest})`;
/** Read to `pageNumber` and bookmark it. */
const readTo = (book: Book, pageNumber: number, total: number) => {
  book.progress = [pageNumber, total];
  const config = {
    updatedAt: 1000,
    location: cfi(pageNumber),
    progress: [pageNumber, total],
    booknotes: [
      { id: 'mark', type: 'bookmark', cfi: cfi(pageNumber, '!/4/2'), note: '', page: pageNumber },
      { id: 'first', type: 'bookmark', cfi: cfi(1), note: '', page: 1 },
    ].map((note) => ({ ...note, createdAt: 1000, updatedAt: 1000 })),
    widePages: ['1.jpg'],
  };
  service.files.set(getConfigFilename(book), JSON.stringify(config));
};

beforeEach(() => {
  service = new TestAppService();
  envMock.appService = service;
  library = [];
  useLibraryStore.setState({ library });
  onImport.mockClear();
  render(<ComicFolder onImport={onImport} />);
});
afterEach(cleanup);

describe('From Image Folder (#9245)', () => {
  it('opens the images as one comic in page order', async () => {
    const book = await importNew(
      ['10.jpg', '2.jpg', 'notes.txt', '.hidden.jpg', '__MACOSX/2.jpg', 'extra/1.PNG'].map((name) =>
        page(name),
      ),
    );

    expect([...document.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
      '2.jpg',
      '10.jpg',
      'extra/1.PNG',
    ]);
    expect(book).toMatchObject({ format: 'CBZ', title: 'Chapter 1', pageCount: 3 });
    expect(await pageNames(book)).toEqual(['2.jpg', '10.jpg', 'extra/1.PNG']);
  });

  it('says so when the folder has no images', () => {
    pick([page('notes.txt')]);
    expect(screen.getByRole('alert').textContent).toBe('No supported images found.');
  });

  it('keeps two folders with the same name as two comics', async () => {
    const first = await importNew([page('1.jpg'), page('2.jpg')]);
    const second = await importNew([page('a.jpg'), page('b.jpg')]);

    expect(live()).toHaveLength(2);
    expect(await pageNames(first)).toEqual(['1.jpg', '2.jpg']);
    expect(await pageNames(second)).toEqual(['a.jpg', 'b.jpg']);
  });

  it('follows the bookmarked image when a page is added before it', async () => {
    const book = await importNew([page('1.jpg'), page('3.jpg')]);
    readTo(book, 2, 2);
    await reconnect(book, [page('1.jpg'), page('2.jpg'), page('3.jpg')]);

    expect(live()).toEqual([book]);
    expect(onImport).toHaveBeenLastCalledWith(expect.any(File), true);
    const config = readConfig(book);
    expect(config.location).toBe(cfi(3));
    expect(config.progress).toEqual([3, 3]);
    expect(book.progress).toEqual([3, 3]);
    const [mark, first] = config.booknotes!;
    expect(mark).toMatchObject({ cfi: cfi(3, '!/4/2'), page: 3 });
    // Moved, so it beats the copy synced at the old page; the other did not move.
    expect(mark!.updatedAt).toBeGreaterThan(1000);
    expect(first).toMatchObject({ cfi: cfi(1), page: 1, updatedAt: 1000 });
    expect(config.widePages).toBeUndefined();
  });

  it('follows the bookmarked image when the added page misses every hash sample', async () => {
    // 3 MB of pages: partialMD5 last samples the file at 1 MB, before page 21.
    const book = await importNew([...numbered(1, 20, 100), ...numbered(22, 30, 100)]);
    const hash = book.hash;
    readTo(book, 25, 29);
    await reconnect(book, numbered(1, 30, 100));

    expect(book.hash).not.toBe(hash);
    expect(readConfig(book).location).toBe(cfi(26));
    expect(await pageNames(book)).toHaveLength(30);
  });

  it('refuses a folder without the original pages', async () => {
    const book = await importNew([page('1.jpg'), page('2.jpg')]);
    onImport.mockClear();
    await reconnect(book, [page('2.jpg'), page('3.jpg')]);

    expect(screen.getByRole('alert').textContent).toContain('Some original pages are missing.');
    expect(onImport).not.toHaveBeenCalled();
    expect(await pageNames(book)).toEqual(['1.jpg', '2.jpg']);
  });

  it('brings back a comic removed from the device, but not with other pages', async () => {
    const book = await importNew([page('1.jpg'), page('3.jpg')]);
    readTo(book, 2, 2);
    const archive = [...service.files.keys()].find((path) => path.endsWith('.cbz'))!;
    service.files.delete(archive);

    await reconnect(book, [page('1.jpg'), page('2.jpg'), page('3.jpg')]);
    expect(screen.getByRole('alert').textContent).toBe(
      'Download this comic before changing its pages.',
    );
    expect(readConfig(book).location).toBe(cfi(2));

    await reconnect(book, [page('1.jpg', 1, 'Copy'), page('3.jpg', 1, 'Copy')]);
    expect(live()).toEqual([book]);
    expect(await pageNames(book)).toEqual(['1.jpg', '3.jpg']);
    expect(readConfig(book).location).toBe(cfi(2));
  });
});

describe('the import menu', () => {
  const renderMenu = (isMobileApp: boolean) => {
    envMock.appService = { isMobileApp };
    render(
      <ImportMenu
        onImportBooksFromFiles={vi.fn()}
        onOpenCatalogManager={vi.fn()}
        onOpenFeeds={vi.fn()}
      />,
    );
  };
  beforeEach(() => {
    Object.defineProperty(HTMLInputElement.prototype, 'webkitdirectory', {
      value: false,
      configurable: true,
    });
  });
  afterEach(() => {
    delete (HTMLInputElement.prototype as Partial<HTMLInputElement>).webkitdirectory;
  });

  it('offers an image folder where the picker can choose one', () => {
    renderMenu(false);
    const labels = screen.getAllByRole('menuitem').map((item) => item.textContent);
    expect(labels).toContain('From Image Folder');
    const input = document.querySelector<HTMLInputElement>('input[type=file]')!;
    const click = vi.spyOn(input, 'click');
    fireEvent.click(screen.getByRole('menuitem', { name: 'From Image Folder' }));
    // Within the click: a browser opens the picker only for a user's action.
    expect(click).toHaveBeenCalledTimes(1);
  });

  it('leaves it out of the mobile apps', () => {
    renderMenu(true);
    const labels = screen.getAllByRole('menuitem').map((item) => item.textContent);
    expect(labels).not.toContain('From Image Folder');
  });
});
