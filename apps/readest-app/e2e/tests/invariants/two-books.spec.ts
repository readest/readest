import type { Locator, Page } from '@playwright/test';
import { expect, test } from '../../fixtures/base';
import { SAMPLE_EPUB, SAMPLE_VERTICAL_EPUB } from '../../fixtures/books';
import { unreachableControls } from '../../helpers/controls';
import { settledScreen } from '../../helpers/screen';
import { LibraryPage } from '../../pages/LibraryPage';
import { ReaderPage } from '../../pages/ReaderPage';

// With two books open, each toolbar is clear of the other book's and moves its
// own book: #9300, #9309, #9310, #9318 and #9320 in two days.

const openTwoBooks = async (page: Page) => {
  const library = new LibraryPage(page);
  await library.goto();
  await library.importBook([SAMPLE_EPUB, SAMPLE_VERTICAL_EPUB]);
  await expect.poll(async () => (await library.savedBooks()).length).toBe(2);
  const ids = (await library.savedBooks()).map(({ hash }) => hash);
  await page.goto(`/reader?ids=${ids.join('%2B')}`);
  const books = page.locator('[id^="gridcell-"]');
  await expect(books).toHaveCount(2);
  const reader = new ReaderPage(page);
  for (const book of [0, 1]) {
    await reader.openSection(3, book);
    await settledScreen(page, book);
  }
  return books;
};

/** Tap the middle of a book, which shows its toolbar. */
const showToolbar = async (page: Page, book: Locator) => {
  const box = (await book.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(book.locator('.footer-bar')).toHaveCSS('opacity', '1');
};

test('two books on a phone: each toolbar can be reached and moves its own book', async ({
  page,
}) => {
  await page.setViewportSize({ width: 393, height: 852 });
  const books = await openTwoBooks(page);

  for (const [own, other] of [
    [0, 1],
    [1, 0],
  ] as const) {
    await test.step(`book ${own + 1}`, async () => {
      const book = books.nth(own);
      const before = [await settledScreen(page, 0), await settledScreen(page, 1)];
      await showToolbar(page, book);
      for (const bar of ['.header-bar', '.footer-bar']) {
        await expect.poll(() => unreachableControls(book.locator(bar)), bar).toEqual([]);
      }
      await book.locator('.footer-bar').getByRole('button', { name: 'Table of Contents' }).click();
      const chapters = page.locator('.toc-list [role="treeitem"]');
      await chapters.filter({ hasText: /第一章|Pool of Tears/ }).click();
      await expect
        .poll(async () => (await settledScreen(page, own)).first)
        .not.toEqual(before[own]!.first);
      expect((await settledScreen(page, other)).first).toEqual(before[other]!.first);
    });
  }
});
