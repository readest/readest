// @vitest-environment node
import { describe, test, expect } from 'vitest';
import { annotationToolButtons } from '@/app/reader/components/annotator/AnnotationTools';
import {
  ALL_ANNOTATION_TOOL_TYPES,
  DEFAULT_ANNOTATION_TOOLBAR_ITEMS,
  getToolbarToolTypes,
  getAvailableToolTypes,
  addToolToToolbar,
  removeToolFromToolbar,
  reorderToolbar,
  shouldShowHighlightOptions,
  supportsProofread,
  getToolbarGrid,
  getToolbarItems,
  getToolbarGroupStarts,
  getMoreToolTypes,
  getMorePanelBox,
  hasTool,
} from '@/utils/annotationToolbar';

describe('annotationToolbar helpers', () => {
  test('ALL_ANNOTATION_TOOL_TYPES matches the button registry order', () => {
    expect(ALL_ANNOTATION_TOOL_TYPES).toEqual(annotationToolButtons.map((b) => b.type));
  });

  test('default toolbar is the eight non-share tools in canonical order', () => {
    expect(DEFAULT_ANNOTATION_TOOLBAR_ITEMS).toEqual([
      'copy',
      'highlight',
      'annotate',
      'search',
      'dictionary',
      'translate',
      'tts',
      'proofread',
    ]);
    expect(DEFAULT_ANNOTATION_TOOLBAR_ITEMS).not.toContain('share');
  });

  test('copylink is opt-in: off the default toolbar, offered in the available tray', () => {
    expect(ALL_ANNOTATION_TOOL_TYPES).toContain('copylink');
    expect(DEFAULT_ANNOTATION_TOOLBAR_ITEMS).not.toContain('copylink');
    expect(getToolbarToolTypes(undefined, true)).not.toContain('copylink');
    expect(getAvailableToolTypes(DEFAULT_ANNOTATION_TOOLBAR_ITEMS, true)).toContain('copylink');
    expect(getToolbarToolTypes([...DEFAULT_ANNOTATION_TOOLBAR_ITEMS, 'copylink'], true)).toContain(
      'copylink',
    );
  });

  test('getToolbarToolTypes preserves order and falls back to default when undefined', () => {
    expect(getToolbarToolTypes(undefined, true)).toEqual(DEFAULT_ANNOTATION_TOOLBAR_ITEMS);
    expect(getToolbarToolTypes(['search', 'copy'], true)).toEqual(['search', 'copy']);
  });

  test('getToolbarToolTypes drops share when !canShare, keeps it when canShare', () => {
    expect(getToolbarToolTypes(['copy', 'share'], false)).toEqual(['copy']);
    expect(getToolbarToolTypes(['copy', 'share'], true)).toEqual(['copy', 'share']);
  });

  test('getToolbarToolTypes drops unknown/duplicate entries', () => {
    expect(getToolbarToolTypes(['copy', 'copy', 'bogus' as never], true)).toEqual(['copy']);
  });

  test('getAvailableToolTypes returns canonical-order complement', () => {
    expect(getAvailableToolTypes(['copy'], true)).toEqual([
      'copylink',
      'highlight',
      'annotate',
      'search',
      'dictionary',
      'contextdictionary',
      'xray',
      'vocabulary',
      'translate',
      'tts',
      'proofread',
      'share',
      'shareqr',
      'quotecard',
    ]);
  });

  test('vocabulary is opt-in: off the default toolbar, offered in the available tray', () => {
    expect(DEFAULT_ANNOTATION_TOOLBAR_ITEMS).not.toContain('vocabulary');
    expect(getToolbarToolTypes(undefined, true)).not.toContain('vocabulary');
    expect(getAvailableToolTypes(DEFAULT_ANNOTATION_TOOLBAR_ITEMS, false)).toContain('vocabulary');
    expect(getToolbarToolTypes(['copy', 'vocabulary'], false)).toEqual(['copy', 'vocabulary']);
  });

  test('contextdictionary is opt-in: off the default toolbar, offered in the available tray (#7497)', () => {
    expect(ALL_ANNOTATION_TOOL_TYPES).toContain('contextdictionary');
    expect(DEFAULT_ANNOTATION_TOOLBAR_ITEMS).not.toContain('contextdictionary');
    expect(getAvailableToolTypes(DEFAULT_ANNOTATION_TOOLBAR_ITEMS, true)).toContain(
      'contextdictionary',
    );
  });

  test('systemdictionary is opt-in, and offered only where the system dictionary works (#6728)', () => {
    expect(ALL_ANNOTATION_TOOL_TYPES).toContain('systemdictionary');
    expect(DEFAULT_ANNOTATION_TOOLBAR_ITEMS).not.toContain('systemdictionary');
    expect(getAvailableToolTypes(DEFAULT_ANNOTATION_TOOLBAR_ITEMS, true, true)).toContain(
      'systemdictionary',
    );
    expect(getAvailableToolTypes(DEFAULT_ANNOTATION_TOOLBAR_ITEMS, true, false)).not.toContain(
      'systemdictionary',
    );
    expect(getToolbarToolTypes(['copy', 'systemdictionary'], true, true)).toEqual([
      'copy',
      'systemdictionary',
    ]);
    expect(getToolbarToolTypes(['copy', 'systemdictionary'], true, false)).toEqual(['copy']);
  });

  test('quotecard is opt-in and offered even when text share is unavailable', () => {
    expect(DEFAULT_ANNOTATION_TOOLBAR_ITEMS).not.toContain('quotecard');
    expect(getAvailableToolTypes(DEFAULT_ANNOTATION_TOOLBAR_ITEMS, false)).toContain('quotecard');
    expect(getToolbarToolTypes(['copy', 'quotecard'], false)).toEqual(['copy', 'quotecard']);
  });

  test('offers QR sharing as an opt-in tool without a native share sheet', () => {
    expect(getAvailableToolTypes(DEFAULT_ANNOTATION_TOOLBAR_ITEMS, false)).toContain('shareqr');
    expect(getToolbarToolTypes(undefined, false)).not.toContain('shareqr');
  });

  test('getAvailableToolTypes hides share when !canShare', () => {
    expect(getAvailableToolTypes(['copy'], false)).not.toContain('share');
  });

  test('addToolToToolbar appends by default and is a no-op when present', () => {
    expect(addToolToToolbar(['copy'], 'share')).toEqual(['copy', 'share']);
    expect(addToolToToolbar(['copy', 'share'], 'share')).toEqual(['copy', 'share']);
  });

  test('addToolToToolbar inserts at the given index', () => {
    expect(addToolToToolbar(['copy', 'search'], 'share', 1)).toEqual(['copy', 'share', 'search']);
  });

  test('removeToolFromToolbar removes the tool', () => {
    expect(removeToolFromToolbar(['copy', 'share'], 'share')).toEqual(['copy']);
    expect(removeToolFromToolbar(['copy'], 'share')).toEqual(['copy']);
  });

  test('reorderToolbar moves a tool to another tool position', () => {
    expect(reorderToolbar(['copy', 'highlight', 'search'], 'search', 'copy')).toEqual([
      'search',
      'copy',
      'highlight',
    ]);
    expect(reorderToolbar(['copy', 'search'], 'copy', 'copy')).toEqual(['copy', 'search']);
  });
});

