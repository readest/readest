// @vitest-environment node
import { describe, test, expect, beforeEach, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { CalibreCorruptMetadata, prepareCalibreEpub } from '@/services/calibreEpub';
import { message } from '@tauri-apps/plugin-dialog';
import { CalibreSaveCancelled, rememberCalibreIdentity } from '@/services/calibreLocal';

vi.mock('@/services/calibreEpub', async (original) => ({
  ...(await original<typeof import('@/services/calibreEpub')>()),
  prepareCalibreEpub: vi.fn().mockResolvedValue(null),
}));

vi.mock('@tauri-apps/plugin-dialog', () => ({ message: vi.fn() }));

vi.mock('@tauri-apps/api/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tauri-apps/api/core')>()),
  invoke: vi.fn(),
}));

vi.mock('@/services/environment', () => ({
  isTauriAppPlatform: () => false,
  isWebAppPlatform: () => false,
}));

import {
  saveBookMetadataEdit,
  saveBookTagEdits,
  saveKOSyncFilename,
} from '@/services/bookMetadataEdit';
import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useBookDataStore } from '@/store/bookDataStore';
import type { Book } from '@/types/book';
import type { BookMetadata } from '@/libs/document';
import type { EnvConfigType } from '@/services/environment';
import type { AppService } from '@/types/system';

const makeBook = (overrides: Partial<Book> = {}): Book => ({
  hash: 'h1',
  format: 'EPUB',
  title: 'Old Title',
  author: 'Author',
  tags: ['obsidian-pending'],
  createdAt: 1,
  updatedAt: 2,
  ...overrides,
});

const metadata: BookMetadata = { title: 'New Title', author: 'Author', language: 'en' };

