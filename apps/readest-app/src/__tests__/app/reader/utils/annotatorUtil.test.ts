import { describe, expect, it } from 'vitest';
import {
  copyExcerpt,
  withBackfilledPages,
  decideAnnotationDraw,
  getHandlePositionsFromRange,
  drawAnnotationOverlay,
  filterBooknotes,
  filterExportGroups,
  findAnnotationAtCfi,
  getAnnotationOverlayColor,
  mergeRestyledAnnotation,
  resolveAnnotationClick,
  summarizeAnnotationHub,
} from '@/app/reader/utils/annotatorUtil';
import { SystemSettings } from '@/types/settings';
import { ViewSettings } from '@/types/book';
import { BookNote, BooknoteGroup } from '@/types/book';
import { NOTE_PREFIX } from '@/types/view';

const makeNote = (over: Partial<BookNote>): BookNote => ({
  id: 'id',
  type: 'annotation',
  cfi: 'epubcfi(/6/4!/4)',
  note: '',
  createdAt: 1,
  updatedAt: 1,
  ...over,
});

describe('decideAnnotationDraw', () => {
  it('returns bubble for a note-prefixed overlay value regardless of style', () => {
    expect(decideAnnotationDraw(`${NOTE_PREFIX}epubcfi(/6/4!/4)`, 'highlight')).toBe('bubble');
    expect(decideAnnotationDraw(`${NOTE_PREFIX}epubcfi(/6/4!/4)`, undefined)).toBe('bubble');
  });

  it('returns the style kind for a plain cfi overlay value', () => {
    expect(decideAnnotationDraw('epubcfi(/6/4!/4)', 'highlight')).toBe('highlight');
    expect(decideAnnotationDraw('epubcfi(/6/4!/4)', 'underline')).toBe('underline');
    expect(decideAnnotationDraw('epubcfi(/6/4!/4)', 'squiggly')).toBe('squiggly');
  });

  it('returns none when there is no style and it is not a note overlay', () => {
    expect(decideAnnotationDraw('epubcfi(/6/4!/4)', undefined)).toBe('none');
    expect(decideAnnotationDraw(undefined, undefined)).toBe('none');
  });

  it("returns group for another reading-group member's highlight, whatever its style", () => {
    expect(decideAnnotationDraw('group-note:user-1:note-1', 'highlight')).toBe('group');
    expect(decideAnnotationDraw('group-note:user-1:note-1', undefined)).toBe('group');
  });

  it('returns global for a copy of a global annotation, whatever its style', () => {
    expect(decideAnnotationDraw('epubcfi(/6/4!/4)#g3-0', 'highlight')).toBe('global');
    expect(decideAnnotationDraw('epubcfi(/6/4!/4)#g3-0', undefined)).toBe('global');
  });
});

describe('drawAnnotationOverlay for a global copy', () => {
  const draw = (eink = false) => {
    const calls: Array<{ func: unknown; opts?: Record<string, unknown> }> = [];
    const range = document.createRange();
    range.selectNodeContents(document.body);
    drawAnnotationOverlay(
      {
        draw: (func, opts) => calls.push({ func, opts }),
        annotation: { ...makeNote({ style: 'highlight', color: 'yellow' }), value: 'cfi#g0-0' },
        doc: document,
        range,
      },
      {
        settings: {
          globalReadSettings: { customHighlightColors: {} },
        } as unknown as SystemSettings,
        viewSettings: {
          isEink: eink,
          isColorEink: false,
          vertical: false,
          defaultFontSize: 16,
          lineHeight: 1.5,
        } as ViewSettings,
        isDarkMode: false,
        isMobile: false,
      },
    );
    return calls;
  };

  const render = (eink = false) => {
    const calls = draw(eink);
    expect(calls).toHaveLength(1);
    const { func, opts } = calls[0]!;
    const rects = [{ left: 10, top: 0, right: 50, bottom: 20, width: 40, height: 20 }];
    return (func as (r: unknown, o: unknown) => SVGGElement)(rects, opts);
  };

  it('draws a dashed underline in the tinted text color, not the highlight', () => {
    const g = render();
    // The theme variable, not a resolved color: overlays aren't redrawn on a
    // theme switch, so a baked-in dark-mode color stayed on a light page.
    expect(g.style.getPropertyValue('stroke')).toBe('var(--color-base-content)');
    expect(g.getAttribute('stroke-opacity')).toBe('0.5');
    // A fine dotted rule: 1px, with dashes as long as the gaps.
    expect(g.getAttribute('stroke-width')).toBe('1');
    expect(g.getAttribute('stroke-dasharray')).toBe('2 2');
    const line = g.querySelector('line')!;
    expect(line.getAttribute('x1')).toBe('10');
    expect(line.getAttribute('x2')).toBe('50');
    expect(line.getAttribute('y1')).toBe(line.getAttribute('y2'));
  });

  it('draws at full opacity, still dashed, on black-and-white e-ink', () => {
    const g = render(true);
    expect(g.style.getPropertyValue('stroke')).toBe('var(--color-base-content)');
    expect(g.getAttribute('stroke-opacity')).toBe('1');
    expect(g.getAttribute('stroke-dasharray')).toBe('2 2');
  });
});

