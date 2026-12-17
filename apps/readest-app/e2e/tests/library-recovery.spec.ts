import { createHash } from 'node:crypto';
import { expect, test } from '../fixtures/base';
import { SAMPLE_TXT } from '../fixtures/books';
import { LibraryPage } from '../pages/LibraryPage';

for (const partiallyRecovered of [false, true]) {
  test(`keeps readable books visible when recovery cannot save (earlier move completed: ${partiallyRecovered})`, async ({
    page,
  }) => {
    const library = new LibraryPage(page);
    await library.goto();
    await library.importBook(SAMPLE_TXT);
    await expect(library.bookCards()).toHaveCount(1);

    // The Books folder lives in the origin private file system (#8367).
    const readBooks = () =>
      page.evaluate(async (): Promise<{ hash: string; groupName?: string }[]> => {
        let file: File;
        try {
          const root = await navigator.storage.getDirectory();
          const books = await (await root.getDirectoryHandle('Readest')).getDirectoryHandle(
            'Books',
          );
          file = await (await books.getFileHandle('library.json')).getFile();
        } catch {
          return []; // not saved yet
        }
        return JSON.parse(await file.text());
      });
    await expect.poll(async () => (await readBooks()).length).toBe(1);
    const book = (await readBooks())[0]!;
    const key = 'readest.bookshelf.group-change.v1:readonly-e2e';
    const groupName = 'Recovered';
    const groupId = createHash('md5').update(groupName).digest('hex').slice(0, 7);
    await page.evaluate(
      ({ key, hash, groupId, groupName, partiallyRecovered, earlierGroupId }) => {
        if (partiallyRecovered)
          localStorage.setItem(
            key + ':earlier',
            JSON.stringify({
              account: '',
              createdAt: Date.now() - 1,
              before: [],
              after: [],
              books: [
                {
                  hash,
                  groupId: earlierGroupId,
                  groupName: 'Earlier',
                  groupUpdatedAt: Date.now() - 1,
                },
              ],
              rollback: false,
            }),
          );
        localStorage.setItem(
          key,
          JSON.stringify({
            account: '',
            createdAt: Date.now(),
            before: [],
            after: [],
            books: [{ hash, groupId, groupName, groupUpdatedAt: Date.now() }],
            rollback: false,
          }),
        );
        localStorage.setItem('readest.e2e.deny-library-write', 'true');
      },
      {
        key,
        hash: book.hash,
        groupId,
        groupName,
        partiallyRecovered,
        earlierGroupId: createHash('md5').update('Earlier').digest('hex').slice(0, 7),
      },
    );
    await page.addInitScript(
      ({ permittedWrites }) => {
        const createWritable = FileSystemFileHandle.prototype.createWritable;
        let writes = 0;
        FileSystemFileHandle.prototype.createWritable = function (...args) {
          if (
            localStorage.getItem('readest.e2e.deny-library-write') === 'true' &&
            (this.name === 'library.json' || this.name === 'library.json.bak') &&
            writes++ >= permittedWrites
          )
            return Promise.reject(new Error('EACCES: library is readable but not writable'));
          return createWritable.apply(this, args);
        };
      },
      { permittedWrites: partiallyRecovered ? 2 : 0 },
    );

    await page.reload();
    await expect(library.bookCards()).toHaveCount(1);
    await expect(library.emptyState).toHaveCount(0);
    expect(await page.evaluate((key) => localStorage.getItem(key), key)).toBeTruthy();
    const saved = await readBooks();
    expect(saved.map((b) => b.hash)).toEqual([book.hash]);
    if (partiallyRecovered) {
      expect(saved[0]?.groupName).toBe('Earlier');
      await expect(library.bookshelf.locator('[data-group-name="Earlier"]')).toBeVisible();
      expect(await page.evaluate((key) => localStorage.getItem(key + ':earlier'), key)).toBeNull();
    } else expect(saved[0]?.groupName).toBeUndefined();

    await page.evaluate(() => localStorage.removeItem('readest.e2e.deny-library-write'));
    await page.reload();
    await expect.poll(async () => (await readBooks())[0]?.groupName).toBe(groupName);
    await expect.poll(() => page.evaluate((key) => localStorage.getItem(key), key)).toBeNull();
    await expect(library.container).toBeVisible();
  });
}
