import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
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
import { eventDispatcher } from '@/utils/event';

// Each test packs, imports and reads back whole comics, which takes several
// times longer on a busy machine, so give the tests and their waits room.
vi.setConfig({ testTimeout: 15_000 });
configure({ asyncUtilTimeout: 5_000 });

/** The real import code on an in-memory Books folder. */
class TestAppService extends BaseAppService {
  files = new Map<string, File | string>();
  protected fs = {
    openFile: async (path: string) => {
      const file = this.files.get(path);
      if (!file) throw new Error(`No file at ${path}`);
      // Covers are written as bytes.
      return file instanceof File ? file : new File([file], path);
    },
    readFile: async (path: string) => this.files.get(path) as string,
    writeFile: async (path: string, _base: string, content: File | string) => {
      this.files.set(path, content);
    },
    copyFile: vi.fn(),
    removeFile: async (path: string) => {
      this.files.delete(path);
    },
    readDir: async (dir: string) =>
      [...this.files.keys()]
        .filter((path) => path.startsWith(dir))
        .map((path) => ({ path: path.slice(dir.length + 1), size: 0 })),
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
  const button = screen.getByRole<HTMLButtonElement>('button', { name: /^Import · / });
  await act(async () => {
    fireEvent.click(button);
  });
  // Not a role query: each one reads the whole dialog, slowing the import it waits for.
  const dialog = button.closest('dialog')!;
  await waitFor(() => expect(dialog.open && button.disabled).toBe(false));
};
/** The page list, which goes away soon after an import closes the dialog. */
const listedPages = () => [...document.querySelectorAll('li')].map((li) => li.textContent);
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
    pick(
      [
        '10.jpg',
        '2.jpg',
        'notes.txt',
        '.hidden.jpg',
        '.thumbnails/1.jpg',
        'extra/.sync/Archive/1.jpg',
        '__MACOSX/2.jpg',
        'extra/1.PNG',
      ].map((name) => page(name)),
    );

    expect(listedPages()).toEqual(['2.jpg', '10.jpg', 'extra/1.PNG']);