describe("drawAnnotationOverlay for a group member's highlight", () => {
  const render = (eink = false) => {
    const calls: Array<{ func: unknown; opts?: Record<string, unknown> }> = [];
    const range = document.createRange();
    range.selectNodeContents(document.body);
    drawAnnotationOverlay(
      {
        draw: (func, opts) => calls.push({ func, opts }),
        annotation: {
          ...makeNote({ style: 'highlight', color: 'green' }),
          value: 'group-note:user-1:note-1',
        },
        doc: document,
        range,
      },
      {
        settings: {
          globalReadSettings: { customHighlightColors: {} },
        } as unknown as SystemSettings,
        viewSettings: {
          isEink: eink,
          isColorEink: false,
          vertical: false,
          defaultFontSize: 16,
          lineHeight: 1.5,
        } as ViewSettings,
        isDarkMode: false,
        isMobile: false,
      },
    );
    expect(calls).toHaveLength(1);
    const { func, opts } = calls[0]!;
    const rects = [{ left: 10, top: 0, right: 50, bottom: 20, width: 40, height: 20 }];
    return (func as (r: unknown, o: unknown) => SVGGElement)(rects, opts);
  };

  it("draws a dashed underline in the member's color, not a filled highlight", () => {
    const g = render();
    // The green highlight color (#4ade80), as the DOM reports it.
    expect(g.style.getPropertyValue('stroke')).toBe('rgb(74, 222, 128)');
    expect(g.getAttribute('stroke-width')).toBe('2');
    expect(g.getAttribute('stroke-dasharray')).toBe('6 3');
  });

  it('stays apart from a global copy on black-and-white e-ink by its stroke', () => {
    const g = render(true);
    expect(g.style.getPropertyValue('stroke')).toBe('var(--color-base-content)');
    expect(g.getAttribute('stroke-width')).toBe('2');
    expect(g.getAttribute('stroke-dasharray')).toBe('6 3');
  });
});

describe('resolveAnnotationClick', () => {
  const global = makeNote({
    id: 'g',
    cfi: 'epubcfi(/6/4!/4)',
    style: 'highlight',
    color: 'yellow',
    note: 'Dwarf king',
    global: true,
  });

  it('opens the note when a copy of a global annotation with a note is clicked', () => {
    expect(resolveAnnotationClick('epubcfi(/6/4!/4)#g2-0', [global])).toEqual({
      annotation: global,
      cfi: 'epubcfi(/6/4!/4)',
      isNote: true,
      isCopy: true,
    });
  });

  it('opens the highlight when a copy of a global annotation without a note is clicked', () => {
    const plain = { ...global, note: '' };
    expect(resolveAnnotationClick('epubcfi(/6/4!/4)#g2-0', [plain])).toEqual({
      annotation: plain,
      cfi: 'epubcfi(/6/4!/4)',
      isNote: false,
      isCopy: true,
    });
  });

  it('keeps the highlight and the bubble apart at the home anchor', () => {
    expect(resolveAnnotationClick('epubcfi(/6/4!/4)', [global])?.isNote).toBe(false);
    expect(resolveAnnotationClick(`${NOTE_PREFIX}epubcfi(/6/4!/4)`, [global])?.isNote).toBe(true);
  });
});