describe('toolbar separators', () => {
  test('the default toolbar has none', () => {
    expect(DEFAULT_ANNOTATION_TOOLBAR_ITEMS).not.toContain('separator');
  });

  test('getToolbarItems keeps every separator in place and drops tools not offered here', () => {
    expect(
      getToolbarItems(['copy', 'separator', 'share', 'separator', 'highlight'], false),
    ).toEqual(['copy', 'separator', 'separator', 'highlight']);
  });

  test('separators are not tools: the tool list and the tray leave them out', () => {
    const items = ['copy', 'separator', 'highlight'] as const;
    expect(getToolbarToolTypes([...items], true)).toEqual(['copy', 'highlight']);
    expect(getAvailableToolTypes([...items], true)).not.toContain('separator');
  });

  test('getToolbarGroupStarts names each tool that follows a separator', () => {
    expect(
      getToolbarGroupStarts(
        ['separator', 'copy', 'highlight', 'separator', 'separator', 'search', 'separator'],
        true,
      ),
    ).toEqual(new Set(['search']));
  });

  test('a separator beside a tool not offered here still splits the tools around it', () => {
    expect(getToolbarGroupStarts(['copy', 'separator', 'share', 'highlight'], false)).toEqual(
      new Set(['highlight']),
    );
    expect(getToolbarGroupStarts(['share', 'separator', 'copy'], false)).toEqual(new Set());
  });
});

