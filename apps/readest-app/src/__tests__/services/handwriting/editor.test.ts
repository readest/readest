// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { HandwritingEditor } from '@/services/handwriting/editor';
import type { InkStroke } from '@/services/handwriting/model';

const s = (id: string, pts: [number, number][]): InkStroke => ({
  id,
  color: '#000',
  width: 0.004,
  points: pts.map(([x, y]) => [x, y]),
});

describe('HandwritingEditor', () => {
  it('adds strokes to the page', () => {
    const ed = new HandwritingEditor();
    ed.addStroke(
      '1',
      s('a', [
        [0.1, 0.1],
        [0.2, 0.2],
      ]),
    );
    expect(ed.strokes('1').map((x) => x.id)).toEqual(['a']);
  });

  it('ignores empty strokes', () => {
    const ed = new HandwritingEditor();
    ed.addStroke('1', s('a', []));
    expect(ed.strokes('1')).toEqual([]);
  });

  it('undoes and redoes the last stroke', () => {
    const ed = new HandwritingEditor();
    ed.addStroke(
      '1',
      s('a', [
        [0, 0],
        [1, 1],
      ]),
    );
    ed.addStroke(
      '1',
      s('b', [
        [0, 0],
        [1, 1],
      ]),
    );
    ed.undo('1');
    expect(ed.strokes('1').map((x) => x.id)).toEqual(['a']);
    ed.redo('1');
    expect(ed.strokes('1').map((x) => x.id)).toEqual(['a', 'b']);
  });

  it('clears redo history when a new stroke is added', () => {
    const ed = new HandwritingEditor();
    ed.addStroke(
      '1',
      s('a', [
        [0, 0],
        [1, 1],
      ]),
    );
    ed.undo('1');
    ed.addStroke(
      '1',
      s('b', [
        [0, 0],
        [1, 1],
      ]),
    );
    ed.redo('1');
    expect(ed.strokes('1').map((x) => x.id)).toEqual(['b']);
  });

  it('erases every stroke the eraser path touches and can undo the erase', () => {
    const ed = new HandwritingEditor();
    ed.addStroke(
      '1',
      s('a', [
        [0.1, 0.5],
        [0.9, 0.5],
      ]),
    );
    ed.addStroke(
      '1',
      s('b', [
        [0.1, 0.9],
        [0.9, 0.9],
      ]),
    );
    const erased = ed.erase(
      '1',
      [
        [0.5, 0.45],
        [0.5, 0.55],
      ],
      0.02,
    );
    expect(erased).toBe(1);
    expect(ed.strokes('1').map((x) => x.id)).toEqual(['b']);
    ed.undo('1');
    expect(
      ed
        .strokes('1')
        .map((x) => x.id)
        .sort(),
    ).toEqual(['a', 'b']);
  });

  it('does not erase strokes the eraser misses', () => {
    const ed = new HandwritingEditor();
    ed.addStroke(
      '1',
      s('a', [
        [0.1, 0.5],
        [0.9, 0.5],
      ]),
    );
    expect(ed.erase('1', [[0.5, 0.8]], 0.02)).toBe(0);
  });

  it('clears a page and can undo the clear', () => {
    const ed = new HandwritingEditor();
    ed.addStroke(
      '1',
      s('a', [
        [0, 0],
        [1, 1],
      ]),
    );
    ed.clear('1');
    expect(ed.strokes('1')).toEqual([]);
    ed.undo('1');
    expect(ed.strokes('1').map((x) => x.id)).toEqual(['a']);
  });

  it('keeps pages independent', () => {
    const ed = new HandwritingEditor();
    ed.addStroke(
      '1',
      s('a', [
        [0, 0],
        [1, 1],
      ]),
    );
    ed.addStroke(
      '2',
      s('b', [
        [0, 0],
        [1, 1],
      ]),
    );
    ed.clear('1');
    expect(ed.strokes('2').map((x) => x.id)).toEqual(['b']);
  });

  it('starts from stored pages', () => {
    const ed = new HandwritingEditor({ '1': { strokes: [s('a', [[0, 0]])], updatedAt: 5 } });
    expect(ed.strokes('1').map((x) => x.id)).toEqual(['a']);
    expect(ed.pageKeys()).toEqual(['1']);
  });

  it('notifies listeners once per change', () => {
    const ed = new HandwritingEditor();
    let n = 0;
    ed.subscribe(() => n++);
    ed.addStroke(
      '1',
      s('a', [
        [0, 0],
        [1, 1],
      ]),
    );
    ed.undo('1');
    expect(n).toBe(2);
  });

  it('finds a stroke under a tap', () => {
    const ed = new HandwritingEditor();
    ed.addStroke(
      'a',
      s('1', [
        [0.1, 0.5],
        [0.9, 0.5],
      ]),
    );
    expect(ed.hits('a', [0.5, 0.505], 0.01)).toBe(true);
    expect(ed.hits('a', [0.5, 0.6], 0.01)).toBe(false);
  });

  it('erases and hit-tests strokes where they are placed now', () => {
    // A text-anchored stroke is stored as offsets from its anchor; `place`
    // maps it onto the current page, and only that placement counts.
    const ed = new HandwritingEditor();
    ed.addStroke('sec:1', {
      ...s('pinned', [
        [0, 0],
        [1, 0],
      ]),
      anchor: 'epubcfi(/6/4!/4/2,/1:0,/1:1)',
    });
    const place = () => [
      [
        [0.2, 0.5],
        [0.8, 0.5],
      ] as [number, number][],
    ];
    expect(ed.hits('sec:1', [0.5, 0.5], 0.01, place)).toBe(true);
    expect(ed.hits('sec:1', [0.5, 0.5], 0.01, () => null)).toBe(false);
    ed.erase(
      'sec:1',
      [
        [0.5, 0.4],
        [0.5, 0.6],
      ],
      0.01,
      () => null,
    );
    expect(ed.strokes('sec:1')).toHaveLength(1);
    ed.erase(
      'sec:1',
      [
        [0.5, 0.4],
        [0.5, 0.6],
      ],
      0.01,
      place,
    );
    expect(ed.strokes('sec:1')).toHaveLength(0);
  });

  describe('edits to chosen strokes', () => {
    const drawn = () => {
      const ed = new HandwritingEditor();
      ed.addStroke('1', s('a', [[0.1, 0.1]]));
      ed.addStroke('1', s('b', [[0.2, 0.2]]));
      ed.addStroke('2', s('c', [[0.3, 0.3]]));
      return ed;
    };
    const colors = (ed: HandwritingEditor) =>
      ['1', '2'].map((page) => ed.strokes(page).map(({ color }) => color));
    const ids = (ed: HandwritingEditor) =>
      ['1', '2'].map((page) => ed.strokes(page).map(({ id }) => id));

    it('recolor them on every page they are on, as one undo step', () => {
      const ed = drawn();
      expect(ed.recolor(['a', 'c'], '#1f6feb')).toEqual(['1', '2']);
      expect(colors(ed)).toEqual([['#1f6feb', '#000'], ['#1f6feb']]);
      ed.undo('1');
      expect(colors(ed)).toEqual([['#000', '#000'], ['#000']]);
      ed.redo('2');
      expect(colors(ed)).toEqual([['#1f6feb', '#000'], ['#1f6feb']]);
    });

    it('add no undo step when they have the color already', () => {
      const ed = drawn();
      expect(ed.recolor(['a', 'c'], '#000')).toEqual([]);
      ed.undo('2');
      expect(ids(ed)).toEqual([['a', 'b'], []]);
    });

    it('delete them on every page they are on, as one undo step', () => {
      const ed = drawn();
      expect(ed.remove(['b', 'c'])).toEqual(['1', '2']);
      expect(ids(ed)).toEqual([['a'], []]);
      ed.undo('2');
      expect(ids(ed)).toEqual([['a', 'b'], ['c']]);
    });

    it('undo over several pages from the last edit back, and redo forward', () => {
      const ed = drawn();
      ed.recolor(['a', 'c'], '#1f6feb');
      const undone = [1, 2, 3].map(() => {
        ed.undo('1', '2');
        return [colors(ed).flat().includes('#1f6feb'), ids(ed)];
      });
      expect(undone).toEqual([
        [false, [['a', 'b'], ['c']]],
        [false, [['a', 'b'], []]],
        [false, [['a'], []]],
      ]);
      ed.redo('1', '2');
      expect(ids(ed)).toEqual([['a', 'b'], []]);
      ed.redo('1', '2');
      ed.redo('1', '2');
      expect(colors(ed)).toEqual([['#1f6feb', '#000'], ['#1f6feb']]);
    });

    it('leave nothing to redo after a new edit on one of the pages', () => {
      const ed = drawn();
      ed.undo('1', '2');
      ed.addStroke('1', s('d', [[0.4, 0.4]]));
      ed.redo('1', '2');
      expect(ids(ed)).toEqual([['a', 'b', 'd'], []]);
    });

    it('are not made again on one page after a new edit on the other', () => {
      const ed = drawn();
      ed.recolor(['a', 'c'], '#1f6feb');
      ed.undo('1', '2');
      ed.addStroke('1', s('d', [[0.4, 0.4]]));
      ed.undo('1', '2');
      ed.redo('1', '2');
      expect(ids(ed)).toEqual([['a', 'b', 'd'], ['c']]);
      expect(colors(ed).flat()).not.toContain('#1f6feb');
    });

    it('leave what came before them to redo on the other page', () => {
      const ed = drawn();
      ed.recolor(['a', 'c'], '#1f6feb');
      ed.undo('1', '2');
      ed.undo('2');
      ed.addStroke('1', s('d', [[0.4, 0.4]]));
      ed.redo('2');
      expect(ids(ed)).toEqual([['a', 'b', 'd'], ['c']]);
      ed.redo('2');
      expect(colors(ed).flat()).not.toContain('#1f6feb');
    });

    it('leave a later stroke on another page alone when undone', () => {
      const ed = drawn();
      ed.recolor(['a', 'c'], '#1f6feb');
      ed.addStroke('2', s('d', [[0.4, 0.4]]));
      ed.undo('1');
      expect(colors(ed)).toEqual([
        ['#000', '#000'],
        ['#1f6feb', '#000'],
      ]);
    });
  });
});