describe('findAnnotationAtCfi', () => {
  it('finds the live annotation at the cfi', () => {
    const notes = [makeNote({ id: 'a', cfi: 'X' }), makeNote({ id: 'b', cfi: 'Y' })];
    expect(findAnnotationAtCfi(notes, 'Y')).toBe(1);
  });

  it('ignores deleted annotations and non-annotation types', () => {
    const notes = [
      makeNote({ id: 'a', cfi: 'X', deletedAt: 5 }),
      makeNote({ id: 'b', cfi: 'X', type: 'bookmark' }),
    ];
    expect(findAnnotationAtCfi(notes, 'X')).toBe(-1);
  });
});

describe('mergeRestyledAnnotation', () => {
  it('keeps the existing id, note, text, createdAt, and global while taking the new style/color', () => {
    const existing = makeNote({
      id: 'a',
      style: 'highlight',
      color: 'yellow',
      note: 'hi',
      text: 'word',
      global: true,
      createdAt: 100,
    });
    const restyled = makeNote({
      id: 'tmp',
      style: 'underline',
      color: 'red',
      note: '',
      text: 'word',
      createdAt: 200,
      updatedAt: 200,
    });
    const merged = mergeRestyledAnnotation(existing, restyled);
    expect(merged.id).toBe('a');
    expect(merged.style).toBe('underline');
    expect(merged.color).toBe('red');
    expect(merged.note).toBe('hi');
    expect(merged.global).toBe(true);
    expect(merged.createdAt).toBe(100);
    expect(merged.updatedAt).toBe(200);
  });

  // A restyle keeps the cfi, so the sync anchors already on the record stay
  // valid; dropping them made the next push treat the note as never synced.
  it('keeps fields of the existing record that the restyle does not set', () => {
    const existing = makeNote({
      id: 'a',
      xpointer0: '/body/DocFragment[3]/body/p[2]/text().0',
      xpointer1: '/body/DocFragment[3]/body/p[2]/text().4',
      bookHash: 'hash',
      metaHash: 'meta',
    });
    const restyled = makeNote({ id: 'tmp', style: 'underline' });
    const merged = mergeRestyledAnnotation(existing, restyled);
    expect(merged).toMatchObject({
      xpointer0: existing.xpointer0,
      xpointer1: existing.xpointer1,
      bookHash: 'hash',
      metaHash: 'meta',
      style: 'underline',
    });
  });
});

describe('filterExportGroups', () => {
  const group = (booknotes: BookNote[], over: Partial<BooknoteGroup> = {}): BooknoteGroup => ({
    id: 0,
    href: 'h',
    label: 'Chapter',
    booknotes,
    ...over,
  });

  it('keeps everything when nothing is excluded', () => {
    const groups = [group([makeNote({ color: 'yellow' }), makeNote({ color: 'red' })])];
    const result = filterExportGroups(groups, { excludedColors: [], excludedStyles: [] });
    expect(result.groups[0]!.booknotes).toHaveLength(2);
    expect(result.applyColorFilter).toBe(true);
    expect(result.distinctColors).toEqual(['red', 'yellow']);
  });

  it('excludes a color and keeps the others', () => {
    const groups = [
      group([makeNote({ id: 'a', color: 'yellow' }), makeNote({ id: 'b', color: 'red' })]),
    ];
    const result = filterExportGroups(groups, { excludedColors: ['red'], excludedStyles: [] });
    expect(result.groups[0]!.booknotes.map((n) => n.id)).toEqual(['a']);
  });

  it('excludes a style and keeps the others', () => {
    const groups = [
      group([
        makeNote({ id: 'a', color: 'yellow', style: 'highlight' }),
        makeNote({ id: 'b', color: 'yellow', style: 'underline' }),
      ]),
    ];
    const result = filterExportGroups(groups, {
      excludedColors: [],
      excludedStyles: ['underline'],
    });
    expect(result.groups[0]!.booknotes.map((n) => n.id)).toEqual(['a']);
  });

  it('combines color and style filters with AND', () => {
    const groups = [
      group([
        makeNote({ id: 'a', color: 'yellow', style: 'highlight' }),
        makeNote({ id: 'b', color: 'red', style: 'highlight' }),
        makeNote({ id: 'c', color: 'yellow', style: 'underline' }),
      ]),
    ];
    const result = filterExportGroups(groups, {
      excludedColors: ['red'],
      excludedStyles: ['underline'],
    });
    expect(result.groups[0]!.booknotes.map((n) => n.id)).toEqual(['a']);
  });

  it('drops groups that become empty', () => {
    const groups = [
      group([makeNote({ id: 'a', color: 'red' })], { href: 'h1' }),
      group([makeNote({ id: 'b', color: 'yellow' })], { href: 'h2' }),
    ];
    const result = filterExportGroups(groups, { excludedColors: ['red'], excludedStyles: [] });
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0]!.href).toBe('h2');
  });

  it('always keeps notes without a color or style (e.g. bookmarks)', () => {
    const groups = [
      group([
        makeNote({ id: 'a', color: 'yellow' }),
        makeNote({ id: 'b', color: 'red' }),
        makeNote({ id: 'bm', type: 'bookmark', color: undefined, style: undefined }),
      ]),
    ];
    const result = filterExportGroups(groups, {
      excludedColors: ['red', 'yellow'],
      excludedStyles: [],
    });
    expect(result.groups[0]!.booknotes.map((n) => n.id)).toEqual(['bm']);
  });

  it('does not apply the color filter when fewer than two colors are present', () => {
    const groups = [
      group([makeNote({ id: 'a', color: 'yellow' }), makeNote({ id: 'b', color: 'yellow' })]),
    ];
    const result = filterExportGroups(groups, { excludedColors: ['yellow'], excludedStyles: [] });
    expect(result.applyColorFilter).toBe(false);
    expect(result.groups[0]!.booknotes).toHaveLength(2);
  });

  it('orders distinct colors by default palette then custom, and styles canonically', () => {
    const groups = [
      group([
        makeNote({ color: '#abcdef', style: 'squiggly' }),
        makeNote({ color: 'blue', style: 'highlight' }),
        makeNote({ color: 'red', style: 'underline' }),
      ]),
    ];
    const result = filterExportGroups(groups, { excludedColors: [], excludedStyles: [] });
    expect(result.distinctColors).toEqual(['red', 'blue', '#abcdef']);
    expect(result.distinctStyles).toEqual(['highlight', 'underline', 'squiggly']);
  });
});