describe('supportsProofread', () => {
  // Proofread rewrites the rendered text through the content transformers, so
  // it works on every reflowable format -- not just EPUB, which is all the
  // original feature (#2725) shipped with and all the toolbar button allowed.
  test('enables every reflowable format', () => {
    for (const format of ['EPUB', 'MD', 'MOBI', 'AZW', 'AZW3', 'FB2', 'FBZ', 'TXT'] as const) {
      expect(supportsProofread(format)).toBe(true);
    }
  });

  test('excludes the fixed-layout formats, which have no text to transform', () => {
    expect(supportsProofread('PDF')).toBe(false);
    expect(supportsProofread('CBZ')).toBe(false);
  });

  test('excludes a book whose format is not known yet', () => {
    expect(supportsProofread(undefined)).toBe(false);
  });
});

describe('shouldShowHighlightOptions (#5983)', () => {
  const toolbarWithHighlight = DEFAULT_ANNOTATION_TOOLBAR_ITEMS;
  const toolbarWithoutHighlight = removeToolFromToolbar(
    DEFAULT_ANNOTATION_TOOLBAR_ITEMS,
    'highlight',
  );

  test('shown for a fresh selection when the highlight tool is on the toolbar', () => {
    expect(shouldShowHighlightOptions(toolbarWithHighlight, {})).toBe(true);
  });

  test('hidden for a fresh selection when the highlight tool is off the toolbar', () => {
    expect(shouldShowHighlightOptions(toolbarWithoutHighlight, {})).toBe(false);
  });

  test('always shown for an already-annotated selection', () => {
    expect(shouldShowHighlightOptions(toolbarWithoutHighlight, { annotated: true })).toBe(true);
  });

  test('hidden for a popup-window selection without a CFI, which cannot anchor a highlight', () => {
    expect(shouldShowHighlightOptions(toolbarWithHighlight, { popup: true })).toBe(false);
  });

  test('shown for a popup-window selection that carries a CFI', () => {
    expect(
      shouldShowHighlightOptions(toolbarWithHighlight, { popup: true, cfi: 'epubcfi(/6/4!/4/2)' }),
    ).toBe(true);
  });

  test('hidden with no selection', () => {
    expect(shouldShowHighlightOptions(toolbarWithHighlight, null)).toBe(false);
  });
});

// #8013: past what fits, the tools scrolled out of sight with no scrollbar.
describe('getToolbarGrid', () => {
  test('keeps one row while the 32px tools fit', () => {
    // A 360px phone leaves a 335px toolbar: nine tools and its padding.
    expect(getToolbarGrid(9, 335)).toEqual({ rows: 1, columns: 9 });
    expect(getToolbarGrid(8, 300)).toEqual({ rows: 1, columns: 8 });
    expect(getToolbarGrid(0, 300)).toEqual({ rows: 1, columns: 0 });
  });

  test('wraps the rest onto rows of even length', () => {
    expect(getToolbarGrid(10, 335)).toEqual({ rows: 2, columns: 5 });
    expect(getToolbarGrid(9, 300)).toEqual({ rows: 2, columns: 5 });
    expect(getToolbarGrid(16, 300)).toEqual({ rows: 2, columns: 8 });
    expect(getToolbarGrid(16, 200)).toEqual({ rows: 4, columns: 4 });
  });
});

