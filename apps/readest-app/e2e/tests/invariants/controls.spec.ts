import { expect, test } from '../../fixtures/base';
import { READER_MODES } from '../../fixtures/modes';
import { unreachableControls } from '../../helpers/controls';
import { settledScreen } from '../../helpers/screen';

// Every control the reader shows can be clicked where it is drawn. Stacking
// and inset fixes come one bar, one panel and one screen size at a time:
// #7547, #7966, #8297, #8834.
for (const mode of READER_MODES) {
  test(`${mode.name}: every control shown can be reached`, async ({ openMode, page }) => {
    const reader = await openMode(mode);
    await settledScreen(page);

    await reader.revealHeader();
    await expect.poll(() => unreachableControls(reader.headerBar), 'the header bar').toEqual([]);
    // The View menu is the header's last one; its label is translated.
    await reader.headerBar.locator('[aria-haspopup="menu"]').last().click();
    const menu = page.locator('.view-menu');
    await expect(menu).toBeVisible();
    await expect.poll(() => unreachableControls(menu), 'the View menu').toEqual([]);
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);

    await reader.revealFooter();
    await expect.poll(() => unreachableControls(reader.footerBar), 'the footer bar').toEqual([]);

    const layer = page.getByRole('dialog').filter({ visible: true });
    for (const [name, keys] of [
      ['Settings', 'Shift+F'],
      ['the command palette', 'Control+Shift+P'],
    ] as const) {
      await page.keyboard.press(keys);
      await expect(layer).toHaveCount(1);
      await expect
        .poll(() => layer.evaluate((el) => el.contains(document.activeElement)))
        .toBe(true);
      await expect.poll(() => unreachableControls(layer), name).toEqual([]);
      await page.keyboard.press('Escape');
      await expect(layer).toHaveCount(0);
    }
  });
}
