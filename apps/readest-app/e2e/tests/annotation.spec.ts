import { renderSVG } from 'uqr';
import { expect, test } from '../fixtures/base';

test.describe('Annotation', () => {
  test('shows the annotation popup when text is selected', async ({ openBook }) => {
    const reader = await openBook();

    await reader.selectText();

    await expect(reader.annotationPopup).toBeVisible();
    await expect(reader.popupTool('Highlight')).toBeVisible();
  });

  test('brings the toolbar back after a finger slid over the page (#9821)', async ({
    page,
    openBook,
  }) => {
    const reader = await openBook();
    await reader.openTocChapter(3);
    const { width, height } = page.viewportSize()!;
    await page.mouse.dblclick(width * 0.4, height * 0.4);
    await expect(reader.annotationPopup).toBeVisible();
    // Of every frame with one: a neighboring chapter can load during the test.
    const selections = async () =>
      (
        await Promise.all(page.frames().map((frame) => frame.evaluate(() => `${getSelection()}`)))
      ).filter(Boolean);
    const selected = await selections();
    expect(selected.join('')).toMatch(/\w/);

    const cdp = await page.context().newCDPSession(page);
    const finger = (type: 'touchStart' | 'touchMove' | 'touchEnd', dx = 0) =>
      cdp.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: type === 'touchEnd' ? [] : [{ x: width * 0.75 + dx, y: height * 0.8 }],
      });
    await finger('touchStart');
    for (let dx = -5; dx >= -40; dx -= 5) await finger('touchMove', dx);
    await expect(reader.annotationPopup).toBeHidden();
    await finger('touchEnd');

    await expect(reader.annotationPopup).toBeVisible();
    expect(await selections()).toEqual(selected);
  });

  test('shares the selected book text as a local QR code', async ({ page, openBook, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const reader = await openBook();
    await reader.enableAnnotationTool('Share as QR Code');
    await reader.selectText();
    await page.evaluate(() => navigator.clipboard.writeText(''));
    await reader.popupTool('Copy').click();
    await expect.poll(async () => (await reader.readClipboard()).length).toBeGreaterThan(0);
    const text = (await reader.readClipboard()).replace(/\r\n/g, '\n');

    await reader.selectText();

    await reader.popupTool('Share as QR Code').click();
    const dialog = page.getByRole('dialog', { name: 'Share as QR Code' });
    const code = dialog.getByRole('img', { name: 'QR code for the selected text' });
    await expect(code).toBeVisible();
    const svg = renderSVG(text, { ecc: 'M', border: 4 });
    expect(
      (await code.getAttribute('src')) === `data:image/svg+xml,${encodeURIComponent(svg)}`,
      'the QR code encodes the same passage as Copy',
    ).toBe(true);
    // A long passage makes a dense code, so it gets all the room the dialog has.
    const { side, room } = await code.evaluate((img) => {
      const body = img.parentElement!;
      const style = getComputedStyle(body);
      return {
        side: Math.min(img.clientWidth, img.clientHeight),
        room: Math.min(
          body.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
          body.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom),
        ),
      };
    });
    expect(side, 'the QR code fills the dialog body').toBe(room);
    await dialog.getByRole('button', { name: 'Close', exact: true }).press('Enter');
    await expect(dialog).toHaveCount(0);

    // The reader's keys still work once the dialog is gone.
    const before = await reader.readingProgress();
    await reader.nextPage();
    await expect.poll(() => reader.readingProgress()).toBeGreaterThan(before);
  });

  test('opens the tools kept behind More, and closes them before the toolbar', async ({
    page,
    openBook,
  }) => {
    const reader = await openBook();
    await reader.enableAnnotationTool('Share as QR Code', 'More');
    await reader.selectText();
    const more = reader.popupTool('More');
    const panel = reader.annotationPopup.getByRole('group', { name: 'More' });
    await expect(reader.popupTool('Share as QR Code')).toHaveCount(0);

    await more.click();
    await expect(panel).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
    await expect(reader.annotationPopup).toBeVisible();

    await more.click();
    await panel.getByRole('button', { name: 'Share as QR Code' }).click();
    await expect(page.getByRole('dialog', { name: 'Share as QR Code' })).toBeVisible();
  });

  test('moves a tool into More by dragging it there', async ({ page, openBook }) => {
    const reader = await openBook();
    await reader.openSettings();
    await page.locator('[data-tab="Control"]').click();
    await page.locator('[data-setting-id="settings.control.customizeToolbar"]').click();
    const row = (name: string) => page.getByRole('group', { name, exact: true });
    const drag = async (tool: string, to: string) => {
      const from = (await page.getByRole('button', { name: tool, exact: true }).boundingBox())!;
      const target = (await row(to).locator('.min-h-12').boundingBox())!;
      await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
      await page.mouse.down();
      const end = { x: target.x + 40, y: target.y + target.height / 2 };
      await page.mouse.move(end.x, end.y, { steps: 12 });
      await page.mouse.move(end.x + 2, end.y);
      await page.mouse.up();
      await expect(row(to).getByRole('button', { name: tool, exact: true })).toBeVisible();
    };
    await drag('X-Ray', 'More');
    await drag('Copy', 'More');
    // A separator groups the toolbar's tools: More takes none.
    const separator = row('Available').getByRole('button', { name: 'Separator' });
    await separator.click();
    const placed = row('Toolbar').getByRole('button', { name: 'Separator' });
    const from = (await placed.boundingBox())!;
    const more = (await row('More').locator('.min-h-12').boundingBox())!;
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(more.x + 40, more.y + more.height / 2, { steps: 12 });
    await page.mouse.up();
    await expect(placed).toBeVisible();
    await expect(row('More').getByRole('button', { name: 'Separator' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');

    await reader.selectText();
    await expect(reader.popupTool('Copy')).toHaveCount(0);
    await reader.popupTool('More').click();
    const panel = reader.annotationPopup.getByRole('group', { name: 'More' });
    await expect(panel.getByRole('button', { name: 'Copy' })).toBeVisible();
    await expect(panel.getByRole('button', { name: 'X-Ray' })).toBeVisible();
  });

  test('closes the QR code sheet on a phone-sized screen from its header only', async ({
    page,
    openBook,
  }) => {
    const reader = await openBook();
    // Settings opens from the wide layout's header; the sheet is checked at phone width.
    await reader.enableAnnotationTool('Share as QR Code');
    await page.setViewportSize({ width: 412, height: 839 });
    await reader.selectText();
    await reader.popupTool('Share as QR Code').click();
    const dialog = page.getByRole('dialog', { name: 'Share as QR Code' });
    await expect(dialog.getByRole('img', { name: 'QR code for the selected text' })).toBeVisible();

    const close = dialog.getByRole('button', { name: 'Close' });
    await expect(close).toHaveCount(1);
    await close.click();
    await expect(dialog).toHaveCount(0);
  });

  test('creates a highlight from the selected text', async ({ openBook }) => {
    const reader = await openBook();

    await reader.selectText();
    await reader.highlightSelection();

    await reader.openAnnotationsTab();
    await expect(reader.annotationItems).toHaveCount(1);
  });

  for (const popup of ['text selection', 'existing highlight']) {
    test(`clicking outside the ${popup} toolbar dismisses it before turning the page`, async ({
      openBook,
    }) => {
      const reader = await openBook();
      await reader.selectText();
      if (popup === 'existing highlight') {
        await reader.highlightSelection();
        await reader.dismissPopup();
        // Let the previous popup's close settle before reopening the highlight.
        await reader.page.waitForTimeout(600);
        await reader.clickHighlight();
      }
      await expect(reader.annotationPopup).toBeVisible();
      if (popup === 'existing highlight') {
        // This is a separate click after opening the highlight, not a double-click.
        await reader.page.waitForTimeout(600);
      }
      await expect.poll(() => reader.readingProgress()).toBeGreaterThan(0);
      const position = await reader.readingProgress();
      const bounds = await reader.foliateView.boundingBox();
      if (!bounds) throw new Error('reader has no visible page bounds');
      const clickPageTurnZone = () =>
        reader.page.mouse.click(bounds.x + bounds.width * 0.8, bounds.y + bounds.height * 0.65);

      await clickPageTurnZone();
      await expect(reader.annotationPopup).toBeHidden();
      // Allow the single-click and popup-dismiss timers to run before checking
      // the position or making a separate click in the same page-turn zone.
      await reader.page.waitForTimeout(600);
      expect(await reader.readingProgress()).toBe(position);

      await clickPageTurnZone();
      await expect.poll(() => reader.readingProgress()).toBeGreaterThan(position);
    });
  }

  test('closing the dictionary popup returns to the selection toolbar (#5213)', async ({
    openBook,
  }) => {
    const reader = await openBook();

    await reader.selectText();
    await reader.popupTool('Dictionary').click();
    await expect(reader.dictionaryPopup).toBeVisible();
    await expect(reader.annotationPopup).toBeHidden();

    await reader.page.keyboard.press('Escape');

    await expect(reader.dictionaryPopup).toBeHidden();
    // The selection survives the lookup, so its toolbar must come back with
    // it — before the fix the dismiss discarded both.
    await expect(reader.annotationPopup).toBeVisible();
    await expect(reader.popupTool('Highlight')).toBeVisible();
  });

  // The translator and proofread popups keep the selection alive by the same
  // mechanism as the dictionary, so their dismiss lands on the same toolbar.
  test('closing the translator popup returns to the selection toolbar (#5213)', async ({
    openBook,
  }) => {
    const reader = await openBook();

    await reader.selectText();
    await reader.popupTool('Translate').click();
    await expect(reader.translatorPopup).toBeVisible();
    await expect(reader.annotationPopup).toBeHidden();

    await reader.page.keyboard.press('Escape');

    await expect(reader.translatorPopup).toBeHidden();
    await expect(reader.annotationPopup).toBeVisible();
    await expect(reader.popupTool('Highlight')).toBeVisible();
  });

  test('closing the proofread popup returns to the selection toolbar (#5213)', async ({
    openBook,
  }) => {
    const reader = await openBook();

    await reader.selectText();
    await reader.popupTool('Proofread').click();
    await expect(reader.proofreadPopup).toBeVisible();
    await expect(reader.annotationPopup).toBeHidden();

    await reader.page.keyboard.press('Escape');

    await expect(reader.proofreadPopup).toBeHidden();
    await expect(reader.annotationPopup).toBeVisible();
    await expect(reader.popupTool('Highlight')).toBeVisible();
  });

  // The instant dictionary drops the selection only for as long as the lookup is
  // up: iOS paints its native selection handles and blue highlight above web
  // content, i.e. on top of the popup (#5585). Dismissing hands the word back,
  // or there is no route left to highlighting or copying it — with a quick
  // action armed, re-selecting the word just opens the dictionary again (#6213).
  // That hand-back is opt-in (#6454).
  test('the instant dictionary hands the selection back when it closes (#6213)', async ({
    openBook,
  }) => {
    const reader = await openBook();

    await reader.setQuickAction('Dictionary');
    await reader.setKeepSelectionAfterLookup(true);
    const word = await reader.selectWord();

    await expect(reader.dictionaryPopup).toBeVisible();
    await expect(reader.annotationPopup).toBeHidden();
    expect(await reader.selectedSectionText()).toBe('');

    await reader.page.keyboard.press('Escape');

    await expect(reader.dictionaryPopup).toBeHidden();
    await expect(reader.annotationPopup).toBeVisible();
    expect(await reader.selectedSectionText()).toBe(word);
  });

  // By default the dismiss goes straight back to reading: readers who look up
  // word after word would otherwise close a toolbar after every lookup (#6454).
  test('the instant dictionary dismisses clean by default (#6454)', async ({ openBook }) => {
    const reader = await openBook();

    await reader.setQuickAction('Dictionary');
    await reader.selectWord();

    await expect(reader.dictionaryPopup).toBeVisible();

    await reader.page.keyboard.press('Escape');

    await expect(reader.dictionaryPopup).toBeHidden();
    await expect(reader.annotationPopup).toBeHidden();
    expect(await reader.selectedSectionText()).toBe('');
  });

  // Tapping a highlight (or holding one out with Instant Highlight) opens its
  // range editor: app-drawn handles in a fixed overlay painted after the lookup
  // popups, so they floated on top of the dictionary (#5815). A lookup hides
  // them; they come back only with the toolbar.
  // #5815 unmounts the handles for the lookup popups, but the reason they were
  // ever on top is that both layers were z-50 in one stacking context, so the
  // tie broke on DOM order and the range editors are rendered last. Any surface
  // that forgets to join that gate — the note editor did — gets handles drawn
  // over it. The selection toolbar is the exception: it opens against the
  // selection, so it overlaps the handles hanging off it, and the handles must
  // keep those pixels or the covered part of a handle stops dragging and fires
  // a tool button instead. Pin both halves of that order, read off the live DOM.
  test('draws the range-edit handles above the selection toolbar', async ({ openBook }) => {
    const reader = await openBook();

    await reader.selectText();
    await reader.highlightSelection();
    await reader.dismissPopup();
    await reader.clickHighlight();

    await expect(reader.annotationPopup).toBeVisible();
    await expect(reader.rangeHandles).toHaveCount(2);

    const layers = await reader.page.evaluate(() => {
      const zIndexOf = (el: Element | null | undefined) =>
        el ? getComputedStyle(el).zIndex : null;
      // Find each band by what actually makes it one — the nearest ancestor
      // that sets a z-index — rather than by the wrapper's positioning class.
      // `div.fixed` used to stand in for that, and it silently stopped
      // matching the toolbar when its wrapper became `absolute` (it has to
      // be: the popup's coordinates are book-cell relative, so a fixed
      // wrapper anchors it to the viewport and drags it off the selection).
      // Reading the z-index directly pins the bands this test cares about
      // without caring how either layer is positioned.
      const layerOf = (el: Element | null | undefined) => {
        for (let node = el?.parentElement; node; node = node.parentElement) {
          const z = getComputedStyle(node).zIndex;
          if (z !== 'auto') return z;
        }
        return null;
      };
      const handle = document.querySelector('[data-testid="selection-handle"]');
      const popup = document.querySelector('.selection-popup');
      return {
        handles: layerOf(handle),
        toolbar: layerOf(popup),
        // Where the lookup popups and the note editor sheet sit. They unmount
        // the handles, but the layer they share must still outrank them.
        popupLayer: zIndexOf(popup),
      };
    });

    expect(layers.handles).not.toBeNull();
    expect(layers.toolbar).not.toBeNull();
    expect(Number(layers.toolbar)).toBeLessThan(Number(layers.handles));
    expect(Number(layers.handles)).toBeLessThan(Number(layers.popupLayer));
  });

  test('hides the range-edit handles while the dictionary popup is open (#5815)', async ({
    openBook,
  }) => {
    const reader = await openBook();

    await reader.selectText();
    await reader.highlightSelection();
    await reader.dismissPopup();
    await reader.clickHighlight();

    await expect(reader.annotationPopup).toBeVisible();
    await expect(reader.rangeHandles).toHaveCount(2);

    await reader.popupTool('Dictionary').click();

    await expect(reader.dictionaryPopup).toBeVisible();
    await expect(reader.rangeHandles).toHaveCount(0);

    await reader.page.keyboard.press('Escape');

    await expect(reader.dictionaryPopup).toBeHidden();
    // A highlight tap carries no live selection, so the dismiss is the full
    // one: no toolbar to return to and no editor to bring back.
    await expect(reader.annotationPopup).toBeHidden();
    await expect(reader.rangeHandles).toHaveCount(0);
  });

  // The page turn closed the editor whose handle was turning the page (#9787).
  test('extends a highlight onto the next page', async ({ openBook }) => {
    const reader = await openBook();
    const { page } = reader;

    await reader.openTocChapter(3);
    const word = await reader.foliateView.evaluate((view) => {
      const page = (view as unknown as { lastLocation: { range: Range } }).lastLocation.range;
      const doc = page.startContainer.ownerDocument!;
      const texts = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
      let text = texts.nextNode() as Text;
      while (!page.intersectsNode(text) || !/[A-Za-z]{4}/.test(text.data))
        text = texts.nextNode() as Text;
      const { 0: found, index } = /[A-Za-z]{4,}/.exec(text.data)!;
      const range = doc.createRange();
      range.setStart(text, index);
      range.setEnd(text, index + found.length);
      const { x, y, width, height } = range.getBoundingClientRect();
      const frame = doc.defaultView!.frameElement!.getBoundingClientRect();
      return { text: found, x: frame.x + x + width / 2, y: frame.y + y + height / 2 };
    });
    await page.mouse.dblclick(word.x, word.y);
    await reader.highlightSelection();
    await reader.dismissPopup();
    // Let the previous popup's close settle before reopening the highlight.
    await page.waitForTimeout(500);
    // A real click, which also clears the selection.
    await page.mouse.click(word.x, word.y);
    await expect(reader.rangeHandles).toHaveCount(2);

    const { width, height } = page.viewportSize()!;
    const place = await reader.locationFraction();
    const handle = (await reader.rangeHandles.last().boundingBox())!;
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(width - 10, height - 10, { steps: 5 });
    await expect.poll(() => reader.locationFraction()).toBeGreaterThan(place);
    // It closed half a second after the turn.
    await page.waitForTimeout(1000);
    await page.mouse.move(width / 2, height / 2, { steps: 5 });
    await page.mouse.up();
    await expect(reader.rangeHandles).toHaveCount(2);

    await reader.openAnnotationsTab();
    const item = reader.annotationItems.first();
    await expect(item).toContainText(word.text);
    expect((await item.textContent())!.length).toBeGreaterThan(200);
  });

  test('changes the highlight color', async ({ openBook }) => {
    const reader = await openBook();

    await reader.selectText();
    await reader.highlightSelection();
    await reader.selectHighlightColor('green');

    await reader.openAnnotationsTab();
    await expect(reader.annotationItems).toHaveCount(1);
  });

  test("a stroke of the pen's eraser deletes the highlight, and Undo brings it back", async ({
    page,
    openBook,
  }) => {
    const reader = await openBook();
    await reader.selectText();
    await reader.highlightSelection();
    await reader.dismissPopup();
    const highlights = reader.foliateView.locator('svg g path');
    await expect(highlights).not.toHaveCount(0);
    const location = await reader.locationFraction();

    await reader.strokeHighlight('eraser');

    await expect(page.getByText('1 highlight deleted')).toBeVisible();
    await expect(highlights).toHaveCount(0);
    await expect(reader.annotationPopup).toBeHidden();
    expect(await reader.locationFraction()).toBe(location);

    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(highlights).not.toHaveCount(0);
    await reader.openAnnotationsTab();
    await expect(reader.annotationItems).toHaveCount(1);
  });

  test('the same stroke with the nib turns the page', async ({ openBook }) => {
    const reader = await openBook();
    await reader.selectText();
    await reader.highlightSelection();
    await reader.dismissPopup();
    const location = await reader.locationFraction();

    await reader.strokeHighlight('nib');

    await expect.poll(() => reader.locationFraction()).toBeGreaterThan(location);
    await reader.openAnnotationsTab();
    await expect(reader.annotationItems).toHaveCount(1);
  });

  test('adds a note to the selected text', async ({ openBook }) => {
    const reader = await openBook();
    const noteText = 'A note added by the e2e suite';

    await reader.selectText();
    await reader.addNote(noteText);

    await reader.openAnnotationsTab();
    await expect(reader.annotationItems.getByText(noteText)).toBeVisible();
  });

  test('keeps the note bubble on restyle and removes it on toolbar delete (#6540)', async ({
    openBook,
  }) => {
    const reader = await openBook();
    const noteBubbles = reader.foliateView.locator('svg > g:has(line)');
    const clickHighlight = async () => {
      // Restyling appends the highlight after its bubble, so target the
      // highlight explicitly instead of whichever SVG path comes first. Saving
      // the note redraws the highlight, so a path found just before that is
      // detached when clicked: find it again.
      await expect(async () => {
        await reader.foliateView
          .locator('svg > g:not(:has(line)) path')
          .first()
          .evaluate((node) => {
            const path = node as SVGPathElement;
            const box = path.getBBox();
            const doc =
              path.ownerSVGElement?.parentElement?.querySelector('iframe')?.contentDocument;
            if (!doc) throw new Error('highlight overlay has no section document');
            doc.body.dispatchEvent(
              new MouseEvent('click', { clientX: box.x + 4, clientY: box.y + 4, bubbles: true }),
            );
          });
      }).toPass();
    };

    await reader.selectText();
    await reader.addNote('A note whose bubble must follow its highlight');
    await expect(reader.noteEditor).toBeHidden();
    await expect(noteBubbles).toHaveCount(1);

    await clickHighlight();
    await reader.selectHighlightColor('green');
    await expect(reader.annotationPopup).toBeHidden();
    await expect(noteBubbles).toHaveCount(1);

    // A click on the book within 250 ms of the last one is a double-click
    // (DOUBLE_CLICK_INTERVAL_THRESHOLD_MS), which selects a word instead of
    // opening the highlight. No one picks a color and comes back that fast.
    await reader.page.waitForTimeout(250);
    await clickHighlight();
    await reader.popupTool('Delete Highlight').click();

    await expect(noteBubbles).toHaveCount(0);
    await reader.openAnnotationsTab();
    await expect(reader.annotationItems).toHaveCount(0);
  });

  test('copies a link to the highlight once Copy Link is enabled', async ({
    openBook,
    context,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const reader = await openBook();

    // Opt-in only: the tool is absent from the default toolbar.
    await reader.selectText();
    await expect(reader.popupTool('Copy Link')).toHaveCount(0);
    await reader.dismissPopup();

    await reader.enableAnnotationTool('Copy Link');

    await reader.selectText();
    await reader.highlightSelection();
    await reader.popupTool('Copy Link').click();

    const copied = await reader.readClipboard();
    expect(copied).toMatch(/\/o\/book\/[^/]+\/annotation\/[^?]+\?cfi=/);
  });

  test('leaves the first line of text hittable when the page header is off', async ({
    openBook,
  }) => {
    // #4977: the header bar's hover strip was a fixed 44px, the default page
    // header margin. With the page header off the text moves up to the 16px
    // compact margin and rendered under the strip, which took the press that
    // should have started a selection. Desktop Chrome is the platform that
    // still arms the strip (mobile keeps it inert since #5429).
    const TRIGGER_BAND_PX = 44;
    const reader = await openBook();
    await reader.openTocChapter(3);
    await reader.setPageHeaderVisible(false);

    const hit = await reader.firstLineHitTestNearTop(TRIGGER_BAND_PX);

    // Guard the premise: a line the strip never reached proves nothing.
    expect(hit?.top).toBeLessThan(TRIGGER_BAND_PX);
    expect(hit?.owner).toBe('reader');
  });

  test('deletes an annotation', async ({ openBook }) => {
    const reader = await openBook();

    await reader.selectText();
    await reader.highlightSelection();
    await reader.openAnnotationsTab();
    await expect(reader.annotationItems).toHaveCount(1);

    await reader.deleteFirstAnnotation();

    await expect(reader.annotationItems).toHaveCount(0);
  });
});
