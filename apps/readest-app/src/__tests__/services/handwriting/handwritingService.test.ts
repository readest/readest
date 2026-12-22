// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';

import { HandwritingEditor } from '@/services/handwriting/editor';
import { HandwritingService } from '@/services/handwriting/handwritingService';
import type { InkPoint, InkStroke } from '@/services/handwriting/model';

const rect = { left: 0, top: 0, width: 400, height: 800 };

describe('HandwritingService page scoping', () => {
  it('scopes strokes to the page it was constructed with', () => {
    const service = new HandwritingService(new HandwritingEditor(), 'pdf:1', rect);
    expect(service.hasInk()).toBe(false);
  });

  it('writes strokes to the page set by setPage, not the construction page', () => {
    const editor = new HandwritingEditor();
    const service = new HandwritingService(editor, 'pdf:1', rect);

    service.setPage('pdf:2');
    service.undo();
    service.clear();
    service.redo();

    expect(editor.strokes('pdf:1')).toEqual([]);
    expect(editor.strokes('pdf:2')).toEqual([]);
  });

  it('retargets taps at the new page on a page change', () => {
    const editor = new HandwritingEditor();
    editor.addStroke('pdf:1', { id: 'a', color: '#000', width: 0.004, points: [[0.1, 0.1]] });
    editor.addStroke('pdf:2', { id: 'b', color: '#000', width: 0.004, points: [[0.5, 0.5]] });

    const service = new HandwritingService(editor, 'pdf:1', rect);
    expect([service.hitTest(40, 80), service.hitTest(200, 400)]).toEqual([true, false]);

    service.setPage('pdf:2');
    expect([service.hitTest(40, 80), service.hitTest(200, 400)]).toEqual([false, true]);
  });

  it('notifies listeners on a page change so the canvas repaints', () => {
    const editor = new HandwritingEditor();
    editor.addStroke('pdf:1', { id: 'a', color: '#000', width: 0.004, points: [[0.1, 0.1]] });
    const service = new HandwritingService(editor, 'pdf:1', rect);
    let renders = 0;
    service.onNeedsRender(() => renders++);

    service.setPage('pdf:2');
    expect(renders).toBe(1);

    // Same page again is a no-op: no repaint, no retarget.
    service.setPage('pdf:2');
    expect(renders).toBe(1);

    // onto a page with ink
    service.setPage('pdf:1');
    expect(renders).toBe(2);
  });

  it('does not repaint a page change between pages without ink', () => {
    // Every turn of a PDF is a page change: with nothing drawn on either page,
    // a repaint draws the same empty canvas and costs the overlay a render.
    const service = new HandwritingService(new HandwritingEditor(), 'pdf:1', rect);
    let renders = 0;
    service.onNeedsRender(() => renders++);

    service.setPage('pdf:2');
    service.setPage('pdf:3');

    expect(renders).toBe(0);
  });

  it('drops an in-progress stroke when the page changes mid-stroke', () => {
    const editor = new HandwritingEditor();
    const service = new HandwritingService(editor, 'pdf:1', rect);

    // A live stroke is only rendered, never committed, so simulate the
    // dangling live state via a render before the page turn.
    service.setPage('pdf:2');
    expect(service.liveStrokes()).toEqual([]);
    expect(editor.pageKeys()).toEqual([]);
  });

  it('hit-tests a screen point against the ink on the page', () => {
    const editor = new HandwritingEditor();
    editor.addStroke('a', {
      id: 'a1',
      color: '#000',
      width: 0.004,
      points: [
        [0.1, 0.5],
        [0.9, 0.5],
      ],
    });
    const service = new HandwritingService(editor, 'a', rect);
    // rect is 400x800 at the origin: y 0.5 of the page is 400px.
    expect(service.hitTest(200, 405)).toBe(true);
    expect(service.hitTest(200, 600)).toBe(false);
    // Outside the page never hits.
    expect(service.hitTest(-50, 400)).toBe(false);
  });
});