describe('summarizeAnnotationHub', () => {
  it('counts live annotations without double-counting noted annotations', () => {
    const counts = summarizeAnnotationHub([
      makeNote({ id: 'a' }),
      makeNote({ id: 'b', note: 'thought' }),
      makeNote({ id: 'c' }),
    ]);
    expect(counts).toEqual({ annotations: 3 });
  });

  it('ignores tombstoned source material', () => {
    const counts = summarizeAnnotationHub([
      makeNote({ id: 'a' }),
      makeNote({ id: 'b', deletedAt: 2 }),
      makeNote({ id: 'c', type: 'excerpt' }),
      makeNote({ id: 'd', type: 'excerpt', deletedAt: 3 }),
    ]);
    expect(counts).toEqual({ annotations: 1 });
  });

  it('keeps the With notes filter as a subset of the annotation total', () => {
    const notes = [makeNote({ note: '   ' })];
    expect(summarizeAnnotationHub(notes)).toEqual({ annotations: 1 });
    expect(filterBooknotes(notes, { kind: 'notes', query: '' }).length).toBe(1);
  });

  it('returns zeroes for an empty list', () => {
    expect(summarizeAnnotationHub([])).toEqual({ annotations: 0 });
  });

  it('excludes the notebook document', () => {
    expect(
      summarizeAnnotationHub([makeNote({ id: 'notebook', type: 'notebook', note: '# Notes' })]),
    ).toEqual({ annotations: 0 });
  });
});

/**
 * B&W e-ink composites highlight overlays with `mix-blend-mode: difference` at
 * full opacity (useTheme.ts), so the fill is an inversion mask, not a paint
 * color. Difference is `|backdrop - source|`, which makes black its identity
 * element: a black mask leaves the page pixel-for-pixel unchanged and the
 * highlight simply does not exist. Masking with the theme background therefore
 * erased every highlight in dark mode, and because overlays keep the fill they
 * were drawn with, switching back to light stayed broken until reload (#5667).
 *
 * Underline and squiggly are stroked without a blend mode, so they still take
 * the theme ink.
 */
