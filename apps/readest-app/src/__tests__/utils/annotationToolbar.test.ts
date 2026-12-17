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
      'askai',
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

  test('askai is opt-in: it spends the reader tokens, so it is not in the default toolbar', () => {
    expect(ALL_ANNOTATION_TOOL_TYPES).toContain('askai');
    expect(DEFAULT_ANNOTATION_TOOLBAR_ITEMS).not.toContain('askai');
    expect(getToolbarToolTypes(undefined, true)).not.toContain('askai');
    expect(getAvailableToolTypes(DEFAULT_ANNOTATION_TOOLBAR_ITEMS, true)).toContain('askai');
    expect(getToolbarToolTypes([...DEFAULT_ANNOTATION_TOOLBAR_ITEMS, 'askai'], true)).toContain(
      'askai',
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