describe('the More drawer', () => {
  test('keeps its own order and drops repeated, unknown and unoffered tools', () => {
    const more = ['xray', 'copy', 'xray', 'bogus' as never, 'share', 'systemdictionary'] as const;
    expect(getMoreToolTypes([...more], [], true, true)).toEqual([
      'xray',
      'copy',
      'share',
      'systemdictionary',
    ]);
    expect(getMoreToolTypes([...more], [], false, false)).toEqual(['xray', 'copy']);
  });

  test('is empty until a tool is added', () => {
    expect(getMoreToolTypes(undefined, undefined, true)).toEqual([]);
  });

  test('gives way to the toolbar for a tool in both, as after an older version moved it', () => {
    expect(getMoreToolTypes(['copy', 'xray'], ['copy'], true)).toEqual(['xray']);
    expect(getMoreToolTypes(['copy', 'xray'], undefined, true)).toEqual(['xray']);
  });

  test('takes its tools out of the Available tray', () => {
    const available = getAvailableToolTypes(['copy'], true, true, ['xray']);
    expect(available).not.toContain('copy');
    expect(available).not.toContain('xray');
    expect(available).toContain('search');
  });

  test('hasTool finds a tool on the toolbar or in More', () => {
    expect(hasTool({ annotationToolbarItems: ['xray'] }, 'xray')).toBe(true);
    expect(
      hasTool({ annotationToolbarItems: [], annotationToolbarMoreItems: ['xray'] }, 'xray'),
    ).toBe(true);
    expect(hasTool({ annotationToolbarItems: ['copy'] }, 'xray')).toBe(false);
    expect(hasTool(undefined, 'xray')).toBe(false);
  });
});