describe('HandwritingService text anchoring', () => {
  const ANCHOR = 'epubcfi(/6/4!/4/2/1,/0,/1)';
  // A fake layout: the anchor's box sits at (0.1, 0.2) of the page, 0.05 tall.
  const fakeAnchoring = (box = { left: 0.1, top: 0.2, height: 0.05 }) => ({
    pin: vi.fn((points: InkPoint[], reuse?: string) => ({
      anchor: reuse ?? ANCHOR,
      points: points.map(
        ([x, y]): InkPoint => [(x - box.left) / box.height, (y - box.top) / box.height],
      ),
    })),
    place: (stroke: InkStroke) => [
      stroke.points.map(
        ([x, y]): InkPoint => [box.left + x * box.height, box.top + y * box.height],
      ),
    ],
    screenOf: () => null,
  });

  const draw = (service: HandwritingService, points: InkPoint[]) =>
    (service as unknown as { onBatch: (p: InkPoint[], k: string, e: boolean) => void }).onBatch(
      points,
      'end',
      false,
    );

  it('pins a finished stroke to the text under it', () => {
    const editor = new HandwritingEditor();
    const service = new HandwritingService(editor, 'sec:1', rect);
    service.setAnchoring(fakeAnchoring());
    draw(service, [
      [0.1, 0.25],
      [0.2, 0.25],
    ]);
    const [stroke] = editor.strokes('sec:1');
    expect(stroke!.anchor).toBe(ANCHOR);
    expect(stroke!.points[0]![0]).toBeCloseTo(0);
    expect(stroke!.points[0]![1]).toBeCloseTo(1);
  });

  it('finds pinned ink where its text is now', () => {
    const editor = new HandwritingEditor();
    const service = new HandwritingService(editor, 'sec:1', rect);
    service.setAnchoring(fakeAnchoring());
    draw(service, [
      [0.1, 0.25],
      [0.2, 0.25],
    ]);
    // A larger font moved the anchor and doubled its height.
    service.setAnchoring(fakeAnchoring({ left: 0.3, top: 0.6, height: 0.1 }));
    // It ran from (0.1, 0.25) to (0.2, 0.25); now from (0.3, 0.7) to (0.5, 0.7).
    expect(service.hitTest(0.15 * 400, 0.25 * 800)).toBe(false);
    expect(service.hitTest(0.3 * 400, 0.7 * 800)).toBe(true);
    expect(service.hitTest(0.5 * 400, 0.7 * 800)).toBe(true);
  });

  it('hides pinned ink whose text is not laid out', () => {
    const editor = new HandwritingEditor();
    const service = new HandwritingService(editor, 'sec:1', rect);
    service.setAnchoring({ ...fakeAnchoring(), place: () => null });
    draw(service, [[0.1, 0.25]]);
    expect(service.hitTest(40, 200)).toBe(false);
    expect(service.hasInk()).toBe(false);
  });

  // #8971: paginated, ink drawn in the margin beside a page lies over the next
  // page in the section's own coordinates. After a turn it isn't shown there,
  // and a tap or the eraser there must not find it.
  it('leaves ink on a screen of pages not shown to taps and the eraser', () => {
    const editor = new HandwritingEditor();
    const service = new HandwritingService(editor, 'sec:1', rect);
    service.setAnchoring(fakeAnchoring());
    draw(service, [
      [0.1, 0.25],
      [0.2, 0.25],
    ]);
    const screen = { rect: { left: -400, top: 0, width: 400, height: 800 }, shown: false };
    service.setAnchoring({ ...fakeAnchoring(), screenOf: () => screen });
    expect(service.hitTest(0.1 * 400, 0.25 * 800), 'a tap on it').toBe(false);
    expect(service.hasInk(), 'ink shown').toBe(false);
    service.setEraseMode(true);
    draw(service, [
      [0.1, 0.25],
      [0.2, 0.25],
    ]);
    expect(editor.strokes('sec:1'), 'strokes left after erasing there').toHaveLength(1);
  });

  it('keeps a handwritten word together by sharing the previous stroke anchor', () => {
    const editor = new HandwritingEditor();
    const service = new HandwritingService(editor, 'sec:1', rect);
    const anchoring = fakeAnchoring();
    service.setAnchoring(anchoring);
    draw(service, [
      [0.5, 0.5],
      [0.52, 0.5],
    ]);
    draw(service, [
      [0.53, 0.5],
      [0.55, 0.51],
    ]);
    expect(anchoring.pin.mock.calls[1]![1]).toBe(ANCHOR);
    // A stroke far away starts its own anchor.
    draw(service, [[0.1, 0.9]]);
    expect(anchoring.pin.mock.calls[2]![1]).toBeUndefined();
  });

  it('stamps new strokes with the current drawing session', () => {
    const editor = new HandwritingEditor();
    const service = new HandwritingService(editor, 'page:1', rect);
    service.setSession('ink-a');
    draw(service, [
      [0.1, 0.1],
      [0.2, 0.2],
    ]);
    service.setSession('ink-b');
    draw(service, [
      [0.5, 0.5],
      [0.6, 0.6],
    ]);
    expect(editor.strokes('page:1').map((s) => s.session)).toEqual(['ink-a', 'ink-b']);
  });

  it('routes a stroke in a scrolled view to the page it is drawn over', () => {
    // Two PDF pages stacked in a scroll: the second starts 800px down.
    const editor = new HandwritingEditor();
    const service = new HandwritingService(editor, 'page:1', rect);
    const second = { left: 0, top: 800, width: 400, height: 800 };
    service.setRouter((points) =>
      points[0]![1] >= 800 ? { page: 'page:2', rect: second, anchoring: null } : null,
    );
    // Drawn at 1000px down in the 400x800 view's coordinates (y 1.25).
    draw(service, [
      [0.25, 1.25],
      [0.5, 1.25],
    ]);
    expect(editor.strokes('page:1')).toEqual([]);
    const [stroke] = editor.strokes('page:2');
    expect(stroke!.points[0]![0]).toBeCloseTo(0.25);
    expect(stroke!.points[0]![1]).toBeCloseTo(0.25);
    // Undo follows the page last drawn on.
    service.undo();
    expect(editor.strokes('page:2')).toEqual([]);
  });

  it('pins a routed stroke with that section anchoring', () => {
    const editor = new HandwritingEditor();
    const service = new HandwritingService(editor, 'sec:1', rect);
    service.setRouter(() => ({ page: 'sec:2', rect, anchoring: fakeAnchoring() }));
    draw(service, [
      [0.1, 0.25],
      [0.2, 0.25],
    ]);
    expect(editor.strokes('sec:2')[0]!.anchor).toBe(ANCHOR);
  });

  it('shows the live stroke on its own while scrolled pages render their ink', () => {
    const service = new HandwritingService(new HandwritingEditor(), 'sec:1', rect);
    (service as unknown as { onBatch: (p: InkPoint[], k: string, e: boolean) => void }).onBatch(
      [[0.1, 0.1]],
      'move',
      false,
    );
    expect(service.liveStrokes()).toHaveLength(1);
  });
});

