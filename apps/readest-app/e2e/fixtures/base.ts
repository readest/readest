import { test as base, expect } from '@playwright/test';
import { LibraryPage } from '../pages/LibraryPage';
import { ReaderPage } from '../pages/ReaderPage';
import { SAMPLE_EPUB } from './books';
import { type ReaderMode, saveViewSettings } from './modes';

type Fixtures = {
  /**
   * Imports a book (the sample EPUB by default), opens it, and returns a
   * {@link ReaderPage} that is ready to interact with.
   */
  openBook: (filePath?: string) => Promise<ReaderPage>;
  /** Opens a mode's book in that mode, on prose, and checks the mode is on. */
  openMode: (mode: ReaderMode) => Promise<ReaderPage>;
};

/**
 * Base test fixture for the web e2e lane.
 *
 * - Overrides `page` to suppress the demo-book auto-import that `useDemoBooks`
 *   performs on a fresh web session (see `src/app/library/hooks/useDemoBooks.ts`),
 *   so every test starts from a deterministic empty library.
 * - Adds the `openBook` action fixture so reading/annotation specs do not
 *   repeat the import-and-open boilerplate.
 */
export const test = base.extend<Fixtures>({
  page: async ({ page }, use) => {
    await page.addInitScript(() => {
      try {
        window.localStorage.setItem('demoBooksFetched', 'true');
      } catch {
        // localStorage may be unavailable in some contexts; ignore.
      }
    });
    await use(page);
  },
  openBook: async ({ page }, use) => {
    await use(async (filePath = SAMPLE_EPUB) => {
      const library = new LibraryPage(page);
      await library.goto();
      await library.importBook(filePath);
      await expect(library.bookCards()).toHaveCount(1);
      await library.openFirstBook();

      const reader = new ReaderPage(page);
      await reader.waitForReady();
      return reader;
    });
  },
  openMode: async ({ page }, use) => {
    await use(async ({ book, section, proof, view, storage, viewport }) => {
      if (viewport) await page.setViewportSize(viewport);
      await page.addInitScript(
        (entries) => {
          for (const [key, value] of entries) window.localStorage.setItem(key, value);
        },
        Object.entries(storage ?? {}),
      );
      const library = new LibraryPage(page);
      await library.goto();
      await library.importBook(book);
      await expect.poll(async () => (await library.savedBooks()).length).toBe(1);
      const [saved] = await library.savedBooks();
      if (view) await saveViewSettings(page, view);
      // By its URL: a mode can translate the labels the library is driven by.
      await page.goto(`/reader/${saved!.hash}`);

      const reader = new ReaderPage(page);
      await reader.waitForReady();
      await reader.openSection(section);
      await expect(page.locator(proof), 'the mode is on').toBeAttached();
      return reader;
    });
  },
});

export { expect };