describe('getMorePanelBox', () => {
  const PADDING = 10;
  const ROW = 36;
  const bounds = { left: 0, top: 0, right: 1100, bottom: 680 };
  const place = (
    toolbar: { left: number; top: number; width?: number; height?: number },
    dir: 'up' | 'down' | 'left' | 'right',
    count = 8,
    within = bounds,
  ) => {
    const { left, top, width = 220, height = 44 } = toolbar;
    const rect = { left, top, right: left + width, bottom: top + height };
    return getMorePanelBox(rect, within, dir, count, ROW, PADDING);
  };

  test('opens past the toolbar, away from the text', () => {
    // Below the text: 8px under the toolbar, centred on it.
    expect(place({ left: 440, top: 100 }, 'down')).toEqual({
      left: 370,
      top: 152,
      width: 360,
      height: 4 * ROW + 16,
      columns: 2,
    });
    // Above the text: 8px over it.
    expect(place({ left: 440, top: 500 }, 'up')).toMatchObject({ top: 500 - 8 - 160, height: 160 });
  });

  test('stays inside the page at either edge', () => {
    expect(place({ left: 10, top: 100 }, 'down').left).toBe(10);
    expect(place({ left: 870, top: 100 }, 'down').left).toBe(1100 - 10 - 360);
  });

  test('opens on the side of the text only when more of it shows there', () => {
    // 4 rows need 160px: 70px are left below, plenty above.
    expect(place({ left: 440, top: 548 }, 'down')).toMatchObject({
      top: 548 - 8 - 160,
      height: 160,
    });
    // Neither side holds it all, and the far side shows as much: it stays there.
    const short = { left: 0, top: 0, right: 1100, bottom: 264 };
    expect(place({ left: 440, top: 110 }, 'down', 8, short).top).toBe(110 + 44 + 8);
  });

  test('ends on half a row when it scrolls', () => {
    const short = { left: 0, top: 0, right: 1100, bottom: 300 };
    const box = place({ left: 440, top: 100 }, 'down', 15, short);
    // 138px below the toolbar: 3.5 rows and the panel's top edge.
    expect(box.height).toBe(8 + 3.5 * ROW);
    expect(box.top + box.height).toBeLessThanOrEqual(300 - PADDING);
  });

  test('covers the toolbar in a book too short for a row on either side of it', () => {
    // Two rows of tools in a 140px book, on a phone.
    const toolbar = { left: 135, top: 17.5, right: 465, bottom: 127.5 };
    const book = { left: 0, top: 0, right: 600, bottom: 140 };
    expect(getMorePanelBox(toolbar, book, 'down', 1, 45, 12.5)).toMatchObject({
      top: 140 - 12.5 - 61,
      height: 45 + 16,
    });
    expect(getMorePanelBox(toolbar, book, 'up', 1, 45, 12.5)).toMatchObject({
      top: 12.5,
      height: 45 + 16,
    });
  });

  test('scrolls past the toolbar where one row fits, and covers it where none does', () => {
    const toolbar = { left: 40, top: 74 };
    const book = (bottom: number) => ({ left: 0, top: 0, right: 600, bottom });
    // 58px below: a row, and the top of the next one.
    expect(place(toolbar, 'down', 5, book(194))).toMatchObject({ top: 126, height: 58 });
    // 44px on either side: a row and the panel's top edge. Then a pixel less.
    const higher = { left: 40, top: 62 };
    expect(place(higher, 'down', 5, book(168))).toMatchObject({ top: 114, height: 8 + ROW });
    expect(place({ ...higher, top: 61 }, 'down', 5, book(166))).toMatchObject({ height: 124 });
  });

  test.each([1, 5, 16])('never leaves a short book, and shows a whole row (%i tools)', (count) => {
    for (let bottom = 90; bottom <= 400; bottom += 10) {
      const book = { left: 0, top: 0, right: 600, bottom };
      for (let top = PADDING; top + 44 <= bottom - PADDING; top += 5) {
        for (const dir of ['up', 'down'] as const) {
          const box = place({ left: 40, top }, dir, count, book);
          const at = `${dir} of ${top} in ${bottom}`;
          expect(box.top, at).toBeGreaterThanOrEqual(PADDING);
          expect(box.top + box.height, at).toBeLessThanOrEqual(bottom - PADDING);
          expect(box.height, at).toBeGreaterThanOrEqual(8 + ROW);
        }
      }
    }
  });

  test('opens beside a vertical toolbar, in one column where two do not fit', () => {
    const toolbar = { left: 500, top: 200, width: 44, height: 220 };
    expect(place(toolbar, 'left')).toMatchObject({ left: 500 - 8 - 360, width: 360, columns: 2 });
    expect(place(toolbar, 'right')).toMatchObject({ left: 552, width: 360, columns: 2 });
    const narrow = { left: 0, top: 0, right: 390, bottom: 844 };
    expect(place({ ...toolbar, left: 240 }, 'left', 8, narrow)).toMatchObject({
      left: PADDING,
      width: 240 - 8 - PADDING,
      columns: 1,
    });
  });

  test('opens above or below a vertical toolbar with no room beside it', () => {
    const narrow = { left: 0, top: 0, right: 390, bottom: 844 };
    const toolbar = { left: 150, top: 400, width: 44, height: 220 };
    expect(place(toolbar, 'left', 8, narrow)).toMatchObject({ top: 400 - 8 - 160, width: 360 });
  });

  test('gives a single tool one narrow column', () => {
    expect(place({ left: 440, top: 100 }, 'down', 1)).toMatchObject({
      columns: 1,
      width: 196,
      height: ROW + 16,
    });
  });
});