describe('getAnnotationOverlayColor', () => {
  const LIGHT_EINK = { isBwEink: true, isDarkMode: false };
  const DARK_EINK = { isBwEink: true, isDarkMode: true };
  const PAGE = [255, 255, 255];
  const INK = [0, 0, 0];

  const toRgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  // How the compositor resolves `mix-blend-mode: difference` per channel.
  const difference = (backdrop: number[], source: number[]) =>
    backdrop.map((channel, i) => Math.abs(channel - source[i]!));

  it('masks the highlight with one theme-independent color', () => {
    expect(getAnnotationOverlayColor('highlight', '#fef08a', DARK_EINK)).toBe(
      getAnnotationOverlayColor('highlight', '#fef08a', LIGHT_EINK),
    );
  });

  it('swaps page and ink on a light e-ink page', () => {
    const mask = toRgb(getAnnotationOverlayColor('highlight', '#fef08a', LIGHT_EINK));

    expect(difference(PAGE, mask)).toEqual(INK);
    expect(difference(INK, mask)).toEqual(PAGE);
  });

  it('swaps page and ink on a dark e-ink page', () => {
    const mask = toRgb(getAnnotationOverlayColor('highlight', '#fef08a', DARK_EINK));

    // The dark page paints ink where light paints page, so the same mask has
    // to invert both. A mask of `#000000` returned the backdrop untouched.
    expect(difference(INK, mask)).toEqual(PAGE);
    expect(difference(PAGE, mask)).toEqual(INK);
  });

  it('strokes the unblended styles in the theme ink', () => {
    expect(getAnnotationOverlayColor('underline', '#fef08a', LIGHT_EINK)).toBe('#000000');
    expect(getAnnotationOverlayColor('squiggly', '#fef08a', DARK_EINK)).toBe('#ffffff');
  });

  it('passes the annotation color through off B&W e-ink', () => {
    for (const style of ['highlight', 'underline', 'squiggly'] as const) {
      expect(
        getAnnotationOverlayColor(style, '#fef08a', { isBwEink: false, isDarkMode: true }),
      ).toBe('#fef08a');
    }
  });
});

describe('annotation handle coordinate spaces', () => {
  it('keeps host-document popup handle positions in viewport coordinates', () => {
    const grid = document.createElement('div');
    grid.id = 'gridcell-popup-book';
    grid.textContent = 'popup annotation';
    document.body.append(grid);
    try {
      const range = document.createRange();
      range.selectNodeContents(grid.firstChild!);
      range.getClientRects = () => [new DOMRect(10, 20, 100, 20)] as unknown as DOMRectList;
      expect(getHandlePositionsFromRange('popup-book', range, false)).toEqual({
        start: { x: 10, y: 20 },
        end: { x: 110, y: 40 },
      });
    } finally {
      grid.remove();
    }
  });
});

describe('copyExcerpt', () => {
  const fields = { cfi: 'epubcfi(/6/4)', text: 'again', page: 3 };

  it('keeps a replaced excerpt hidden from the group', () => {
    const existing = {
      id: 'e1',
      type: 'excerpt',
      cfi: fields.cfi,
      note: '',
      text: 'first',
      createdAt: 1,
      updatedAt: 2,
      private: true,
      privateUpdatedAt: 2,
    } as BookNote;
    expect(copyExcerpt(existing, fields, 100)).toMatchObject({
      id: 'e1',
      text: 'again',
      createdAt: 1,
      updatedAt: 100,
      private: true,
      privateUpdatedAt: 2,
    });
  });

  it('makes a new excerpt shared', () => {
    const excerpt = copyExcerpt(null, fields, 100);
    expect(excerpt).toMatchObject({ type: 'excerpt', createdAt: 100, updatedAt: 100 });
    expect('private' in excerpt).toBe(false);
  });
});

describe('withBackfilledPages', () => {
  it('adds the computed pages to the notes as they are now', () => {
    const note = (id: string, extra: Partial<BookNote> = {}) =>
      ({
        id,
        type: 'annotation',
        cfi: 'c',
        note: '',
        createdAt: 1,
        updatedAt: 1,
        ...extra,
      }) as BookNote;
    // Hidden from the group while the pages were computed.
    const current = [note('a', { private: true, updatedAt: 5 }), note('b', { page: 9 }), note('c')];
    expect(
      withBackfilledPages(
        current,
        new Map([
          ['a', 4],
          ['b', 2],
        ]),
      ),
    ).toEqual([
      note('a', { private: true, updatedAt: 5, page: 4 }),
      note('b', { page: 9 }),
      note('c'),
    ]);
  });
});