describe('saveBookMetadataEdit (#6584)', () => {
  let appService: Partial<AppService>;
  let envConfig: EnvConfigType;

  beforeEach(() => {
    useSettingsStore.setState({
      settings: {} as ReturnType<typeof useSettingsStore.getState>['settings'],
    });
    vi.mocked(invoke).mockReset();
    vi.mocked(message).mockReset();
    const staged = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => staged.get(key) ?? null,
      setItem: (key: string, value: string) => staged.set(key, value),
    });
    appService = {
      saveLibraryBooks: vi.fn().mockResolvedValue(undefined),
      openFile: vi.fn().mockResolvedValue(new File([], 'Book.epub')),
      updateCoverImage: vi.fn().mockResolvedValue(undefined),
      computeCoverHash: vi.fn().mockResolvedValue(null),
    };
    envConfig = { getAppService: vi.fn().mockResolvedValue(appService as AppService) };
    useLibraryStore.getState().setLibrary([makeBook()]);
    useBookDataStore.setState({ booksData: {} });
  });

  test('persists the edited tags and metadata to the library', async () => {
    await saveBookMetadataEdit(envConfig, makeBook(), { ...metadata }, ['read'], false);

    const saved = useLibraryStore.getState().library[0]!;
    expect(saved.tags).toEqual(['read']);
    expect(saved.title).toBe('New Title');
    expect(appService.saveLibraryBooks).toHaveBeenCalledWith([saved]);
  });

  test('edits the library entry, not the stale snapshot the reader holds', async () => {
    useLibraryStore.getState().setLibrary([makeBook({ updatedAt: 500, readingStatus: 'reading' })]);

    await saveBookMetadataEdit(envConfig, makeBook(), { ...metadata }, [], false);

    const saved = useLibraryStore.getState().library[0]!;
    expect(saved.updatedAt).toBe(500);
    expect(saved.readingStatus).toBe('reading');
  });

  const linkCalibreBook = (overrides: Partial<Book> = {}) => {
    rememberCalibreIdentity('/calibre', 'calibre-library');
    Object.assign(appService, { appPlatform: 'tauri', isIOSApp: false });
    useSettingsStore.getState().setSettings({
      ...useSettingsStore.getState().settings,
      calibreLibraryEnabled: true,
      calibreLibraryFolder: '/calibre',
    });
    const book = makeBook({
      filePath: '/calibre/Author/Book (1)/Book.epub',
      calibreUuid: 'calibre-book',
      metadata: { title: 'Old Title', author: 'Author', language: 'en' },
      calibreMetadataBaseline: JSON.stringify(['Old Title', 'Author', ['obsidian-pending']]),
      ...overrides,
    });
    useLibraryStore.getState().setLibrary([book]);
    return book;
  };

  test.each([
    'EPUB',
    'PDF',
  ] as const)('keeps linked %s title and author overrides in Readest', async (format) => {
    const book = linkCalibreBook({
      format,
      filePath: `/calibre/Author/Book (1)/Book.${format.toLowerCase()}`,
    });
    vi.mocked(invoke).mockResolvedValue({ status: 'applied', tags: book.tags });

    await saveBookMetadataEdit(
      envConfig,
      book,
      { ...metadata, author: 'Changed Author' },
      book.tags!,
      false,
    );

    expect(appService.openFile).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
    expect(useLibraryStore.getState().library[0]).toMatchObject({
      title: 'New Title',
      author: 'Changed Author',
      calibreMetadataBaseline: book.calibreMetadataBaseline,
    });
  });

  test('bulk Tag Books writes through for linked books and keeps unlinked and unselected behavior', async () => {
    const linked = linkCalibreBook({ updatedAt: 55, groupName: 'Logical shelf' });
    const unlinked = makeBook({ hash: 'unlinked', tags: ['standalone'] });
    const untouched = makeBook({ hash: 'untouched' });
    useLibraryStore.getState().setLibrary([linked, unlinked, untouched]);
    vi.mocked(invoke).mockResolvedValue({ status: 'applied', tags: ['new', 'obsidian-pending'] });

    const result = await saveBookTagEdits(
      envConfig,
      appService as AppService,
      [linked.hash, unlinked.hash],
      {
        add: ['new'],
        remove: [],
      },
    );

    expect(result).toEqual({ applied: true, cancelled: false, failed: false });
    expect(invoke).toHaveBeenCalledExactlyOnceWith(
      'write_calibre_tags',
      expect.objectContaining({ uuid: 'calibre-book', tags: ['obsidian-pending', 'new'] }),
    );
    expect(useLibraryStore.getState().library).toEqual([
      expect.objectContaining({
        tags: ['new', 'obsidian-pending'],
        updatedAt: 55,
        groupName: 'Logical shelf',
      }),
      expect.objectContaining({ tags: ['standalone', 'new'] }),
      untouched,
    ]);
    expect(JSON.parse(localStorage.getItem('StagedChanges')!)).toEqual({ entries: [] });
  });

  test('a bulk request never uploads an older unstaged Readest-only tag', async () => {
    const linked = linkCalibreBook({ tags: ['old-local-only'] });
    vi.mocked(invoke).mockResolvedValue({
      status: 'applied',
      tags: ['add-this', 'obsidian-pending'],
    });

    await saveBookTagEdits(envConfig, appService as AppService, [linked.hash], {
      add: ['add-this'],
      remove: [],
    });

    expect(invoke).toHaveBeenCalledExactlyOnceWith(
      'write_calibre_tags',
      expect.objectContaining({ tags: ['obsidian-pending', 'add-this'] }),
    );
  });

  test('bulk conflict rebases only the requested tag delta and updates the EPUB subjects to match', async () => {
    const linked = linkCalibreBook();
    vi.mocked(invoke)
      .mockResolvedValueOnce({ status: 'conflict', tags: ['obsidian-pending', 'new-from-calibre'] })
      .mockResolvedValueOnce({ status: 'applied', tags: ['new-from-calibre', 'new-local'] });
    vi.mocked(message).mockResolvedValue('Trust Local');
    vi.mocked(prepareCalibreEpub).mockClear();

    await saveBookTagEdits(envConfig, appService as AppService, [linked.hash], {
      add: ['new-local'],
      remove: ['obsidian-pending'],
    });

    expect(invoke).toHaveBeenLastCalledWith(
      'write_calibre_tags',
      expect.objectContaining({
        expectedTags: ['obsidian-pending', 'new-from-calibre'],
        tags: ['new-from-calibre', 'new-local'],
      }),
    );
    expect(prepareCalibreEpub).toHaveBeenLastCalledWith(expect.anything(), {
      subject: ['new-from-calibre', 'new-local'],
    });
    expect(useLibraryStore.getState().library[0]?.tags).toEqual(['new-from-calibre', 'new-local']);
  });

  test('cancelling a linked tag conflict does not change it or stop the other selected book', async () => {
    const linked = linkCalibreBook();
    const sibling = makeBook({ hash: 'sibling' });
    useLibraryStore.getState().setLibrary([linked, sibling]);
    vi.mocked(invoke).mockResolvedValueOnce({ status: 'conflict', tags: ['remote'] });
    vi.mocked(message).mockResolvedValue('Cancel');

    await expect(
      saveBookTagEdits(envConfig, appService as AppService, [linked.hash, sibling.hash], {
        add: ['new'],
        remove: [],
      }),
    ).resolves.toEqual({ applied: true, cancelled: true, failed: false });
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(useLibraryStore.getState().library[0]).toBe(linked);
    expect(useLibraryStore.getState().library[1]?.tags).toEqual(['obsidian-pending', 'new']);
  });

  test('writes tags to the linked Calibre catalog before saving the local book', async () => {
    const book = linkCalibreBook();
    vi.mocked(invoke).mockImplementation(async () => {
      expect(JSON.parse(localStorage.getItem('StagedChanges')!).entries[0]).toMatchObject({
        source: 'local',
        field: 'tags',
        localBefore: ['obsidian-pending'],
        calibreBefore: ['obsidian-pending'],
        value: ['read'],
      });
      return { status: 'applied', tags: ['read'] };
    });

    await saveBookMetadataEdit(envConfig, book, { ...metadata }, ['read'], false);

    expect(invoke).toHaveBeenCalledWith('write_calibre_tags', {
      catalogPath: '/calibre/metadata.db',
      expectedLibraryId: 'calibre-library',
      uuid: 'calibre-book',
      expectedTags: ['obsidian-pending'],
      tags: ['read'],
    });
    expect(useLibraryStore.getState().library[0]).toMatchObject({ tags: ['read'] });
    expect(JSON.parse(useLibraryStore.getState().library[0]!.calibreMetadataBaseline!)[2]).toEqual([
      'read',
    ]);
    expect(JSON.parse(localStorage.getItem('StagedChanges')!).entries).toMatchObject([
      { source: 'local', field: 'metadata', status: 'staged' },
    ]);
  });

  test('stages publication date, language and series/index updates against the observed catalog', async () => {
    const book = linkCalibreBook({
      metadata: {
        title: 'Old Title',
        author: 'Author',
        language: 'en',
        published: '2022-05-02',
        series: 'Old',
        seriesIndex: 1.5,
      },
      calibreMetadataBaseline: JSON.stringify([
        'Old Title',
        'Author',
        ['obsidian-pending'],
        'Old',
        1.5,
        { published: '2022-05-02', language: 'eng' },
      ]),
    });
    const expected = {
      language: 'eng',
      published: '2022-05-02',
      series: 'Old',
      seriesIndex: '1.5',
    };
    const desired = {
      language: 'nld',
      published: '2024-02-29',
      series: 'New',
      seriesIndex: '2.75',
    };
    vi.mocked(invoke).mockResolvedValueOnce({
      status: 'applied',
      tags: ['obsidian-pending'],
      metadata: desired,
    });
    await saveBookMetadataEdit(
      envConfig,
      book,
      {
        ...book.metadata!,
        language: 'nl',
        published: '2024-02-29',
        series: 'New',
        seriesIndex: 2.75,
      },
      ['obsidian-pending'],
      false,
    );
    expect(invoke).toHaveBeenCalledWith(
      'write_calibre_tags',
      expect.objectContaining({ metadata: { expected, desired, preserve_tags: true } }),
    );
    expect(useLibraryStore.getState().library[0]?.metadata).toMatchObject({
      language: 'nl',
      published: '2024-02-29',
      series: 'New',
      seriesIndex: 2.75,
    });
  });
  test('retains the staged edit when Calibre changed independently', async () => {
    const book = linkCalibreBook();
    vi.mocked(invoke).mockResolvedValueOnce({ status: 'conflict', tags: ['calibre-new'] });
    vi.mocked(message).mockResolvedValue('Cancel');

    await expect(
      saveBookMetadataEdit(envConfig, book, { ...metadata }, ['read'], false),
    ).rejects.toBeInstanceOf(CalibreSaveCancelled);
    expect(message).toHaveBeenCalledWith(
      'There seems to be a sync conflict. Do you want to:\n\nRestarting the app after local changes is recommended.',
      {
        title: 'Calibre sync conflict',
        kind: 'warning',
        buttons: { yes: 'Trust Local', no: 'Trust Calibre', cancel: 'Cancel' },
      },
    );
    expect(invoke).toHaveBeenCalledTimes(1);

    expect(appService.saveLibraryBooks).not.toHaveBeenCalled();
    expect(JSON.parse(localStorage.getItem('StagedChanges')!).entries).toMatchObject([
      { source: 'local', field: 'tags', status: 'conflict', value: ['read'] },
    ]);
  });

  test.each([
    ['Trust Local', ['read']],
    ['Trust Calibre', ['calibre-new']],
  ] as const)('%s rechecks the catalog and saves the chosen tags', async (choice, tags) => {
    const book = linkCalibreBook();
    vi.mocked(invoke)
      .mockResolvedValueOnce({ status: 'conflict', tags: ['calibre-new'] })
      .mockResolvedValueOnce({ status: 'applied', tags });
    vi.mocked(message).mockResolvedValue(choice);

    await saveBookMetadataEdit(envConfig, book, { ...metadata }, ['read'], false);

    expect(invoke).toHaveBeenNthCalledWith(2, 'write_calibre_tags', {
      catalogPath: '/calibre/metadata.db',
      expectedLibraryId: 'calibre-library',
      uuid: 'calibre-book',
      expectedTags: ['calibre-new'],
      tags,
    });
    expect(useLibraryStore.getState().library[0]?.tags).toEqual(tags);
    expect(JSON.parse(localStorage.getItem('StagedChanges')!).entries).toMatchObject([
      { source: 'local', field: 'metadata', status: 'staged' },
    ]);
  });

  test('uses the editor snapshot if a sync refreshed the shelf while editing', async () => {
    const editorBook = linkCalibreBook();
    const incoming = {
      ...editorBook,
      tags: ['remote'],
      calibreMetadataBaseline: JSON.stringify(['Old Title', 'Author', ['remote']]),
    };
    useLibraryStore.getState().setLibrary([incoming]);
    vi.mocked(invoke).mockResolvedValueOnce({ status: 'conflict', tags: ['remote'] });
    vi.mocked(message).mockResolvedValue('Cancel');

    await expect(
      saveBookMetadataEdit(envConfig, editorBook, { ...metadata }, ['my edit'], false),
    ).rejects.toBeInstanceOf(CalibreSaveCancelled);
    expect(invoke).toHaveBeenCalledWith(
      'write_calibre_tags',
      expect.objectContaining({ expectedTags: ['obsidian-pending'], tags: ['my edit'] }),
    );
    expect(useLibraryStore.getState().library[0]?.tags).toEqual(['remote']);
  });

  test('writes a publisher edit without replacing tags that changed in Calibre', async () => {
    const book = linkCalibreBook({
      calibreMetadataBaseline: JSON.stringify([
        'Old Title',
        'Author',
        ['obsidian-pending'],
        null,
        null,
        { publisher: 'Old Press' },
      ]),
      metadata: { ...metadata, title: 'Old Title', publisher: 'Old Press' },
    });
    vi.mocked(invoke).mockResolvedValueOnce({
      status: 'applied',
      tags: ['external'],
      metadata: { publisher: 'New Press' },
    });

    await saveBookMetadataEdit(
      envConfig,
      book,
      { ...book.metadata!, publisher: 'New Press' },
      book.tags!,
      false,
    );

    expect(invoke).toHaveBeenCalledWith(
      'write_calibre_tags',
      expect.objectContaining({
        metadata: {
          expected: { publisher: 'Old Press' },
          desired: { publisher: 'New Press' },
          preserve_tags: true,
        },
      }),
    );
    expect(message).not.toHaveBeenCalled();
    expect(useLibraryStore.getState().library[0]).toMatchObject({
      tags: ['external'],
      metadata: { publisher: 'New Press' },
    });
  });

  test('skips corrupt EPUB metadata and asks the OS to show only the filename', async () => {
    const book = linkCalibreBook();
    vi.mocked(prepareCalibreEpub).mockRejectedValueOnce(new CalibreCorruptMetadata('Broken OPF'));
    vi.mocked(invoke).mockResolvedValueOnce(undefined);

    await expect(
      saveBookMetadataEdit(envConfig, book, { ...metadata }, ['read'], false),
    ).rejects.toBeInstanceOf(CalibreSaveCancelled);
    expect(invoke).toHaveBeenCalledExactlyOnceWith('notify_calibre_corruption', {
      filename: 'Book.epub',
    });
    expect(appService.saveLibraryBooks).not.toHaveBeenCalled();
  });

  test('passes a prepared EPUB to Calibre only through the transaction call', async () => {
    const book = linkCalibreBook();
    const copy = new Blob(['rewritten']);
    vi.mocked(prepareCalibreEpub).mockResolvedValueOnce(copy);
    appService.writeFile = vi.fn().mockResolvedValue(undefined);
    appService.resolveFilePath = vi.fn().mockImplementation(async (name) => `/Temp/${name}`);
    appService.deleteFile = vi.fn().mockResolvedValue(undefined);
    vi.mocked(invoke).mockResolvedValueOnce({ status: 'applied', tags: ['read'] });

    await saveBookMetadataEdit(envConfig, book, { ...metadata }, ['read'], false);

    const [name, args] = vi.mocked(invoke).mock.calls[0]!;
    expect(name).toBe('write_calibre_tags');
    expect(args).toMatchObject({
      epub: {
        book_path: book.filePath,
        staged_path: expect.stringMatching(/^\/Temp\/readest-calibre-.+[.]epub$/),
        expected_md5: 'd41d8cd98f00b204e9800998ecf8427e',
      },
    });
    expect(appService.deleteFile).toHaveBeenCalledWith(
      expect.stringMatching(/^readest-calibre-.+[.]epub$/),
      'Temp',
    );
  });

  test('refreshes the book held by an open reader', async () => {
    useBookDataStore.setState({
      booksData: {
        h1: {
          id: 'h1',
          book: makeBook(),
          file: null,
          config: null,
          bookDoc: null,
          isFixedLayout: false,
        },
      },
    });

    await saveBookMetadataEdit(envConfig, makeBook(), { ...metadata }, ['read'], false);

    const readerBook = useBookDataStore.getState().getBookData('h1')!.book!;
    expect(readerBook.tags).toEqual(['read']);
    expect(readerBook.title).toBe('New Title');
  });
});

