import { expect, test } from '../../fixtures/base';
import { READER_MODES } from '../../fixtures/modes';
import { comparePlaces, loadedText, settledScreen, textBetween } from '../../helpers/screen';

// Turning pages shows every word of the book, in order, a screen at a time,
// and turning back returns through the same pages. Both pairs of keys do it.
const TURNS = 4;
const NEXT = ['ArrowDown', 'PageDown'];
const PREVIOUS = ['ArrowUp', 'PageUp'];

for (const mode of READER_MODES) {
  test(`${mode.name}: page turns skip no text and turn back the same way`, async ({
    openMode,
    page,
  }) => {
    await openMode(mode);
    const screens = [await settledScreen(page)];
    for (let i = 0; i < TURNS; i += 1) {
      const before = screens.at(-1)!;
      const key = NEXT[i % 2]!;
      const textBefore = await loadedText(page); // a turn can unload the page it leaves
      await page.keyboard.press(key);
      await expect
        .poll(async () => comparePlaces((await settledScreen(page)).first, before.quarter), {
          message: `${key} turns a screen, not a few lines`,
        })
        .toBeGreaterThan(0);
      const after = await settledScreen(page);
      // A scrolled screen can cut a line in two: part of it shows on each side.
      const [from, to] = mode.scrolled
        ? [before.partial.last, after.partial.first]
        : [before.last, after.first];
      if (comparePlaces(to, from) > 0) {
        // A word hyphenated across two pages is whole on neither, and shows on both.
        const cut = before.partial.last;
        const texts = { ...textBefore, ...(await loadedText(page)) };
        const split = comparePlaces(cut, after.partial.first) === 0 ? cut.word : '';
        expect(['', split], 'the text skipped').toContain(textBetween(texts, from, to));
      }
      screens.push(after);
    }
    if (mode.scrolled) return; // a scrolled page has no fixed starts to return to
    for (const [i, expected] of screens.slice(0, -1).reverse().entries()) {
      await page.keyboard.press(PREVIOUS[i % 2]!);
      await expect.poll(async () => (await settledScreen(page)).first).toEqual(expected.first);
    }
  });
}
