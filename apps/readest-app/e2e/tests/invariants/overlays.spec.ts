import { expect, test } from '../../fixtures/base';
import { READER_MODES } from '../../fixtures/modes';
import { comparePlaces, settledScreen } from '../../helpers/screen';

// A layer over the book owns the keyboard: page keys leave the book alone,
// Escape closes that layer and nothing else, and then the page keys work
// again. #7734, #7739, #8348 and #8010 each fixed one part of this.
const LAYERS = [
  { name: 'Settings', keys: 'Shift+F' },
  { name: 'the command palette', keys: 'Control+Shift+P' },
  { name: 'keyboard shortcuts', keys: 'Shift+?' },
];

for (const mode of READER_MODES) {
  test(`${mode.name}: a layer over the book owns the keyboard`, async ({ openMode, page }) => {
    const reader = await openMode(mode);
    const start = await settledScreen(page);
    const layer = page.getByRole('dialog').filter({ visible: true });

    for (const { name, keys } of LAYERS) {
      await test.step(name, async () => {
        await expect(layer).toHaveCount(0);
        await page.keyboard.press(keys);
        await expect(layer).toHaveCount(1);
        await expect
          .poll(() => layer.evaluate((el) => el.contains(document.activeElement)))
          .toBe(true);
        await page.keyboard.press('ArrowDown');
        // Focus can slip into the book under the layer (#7732), which then
        // gets the keys. `j` turns the page there and, in Scrolled Mode, `d`
        // does; for an arrow the browser scrolls too. Give focus back for Escape.
        const focused = await page.evaluateHandle(() => document.activeElement as HTMLElement);
        await reader.focusSection(start.first.section);
        await page.keyboard.press('j');
        await page.keyboard.press('d');
        await focused.evaluate((element) => element.focus());
        await page.keyboard.press('Escape');
        await expect(layer).toHaveCount(0);
        expect((await settledScreen(page)).first, 'the book stays put').toEqual(start.first);
      });
    }

    await page.keyboard.press('ArrowDown');
    await expect
      .poll(async () => comparePlaces((await settledScreen(page)).first, start.first))
      .toBeGreaterThan(0);
  });
}
