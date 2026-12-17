import { expect, test } from '../fixtures/base';
import { VERTICAL_QUOTES_EPUB } from '../fixtures/books';

/**
 * Vertical layout shows quotation marks in their vertical forms (Replace
 * Quotation Marks, on by default). Text taken from a selection must still be
 * the book's own characters (#8873).
 */
test.describe('Quotation marks in vertical layout', () => {
  // `shown` is what the page holds: curly quotes become vertical forms, and
  // corner quotes, which a font already draws upright, stay as they are.
  const passages = [
    {
      name: 'nested corner quotes',
      selector: 'p:nth-of-type(1)',
      text: '他說：「外『內』外」。',
      shown: '他說：「外『內』外」。',
    },
    {
      name: 'corner quotes in a span',
      selector: 'p:nth-of-type(2) span',
      text: '「AI」',
      shown: '「AI」',
    },
    {
      name: 'nested curly quotes',
      selector: 'p:nth-of-type(3)',
      text: '她答：“好‘的’好”。',
      shown: '她答：﹃好﹁的﹂好﹄。',
    },
  ];

  for (const { name, selector, text, shown } of passages) {
    test(`copies ${name} as the book has them (#8873)`, async ({ page, openBook, context }) => {
      await context.grantPermissions(['clipboard-read', 'clipboard-write']);
      const reader = await openBook(VERTICAL_QUOTES_EPUB);
      await reader.setVerticalWritingMode();
      await expect(page.frameLocator('.foliate-viewer iframe').locator('body')).toHaveCSS(
        'writing-mode',
        'vertical-rl',
      );

      const onPage = await reader.selectElement(selector);
      await page.evaluate(() => navigator.clipboard.writeText(''));
      await reader.popupTool('Copy').click();

      await expect.poll(() => reader.readClipboard()).toBe(text);
      expect(onPage).toBe(shown);
    });
  }
});
