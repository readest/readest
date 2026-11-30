import { describe, it, expect, beforeEach } from 'vitest';
import { downloadOPDSFile } from '@/services/opds/download';
import { getLocalBookFilename } from '@/utils/book';
import { WebAppService } from '@/services/webAppService';
import { fsTests } from './suites/fs-tests';
import { libraryTests } from './suites/library-tests';
import { bookTests } from './suites/book-tests';

async function getBookFile(name: string): Promise<File> {
  const url = new URL(`../fixtures/data/${name}`, import.meta.url).href;
  const response = await fetch(url);
  const blob = await response.blob();
  return new File([blob], name, { type: blob.type });
}

/** Clear all records from the IndexedDB object store without deleting the database. */
async function clearStore() {
  return new Promise<void>((resolve, reject) => {
    const request = indexedDB.open('AppFileSystem', 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('files')) {
        db.createObjectStore('files', { keyPath: 'path' });
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction('files', 'readwrite');
      tx.objectStore('files').clear();
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
    };
    request.onerror = () => reject(request.error);
  });
}

describe('WebAppService', () => {
  let service: WebAppService;

  beforeEach(async () => {
    await clearStore();
    service = new WebAppService();
    await service.init();
  });

  it('should resolve file paths with base prefix', async () => {
    const resolved = await service.resolveFilePath('test.json', 'Books');
    expect(resolved).toBe('Readest/Books/test.json');
  });

  it('should resolve empty Data path to prefix', async () => {
    const resolved = await service.resolveFilePath('', 'Data');
    expect(resolved).toBe('Readest');
  });

  it('should set localBooksDir after init', () => {
    expect(service.localBooksDir).toBe('Readest/Books');
  });

  it.each([
    ['folder/安全 Manual.v2.pdf', undefined, '安全 Manual.v2.pdf'],
    ['folder/first\\chapter.pdf', undefined, 'first\\chapter.pdf'],
    ['folder/manual?rev1.pdf', undefined, 'manual?rev1.pdf'],
    ['folder/Report%20Final.pdf', undefined, 'Report%20Final.pdf'],
    ['folder/book.pdf', 'Original%20Name.pdf', 'Original%20Name.pdf'],
  ])('openFile returns the resolved basename for %s', async (path, name, expected) => {
    await service.fs.writeFile(path!, 'None', new ArrayBuffer(0));
    const file = await service.fs.openFile(path!, 'None', name);
    expect(file.name).toBe(expected);
  });

  it('reopens a streamed OPDS book after deleting the temporary file', async () => {
    const root = await navigator.storage.getDirectory();
    const name = 'sample-alice.epub';
    const url = new URL('../fixtures/data/sample-alice.epub', import.meta.url).href;
    const download = await downloadOPDSFile(url, {}, undefined, true);
    const source = download.blob as File;
    expect(source.name).toMatch(/^readest-opds-.*\.tmp$/);
    let savedPath: string;
    try {
      await expect(root.getFileHandle(source.name)).resolves.toBeDefined();
      const book = await service.importBook(new File([source], name), []);
      expect(book?.format).toBe('EPUB');
      savedPath = getLocalBookFilename(book!);
    } finally {
      await download.release();
    }

    await expect(root.getFileHandle(source.name)).rejects.toHaveProperty('name', 'NotFoundError');
    const persisted = await service.fs.openFile(savedPath, 'Books');
    const expected = await getBookFile(name);
    expect(await persisted.arrayBuffer()).toEqual(await expected.arrayBuffer());
  });

  fsTests(() => service);
  libraryTests(() => service);
  bookTests(() => service, getBookFile);
});
