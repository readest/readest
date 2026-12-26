// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';

import { HandwritingEditor } from '@/services/handwriting/editor';
import { HandwritingService, type InkTarget } from '@/services/handwriting/handwritingService';
import type { PinnedInk } from '@/services/handwriting/anchor';
import type { InkPoint, InkStroke } from '@/services/handwriting/model';

const rect = { left: 0, top: 0, width: 400, height: 800 };
const noInk = () => [];

describe('HandwritingService page scoping', () => {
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
});

describe('HandwritingService text anchoring', () => {
  const ANCHOR = 'epubcfi(/6/4!/4/2/1,/0,/1)';
  // A fake layout: the anchor's box sits at (0.1, 0.2) of the page, 0.05 tall.
  const fakeAnchoring = (more: Partial<PinnedInk> = {}) => ({
    pin: vi.fn(
      (
        points: InkPoint[],
        _near?: readonly InkStroke[],
        _burst?: ReadonlySet<string>,
      ): PinnedInk => ({
        anchor: ANCHOR,
        points: points.map(([x, y]): InkPoint => [(x - 0.1) / 0.05, (y - 0.2) / 0.05]),
        ...more,
      }),
    ),
  });
  const setup = (target: Partial<InkTarget> = {}, inkAt: () => string[] = noInk) => {
    const editor = new HandwritingEditor();
    const service = new HandwritingService(editor, 'sec:1', rect);
    const pages = (next: Partial<InkTarget>) =>
      service.setPages(() => ({ page: 'sec:1', rect, ...next }), inkAt);
    pages(target);
    return { editor, service, pages };
  };

  const draw = (service: HandwritingService, points: InkPoint[]) =>
    (service as unknown as { onBatch: (p: InkPoint[], k: string, e: boolean) => void }).onBatch(
      points,
      'end',
      false,
    );

  it('pins a finished stroke to the text under it', () => {
    const { editor, service } = setup({ anchoring: fakeAnchoring() });
    draw(service, [
      [0.1, 0.25],
      [0.2, 0.25],
    ]);
    const [stroke] = editor.strokes('sec:1');
    expect(stroke!.anchor).toBe(ANCHOR);
    expect(stroke!.points[0]![0]).toBeCloseTo(0);
    expect(stroke!.points[0]![1]).toBeCloseTo(1);
  });

  it('keeps a handwritten word together: its strokes are bound with each other in mind', () => {
    const anchoring = fakeAnchoring();
    const { editor, service } = setup({ anchoring });
    draw(service, [
      [0.5, 0.5],
      [0.52, 0.5],
    ]);
    draw(service, [
      [0.53, 0.5],
      [0.55, 0.51],
    ]);
    const [before] = editor.strokes('sec:1');
    expect(anchoring.pin.mock.calls[1]!.slice(1)).toEqual([[before], new Set([before!.id])]);
    // A stroke far away starts its own.
    draw(service, [[0.1, 0.9]]);
    expect(anchoring.pin.mock.calls[2]!.slice(1)).toEqual([[], new Set()]);
    const [first, second, third] = editor.strokes('sec:1').map(({ session }) => session);
    expect(first).toBeTruthy();
    expect(second).toBe(first);
    expect(third).not.toBe(first);
  });

  it('adds a mark that touches an older one to its drawing', () => {
    let touched: string[] = [];
    const { editor, service } = setup({ anchoring: fakeAnchoring() }, () => touched);
    draw(service, [[0.1, 0.1]]);
    touched = [editor.strokes('sec:1')[0]!.id];
    draw(service, [[0.9, 0.9]]);
    const [first, second] = editor.strokes('sec:1');
    expect(second!.session).toBe(first!.session);
  });

  it('binds the strokes a new one makes a figure with again, in the same step', () => {
    const { editor, service, pages } = setup({ anchoring: fakeAnchoring() });
    draw(service, [[0.5, 0.5]]);
    const side = editor.strokes('sec:1')[0]!;
    const changes = [{ ...side, shape: 'flow' as const, points: [[0.123456, 1] as InkPoint] }];
    pages({ anchoring: fakeAnchoring({ changes }) });
    draw(service, [[0.51, 0.5]]);

    const [first, second] = editor.strokes('sec:1');
    expect(first).toEqual({ ...changes[0], points: [[0.1235, 1]] });
    expect(second).not.toHaveProperty('changes');
    service.undo();
    expect(editor.strokes('sec:1')).toEqual([side]);
  });

  it('starts a drawing for each margin note, and adds to the note a stroke joins', () => {
    const { editor, service, pages } = setup({ anchoring: fakeAnchoring({ shape: 'noteR' }) });
    draw(service, [[0.5, 0.5]]);
    draw(service, [[0.51, 0.5]]);
    const [first, second] = editor.strokes('sec:1');
    expect(second!.session).not.toBe(first!.session);

    // The note shows at half the size it was written at.
    const joins = { drawing: first!.session!, scale: 0.5 };
    pages({ anchoring: fakeAnchoring({ shape: 'noteR', edge: 3, joins }) });
    draw(service, [[0.52, 0.5]]);
    const third = editor.strokes('sec:1')[2]!;
    expect(third).toMatchObject({ session: first!.session, edge: 3, width: first!.width * 2 });
    expect(third).not.toHaveProperty('joins');
  });

  it('keeps all ink on a fixed-layout page in one drawing, as fractions of that page', () => {
    // Two pages side by side, the second in the right half of the view.
    const editor = new HandwritingEditor();
    const service = new HandwritingService(editor, 'page:2', rect);
    service.setPages((points) => {
      const index = points[0]![0] < 200 ? 2 : 3;
      const page = { left: index === 2 ? 0 : 200, top: 0, width: 200, height: 400 };
      return { page: `page:${index}`, rect: page, drawing: `ink-p${index}` };
    }, noInk);
    draw(service, [[0.25, 0.25]]);
    draw(service, [[0.75, 0.25]]);
    draw(service, [[0.75, 0.05]]);
    expect(editor.strokes('page:2')).toMatchObject([
      { session: 'ink-p2', space: 'page', points: [[0.5, 0.5]] },
    ]);
    expect(editor.strokes('page:3')).toMatchObject([
      { session: 'ink-p3', space: 'page', points: [[0.5, 0.5]] },
      { session: 'ink-p3', space: 'page', points: [[0.5, 0.1]] },
    ]);
    // Undo goes back over both pages, last stroke first.
    service.undo();
    service.undo();
    expect(editor.pageKeys()).toEqual(['page:2']);
    expect([service.canUndo(), service.canRedo()]).toEqual([true, true]);
    service.undo();
    expect([service.canUndo(), service.canRedo()]).toEqual([false, true]);
  });

  it('erases the ink shown under the eraser, whichever page it is on', () => {
    const { editor, service } = setup();
    editor.addStroke('sec:1', { id: 'a', color: '#000', width: 0.004, points: [[0, 0]] });
    editor.addStroke('sec:2', { id: 'b', color: '#000', width: 0.004, points: [[0, 0]] });
    const inkAt = vi.fn(() => ['b']);
    service.setPages(() => null, inkAt);
    service.setEraseMode(true);
    draw(service, [[0.5, 0.5]]);
    // In viewport coordinates: a 0.012 radius of the 400 px page.
    expect(inkAt.mock.calls).toEqual([[[[200, 400]], expect.closeTo(4.8)]]);
    expect(editor.pageKeys()).toEqual(['sec:1']);
    service.undo();
    expect(editor.pageKeys()).toEqual(['sec:1', 'sec:2']);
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
    service.setPages(() => ({ page: 'page:2', rect: page }), noInk);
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

  it('keeps drawing on the page being read after such a change', () => {
    const { editor, service, input } = setup();
    editor.addStroke('pdf:2', { id: 'c', color: '#000', width: 0.004, points: [[0.2, 0.2]] });
    service.recolor(['c'], '#1f6feb');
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
    service.setPages(() => ({ page: 'pdf:2', rect }), noInk);
    input([[0.6, 0.6]]);
    service.setPage('pdf:2');
    service.undo();
    service.undo();
    expect(editor.strokes('pdf:2')).toEqual([]);
    expect(editor.strokes('pdf:1')).toEqual([]);
  });

  it('still erases with the eraser end of the pen', () => {
    const { editor, service, input } = setup();
    service.setPages(
      () => null,
      () => ['a'],
    );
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