describe('saveKOSyncFilename (#7864)', () => {
  let appService: Partial<AppService>;
  let envConfig: EnvConfigType;
  const readerBook = makeBook({ metadata: { ...metadata, title: 'Reader Title' } });

  beforeEach(() => {
    appService = { saveLibraryBooks: vi.fn().mockResolvedValue(undefined) };
    envConfig = { getAppService: vi.fn().mockResolvedValue(appService as AppService) };
    useLibraryStore
      .getState()
      .setLibrary([makeBook({ metadata: { ...metadata }, updatedAt: 500 })]);
    useBookDataStore.setState({
      booksData: {
        h1: {
          id: 'h1',
          book: readerBook,
          file: null,
          config: null,
          bookDoc: null,
          isFixedLayout: false,
        },
      },
    });
  });

  test('stores the name in the synced metadata of the library and the open reader', async () => {
    await saveKOSyncFilename(envConfig, readerBook, 'Author - New Title.epub');

    const saved = useLibraryStore.getState().library[0]!;
    expect(saved.metadata).toEqual({ ...metadata, kosyncFilename: 'Author - New Title.epub' });
    expect(saved.metadataUpdatedAt).toBeGreaterThan(0);
    expect(saved.updatedAt).toBe(500);
    expect(appService.saveLibraryBooks).toHaveBeenCalledWith([saved]);
    const opened = useBookDataStore.getState().getBookData('h1')!.book!;
    expect(opened.metadata?.kosyncFilename).toBe('Author - New Title.epub');
    expect(opened.metadataUpdatedAt).toBe(saved.metadataUpdatedAt);
  });

  test('the open reader keeps the later of two overlapping saves', async () => {
    let finishFirstWrite!: () => void;
    appService.saveLibraryBooks = vi
      .fn()
      .mockImplementationOnce(() => new Promise<void>((resolve) => (finishFirstWrite = resolve)))
      .mockResolvedValue(undefined);

    const first = saveKOSyncFilename(envConfig, readerBook, 'First.epub');
    const second = saveKOSyncFilename(envConfig, readerBook, 'Second.epub');
    await second;
    finishFirstWrite();
    await first;

    const opened = useBookDataStore.getState().getBookData('h1')!.book!;
    expect(opened.metadata?.kosyncFilename).toBe('Second.epub');
  });

  test('clears the name so the book follows the File Name Format again', async () => {
    await saveKOSyncFilename(envConfig, readerBook, 'Author - New Title.epub');
    await saveKOSyncFilename(envConfig, readerBook, undefined);

    const saved = useLibraryStore.getState().library[0]!;
    expect(saved.metadata).toEqual(metadata);
    expect(useBookDataStore.getState().getBookData('h1')!.book!.metadata).not.toHaveProperty(
      'kosyncFilename',
    );
  });
});