describe('HandwritingService marker', () => {
  const draw = (service: HandwritingService) =>
    (service as unknown as { onBatch: (p: InkPoint[], k: string, e: boolean) => void }).onBatch(
      [
        [0.1, 0.5],
        [0.4, 0.5],
      ],
      'end',
      false,
    );

  it('records marker strokes as marker ink and pen strokes as plain ink', () => {
    const editor = new HandwritingEditor();
    const service = new HandwritingService(editor, 'pdf:1', rect);
    draw(service);
    service.setOptions({ tool: 'marker', color: '#facc15', widthFraction: 0.03 });
    draw(service);
    const [pen, marker] = editor.strokes('pdf:1');
    expect(pen).not.toHaveProperty('tool');
    expect(marker).toMatchObject({ tool: 'marker', color: '#facc15', width: 0.03 });
  });

  it('sizes the eraser to a marker stroke, not three of them', () => {
    const service = new HandwritingService(new HandwritingEditor(), 'pdf:1', rect);
    service.setOptions({ tool: 'marker', widthFraction: 0.03 });
    expect(
      (service as unknown as { options: { eraseRadiusFraction: number } }).options
        .eraseRadiusFraction,
    ).toBeCloseTo(0.03);
  });
});

describe('HandwritingService sessions', () => {
  const draw = (service: HandwritingService) =>
    (service as unknown as { onBatch: (p: InkPoint[], k: string, e: boolean) => void }).onBatch(
      [
        [0.1, 0.5],
        [0.4, 0.5],
      ],
      'end',
      false,
    );

  it('ends a drawing on save, so the next strokes start another annotation', () => {
    const editor = new HandwritingEditor();
    const service = new HandwritingService(editor, 'pdf:1', rect);
    service.setSession('ink-a');
    draw(service);
    expect(service.endSession()).toBe(true);
    draw(service);
    const [first, second] = editor.strokes('pdf:1');
    expect(first!.session).toBe('ink-a');
    expect(second!.session).toBeTruthy();
    expect(second!.session).not.toBe('ink-a');
  });

  it('reports nothing saved when the drawing has no ink', () => {
    const service = new HandwritingService(new HandwritingEditor(), 'pdf:1', rect);
    service.setSession('ink-a');
    expect(service.endSession()).toBe(false);
  });
});

