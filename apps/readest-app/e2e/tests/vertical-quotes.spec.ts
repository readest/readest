import { expect, test } from '../fixtures/base';
import { VERTICAL_QUOTES_EPUB } from '../fixtures/books';

// Replace Quotation Marks (on by default) swaps quotes for their vertical
// forms in a vertical book; a copied selection still has the book's own (#8873).
test.describe('Vertical quotation marks', () => {
  test.beforeEach(async ({ context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  });

  for (const [selector, text] of [
    ['#nested', '他說：「外『內』外」。'],
    ['#corner', '「AI」'],
    ['#curly', '他說：“外‘內’外”。'],
  ]) {
    test(`copies ${text} as the book has it`, async ({ page, openBook }) => {
      const reader = await openBook(VERTICAL_QUOTES_EPUB);
      await reader.setWritingMode('Vertical Direction');
      // The reloaded page shows the vertical form of a curly quote.
      await expect(reader.bookElement('#curly')).toHaveText('他說：﹃外﹁內﹂外﹄。');
      await reader.selectElementText(selector);
      await page.evaluate(() => navigator.clipboard.writeText(''));
      await reader.popupTool('Copy').click();
      await expect.poll(() => reader.readClipboard()).toBe(text);
    });
  }

  // The section is prepared before it says that the book is vertical.
  test('shows the vertical forms the first time the book is opened', async ({ page, openBook }) => {
    const reader = await openBook(VERTICAL_QUOTES_EPUB);
    await expect(reader.bookElement('#curly')).toHaveText('他說：﹃外﹁內﹂外﹄。');
    await reader.selectElementText('#curly');
    await page.evaluate(() => navigator.clipboard.writeText(''));
    await reader.popupTool('Copy').click();
    await expect.poll(() => reader.readClipboard()).toBe('他說：“外‘內’外”。');
  });
});