    await importPicked();
    const book = library.at(-1)!;
    expect(book).toMatchObject({ format: 'CBZ', title: 'Chapter 1', pageCount: 3 });
    expect(await pageNames(book)).toEqual(['2.jpg', '10.jpg', 'extra/1.PNG']);
  });

  it('says so when the folder has no images', () => {
    pick([page('notes.txt')]);
    expect(screen.getByRole('alert').textContent).toBe('No supported images found.');
  });

  it('stays closed when the browser hands over nothing, as after Cancel', () => {
    pick([]);
    expect(document.querySelector('dialog')?.open ?? false).toBe(false);
    expect(screen.queryByRole('alert')).toBeNull();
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

  it('keeps the details edited in Book Details', async () => {
    const book = await importNew([page('1.jpg'), page('3.jpg')]);
    const edited = { title: 'Berserk, Ch. 1', author: 'Kentaro Miura' };
    const original = { title: 'Chapter 1', author: '', series: null };
    const metadata = { ...book.metadata, ...edited, series: 'Berserk', original };
    Object.assign(book, edited, { metadata });

    for (const names of [
      ['1.jpg', '3.jpg'],
      ['1.jpg', '2.jpg', '3.jpg'],
    ]) {
      await reconnect(
        book,
        names.map((name) => page(name)),
      );
      expect(live()).toEqual([book]);
      expect(book).toMatchObject({ ...edited, pageCount: names.length });
      expect(book.metadata).toEqual(metadata);
    }
  });

  it('reconnects a comic that file sync brought from another device', async () => {
    const folder = (...names: string[]) => names.map((name) => page(name, 1, ' Saga #12'));
    const book = await importNew(folder('1.jpg', '3.jpg'));
    const { hash } = book;
    readTo(book, 2, 2);
    // Trimmed on import, and file sync names it after the upload, which can't hold a #.
    expect(book.sourceTitle).toBe('Saga #12');
    book.sourceTitle = 'Saga _12';

    await reconnect(book, folder('1.jpg', '3.jpg'));
    expect(book.hash).toBe(hash);
    await reconnect(book, folder('1.jpg', '2.jpg', '3.jpg'));
    expect(live()).toEqual([book]);
    expect(readConfig(book).location).toBe(cfi(3));
  });

  it('reads a page name that starts with a space as the archive stores it', async () => {
    pick([page(' cover.jpg'), page('1.jpg')]);
    const listed = listedPages();
    await importPicked();
    const book = library.at(-1)!;
    expect(await pageNames(book)).toEqual(listed);

    await reconnect(book, [page(' cover.jpg'), page('1.jpg'), page('2.jpg')]);
    expect(await pageNames(book)).toHaveLength(3);
  });

  it('stays open on Escape while it imports', async () => {
    let finish = (_imported: boolean) => {};
    onImport.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    pick([page('1.jpg')]);
    fireEvent.click(screen.getByRole('button', { name: /^Import · / }));
    await waitFor(() => expect(onImport).toHaveBeenCalled());

    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    await act(async () => finish(false));
    expect(screen.getByRole('alert').textContent).toBe('Failed to import book.');

    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('From Image Folder in the desktop app', () => {
  const pickInApp = async (folder: string | null) => {
    service.isDesktopApp = true;
    service.selectDirectory = async () => folder as string;
    const click = vi.spyOn(document.querySelector<HTMLInputElement>('input[type=file]')!, 'click');
    await act(() => eventDispatcher.dispatch('pick-comic-folder'));
    // For the page's own file input, Chromium asks to "upload" the pictures.
    expect(click).not.toHaveBeenCalled();
  };

  // It stays open with an error when an import fails.
  const expectClosed = () => expect(document.querySelector('dialog')?.open ?? false).toBe(false);

  it.each([
    ['/pics/Chapter 1', '/'],
    ['C:\\pics\\Chapter 1', '\\'],
  ])('imports %s from the folder picker of the app', async (folder, sep) => {
    for (const name of ['10.jpg', '2.jpg', 'notes.txt', '.hidden.jpg', `extra${sep}1.PNG`]) {
      service.files.set(folder + sep + name, page(name));
    }
    await pickInApp(folder);
    expect(listedPages()).toEqual(['2.jpg', '10.jpg', 'extra/1.PNG']);

    await importPicked();
    const book = library.at(-1)!;
    expect(book).toMatchObject({ format: 'CBZ', title: 'Chapter 1', pageCount: 3 });
    expect(await pageNames(book)).toEqual(['2.jpg', '10.jpg', 'extra/1.PNG']);
  });

  it('takes a backslash in a name as it is outside Windows', async () => {
    const folder = '/pics/Saga\\12';
    for (const name of ['extra/1.jpg', 'extra\\1.jpg']) {
      service.files.set(`${folder}/${name}`, page(name));
    }
    await pickInApp(folder);
    await importPicked();
    const book = library.at(-1)!;
    expect(book).toMatchObject({ title: 'Saga\\12', pageCount: 2 });
    expect((await pageNames(book)).sort()).toEqual(['extra/1.jpg', 'extra\\1.jpg']);

    // The same pages again make the same comic, not a second one.
    await pickInApp(folder);
    fireEvent.change(screen.getByLabelText('Reconnect Folder'), { target: { value: book.hash } });
    await importPicked();
    expectClosed();
    expect(live()).toEqual([book]);
  });

  it('makes the same comic as the browser does from the same folder', async () => {
    const book = await importNew([page('1.jpg'), page('2.jpg')]);
    for (const name of ['1.jpg', '2.jpg']) service.files.set(`/pics/Chapter 1/${name}`, page(name));
    await pickInApp('/pics/Chapter 1');
    fireEvent.change(screen.getByLabelText('Reconnect Folder'), { target: { value: book.hash } });
    await importPicked();
    expectClosed();
    expect(live()).toEqual([book]);
    const [first, again] = onImport.mock.calls.map(([archive]) => archive);
    expect(new Uint8Array(await again!.arrayBuffer())).toEqual(
      new Uint8Array(await first!.arrayBuffer()),
    );
  });

  it('stays closed when the picker is cancelled', async () => {
    await pickInApp(null);
    expectClosed();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says so when the folder cannot be read', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    service.readDirectory = async () => {
      throw new Error('denied');
    };
    const toast = vi.fn();
    eventDispatcher.on('toast', toast);
    await pickInApp('/pics/locked');
    eventDispatcher.off('toast', toast);
    expect(toast.mock.calls[0]![0].detail).toMatchObject({
      type: 'error',
      message: expect.stringContaining("Couldn't read this folder."),
    });
    expectClosed();
  });
});

describe('the import menu', () => {
  const renderMenu = (isMobile: boolean) => {
    envMock.appService = { isMobile, isMobileApp: false };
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

  it('leaves it out on phones and tablets, in a browser too', () => {
    renderMenu(true);
    const labels = screen.getAllByRole('menuitem').map((item) => item.textContent);
    expect(labels).not.toContain('From Image Folder');
  });
});