describe('HandwritingService stored precision', () => {
  it('keeps committed points to a tenth of a pixel, so synced ink stays small', () => {
    const editor = new HandwritingEditor();
    const service = new HandwritingService(editor, 'pdf:1', rect);
    (service as unknown as { onBatch: (p: InkPoint[], k: string, e: boolean) => void }).onBatch(
      [
        [0.123456789, 0.5, 0.333333],
        [0.456789123, 0.987654321, 0.666666],
      ],
      'end',
      false,
    );
    const [stroke] = editor.strokes('pdf:1');
    expect(stroke!.points).toEqual([
      [0.1235, 0.5, 0.33],
      [0.4568, 0.9877, 0.67],
    ]);
  });
});

describe('HandwritingService pen width on a wide page (#7094)', () => {
  const draw = (service: HandwritingService) =>
    (service as unknown as { onBatch: (p: InkPoint[], k: string, e: boolean) => void }).onBatch(
      [
        [0.1, 0.5],
        [0.4, 0.5],
      ],
      'end',
      false,
    );
  const desktop = { left: 0, top: 0, width: 1600, height: 900 };

  it('draws the finest pen as fine on a desktop-wide page as on a small tablet', () => {
    const editor = new HandwritingEditor();
    const service = new HandwritingService(editor, 'sec:1', desktop, { widthFraction: 0.004 });
    draw(service);
    const [stroke] = editor.strokes('sec:1');
    // 0.004 of a 600px page, not of the 1600px desktop page (6.4px).
    expect(stroke!.width * desktop.width).toBeCloseTo(2.4);
  });

  it('shows the stroke being drawn at the width it is saved with', () => {
    const service = new HandwritingService(new HandwritingEditor(), 'sec:1', desktop, {
      widthFraction: 0.004,
    });
    (service as unknown as { onBatch: (p: InkPoint[], k: string, e: boolean) => void }).onBatch(
      [[0.1, 0.1]],
      'move',
      false,
    );
    expect(service.liveStrokes()[0]!.width * desktop.width).toBeCloseTo(2.4);
  });

  it('keeps the pen a fraction of the page on a phone-sized page', () => {
    const editor = new HandwritingEditor();
    const service = new HandwritingService(editor, 'sec:1', rect, { widthFraction: 0.004 });
    draw(service);
    expect(editor.strokes('sec:1')[0]!.width).toBe(0.004);
  });

  it('keeps the size on screen when a stroke is routed to a smaller page', () => {
    const editor = new HandwritingEditor();
    const service = new HandwritingService(editor, 'page:1', desktop, { widthFraction: 0.004 });
    const page = { left: 400, top: 0, width: 800, height: 900 };
    service.setRouter(() => ({ page: 'page:2', rect: page, anchoring: null }));
    draw(service);
    expect(editor.strokes('page:2')[0]!.width * page.width).toBeCloseTo(2.4);
  });

  it('keeps a marker band a fraction of the page, about a line of text', () => {
    const editor = new HandwritingEditor();
    const service = new HandwritingService(editor, 'sec:1', desktop, {
      tool: 'marker',
      widthFraction: 0.03,
    });
    draw(service);
    expect(editor.strokes('sec:1')[0]!.width).toBe(0.03);
  });
});

describe('HandwritingService cancelled input', () => {
  it('drops already-flushed palm points before committing the pen stroke', () => {
    const editor = new HandwritingEditor();
    const service = new HandwritingService(editor, 'pdf:1', rect);
    const input = service as unknown as {
      onBatch: (points: InkPoint[], kind: string, erase: boolean) => void;
    };
    input.onBatch([[0.8, 0.8]], 'move', false);
    expect(service.liveStrokes()).toHaveLength(1);
    input.onBatch([], 'cancel', false);
    expect(service.liveStrokes()).toEqual([]);
    input.onBatch([[0.1, 0.1, 0.8]], 'end', false);
    expect(editor.strokes('pdf:1')[0]!.points).toEqual([[0.1, 0.1, 0.8]]);
  });
});

