import type { Page } from '@playwright/test';
import { expect, test } from '../../fixtures/base';
import { READER_MODES } from '../../fixtures/modes';
import { type Screen, isOnScreen, settledScreen } from '../../helpers/screen';

// What a reader changes around the text must not move them in the book. This
// was fixed one trigger and one mode at a time: #5808 (resize), #7599 (font
// size), #8296 (Word Lens), #8306 (translations).

const FLOW = 'the other page flow';
const press = (keys: string) => (page: Page) => page.keyboard.press(keys);
const resizeTo = (page: Page, width: number) =>
  page.setViewportSize({ width: Math.round(width), height: page.viewportSize()!.height });
// Far enough to rewrap a column that has a widest size. A phone starts narrow.
const narrow = (page: Page, width: number) => resizeTo(page, width * (width < 640 ? 0.8 : 0.6));

// Each change, with the one that undoes it.
const CHANGES = [
  { name: 'a larger font', apply: press('Control+='), undo: press('Control+-') },
  { name: 'a narrower window', apply: narrow, undo: resizeTo },
  { name: FLOW, apply: press('Shift+J'), undo: press('Shift+J') },
];

for (const mode of READER_MODES) {
  test(`${mode.name}: the place is kept when the page changes`, async ({ openMode, page }) => {
    test.slow(); // it waits for the page to settle about twenty times
    const reader = await openMode(mode);
    const { width } = page.viewportSize()!;
    await settledScreen(page);
    await page.keyboard.press('ArrowDown');
    if (mode.scrolled) {
      // Stop partway through a line, as a wheel does and a page turn doesn't.
      const before = await settledScreen(page);
      await reader.wheel(mode.vertical ? { x: -110 } : { y: 110 });
      await expect.poll(async () => (await settledScreen(page)).last).not.toEqual(before.last);
    }

    for (const { name, apply, undo } of CHANGES) {
      await test.step(name, async () => {
        const start = await settledScreen(page);
        // Out of Scrolled Mode a PDF is read by the page, and comes back at its top.
        const kept = mode.fixedLayout && name === FLOW ? start.first : start.quarter;
        const shows = (screen: Screen) =>
          mode.fixedLayout && name === FLOW
            ? screen.first.section === kept.section
            : isOnScreen(kept, screen);
        // A change that does nothing would keep any place.
        const after = async (act: typeof apply, before: Screen) => {
          let screen = before;
          await act(page, width);
          await expect
            .poll(async () => (screen = await settledScreen(page)), 'the page changes')
            .not.toEqual(before);
          return screen;
        };
        const changed = await after(apply, start);
        expect(shows(changed), `"${kept.word}" stays on screen`).toBe(true);
        const back = await after(undo, changed);
        expect(shows(back), `"${kept.word}" is on screen after going back`).toBe(true);

        // The first round can settle the page on a whole line. The next must
        // not move it: a line lost each time walks the reader through the book.
        const again = await after(undo, await after(apply, back));
        expect(again.first).toEqual(back.first);
      });
    }
  });
}