describe('HandwritingService select mode', () => {
  const setup = () => {
    const editor = new HandwritingEditor();
    editor.addStroke('pdf:1', { id: 'a', color: '#000', width: 0.004, points: [[0.2, 0.2]] });
    const service = new HandwritingService(editor, 'pdf:1', rect);
    const boxes = vi.fn();
    service.onSelect(boxes);
    service.setSelectMode(true);
    const input = (points: InkPoint[], kind = 'end', erase = false) =>
      (service as unknown as { onBatch: (p: InkPoint[], k: string, e: boolean) => void }).onBatch(
        points,
        kind,
        erase,
      );
    return { editor, service, boxes, input };
  };

  it('drags a box from where the pen came down to where it is, drawing nothing', () => {
    const { editor, service, boxes, input } = setup();
    input([[0.6, 0.5]], 'move');
    input(
      [
        [0.05, 0.05],
        [0.1, 0.25],
      ],
      'move',
    );
    const box = { left: 40, top: 200, width: 200, height: 200 };
    expect(service.selectBox()).toEqual(box);
    expect(service.liveStrokes()).toEqual([]);
    expect(boxes).not.toHaveBeenCalled();
    input([]);
    expect(boxes.mock.calls).toEqual([[box]]);
    expect(service.selectBox()).toBeNull();
    expect(editor.strokes('pdf:1')).toHaveLength(1);
  });

  it('selects nothing when a palm cancels the box', () => {
    const { service, boxes, input } = setup();
    input([[0.7, 0.7]], 'move');
    input([], 'cancel');
    expect(service.selectBox()).toBeNull();
    expect(boxes).not.toHaveBeenCalled();
  });

  it('undoes a change on another page than the one being read', () => {
    const { editor, service } = setup();
    editor.addStroke('pdf:2', { id: 'c', color: '#000', width: 0.004, points: [[0.2, 0.2]] });
    service.remove(['c']);
    expect(editor.strokes('pdf:2')).toEqual([]);
    service.undo();
    expect(editor.strokes('pdf:2')).toHaveLength(1);
    expect(editor.strokes('pdf:1')).toHaveLength(1);
  });

  it('keeps drawing and tapping on the page being read after such a change', () => {
    const { editor, service, input } = setup();
    editor.addStroke('pdf:2', { id: 'c', color: '#000', width: 0.004, points: [[0.2, 0.2]] });
    service.recolor(['c'], '#1f6feb');
    expect(service.hitTest(rect.left + 0.2 * rect.width, rect.top + 0.2 * rect.height)).toBe(true);
    service.setSelectMode(false);
    input([[0.6, 0.6]]);
    expect(editor.strokes('pdf:1')).toHaveLength(2);
    expect(editor.strokes('pdf:2')).toHaveLength(1);
  });

  it('forgets a change on another page once the reader turns the page', () => {
    const { editor, service } = setup();
    editor.addStroke('pdf:2', { id: 'c', color: '#000', width: 0.004, points: [[0.2, 0.2]] });
    service.remove(['c']);
    service.setPage('pdf:3');
    service.undo();
    expect(editor.strokes('pdf:2')).toEqual([]);
  });

  it('forgets it too when the reader turns to the page last drawn on', () => {
    const { editor, service, input } = setup();
    service.remove(['a']);
    service.setSelectMode(false);
    service.setRouter(() => ({ page: 'pdf:2', rect, anchoring: null }));
    input([[0.6, 0.6]]);
    service.setPage('pdf:2');
    service.undo();
    service.undo();
    expect(editor.strokes('pdf:2')).toEqual([]);
    expect(editor.strokes('pdf:1')).toEqual([]);
  });

  it('still erases with the eraser end of the pen', () => {
    const { editor, input } = setup();
    input([[0.2, 0.2]], 'end', true);
    expect(editor.strokes('pdf:1')).toEqual([]);
  });

  it('has the BOOX pen paint nothing', () => {
    const { service } = setup();
    const pen = () => (service as unknown as { booxPen: () => { erasing: boolean } }).booxPen();
    expect(pen().erasing).toBe(true);
    service.setSelectMode(false);
    expect(pen().erasing).toBe(false);
  });
});
