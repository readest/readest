import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import {
  HandwritingActions,
  HandwritingTools,
  insideDrawingBars,
} from '@/app/reader/components/handwriting/HandwritingBars';
import HandwritingSelection from '@/app/reader/components/handwriting/HandwritingSelection';
import { MARKER_COLORS } from '@/services/handwriting/model';

await import('@/styles/globals.css');

const h = vi.hoisted(() => ({ isEink: false }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/hooks/useResponsiveSize', () => ({ useResponsiveSize: (size: number) => size }));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({ settings: { globalViewSettings: { isEink: h.isEink } } }),
}));

const root = document.documentElement;
afterEach(() => {
  cleanup();
  root.removeAttribute('data-eink');
  root.removeAttribute('dir');
});

const noop = () => {};
const rectOf = (el: Element) => el.getBoundingClientRect();

const NO_INSETS = { top: 0, right: 0, bottom: 0, left: 0 };

type Screen = { width: number; height: number };
const toolProps = (cell: Screen, insets = NO_INSETS) => ({
  cell,
  insets,
  tool: 'pen' as const,
  onSelectTool: noop,
  erasing: false,
  onToggleErase: noop,
  selecting: false,
  onToggleSelect: noop,
  penColor: '#1a1a1a',
  penWidth: 0.006,
  onSelectColor: noop,
  onSelectWidth: noop,
  onPlace: noop,
  onLayoutChange: noop,
});
const showBars = (cell: Screen, on: object = {}, insets = NO_INSETS) => {
  render(
    <div style={{ position: 'fixed', inset: 0 }}>
      <HandwritingTools {...toolProps(cell, insets)} {...on} />
      <HandwritingActions
        insets={insets}
        canUndo
        canRedo
        onUndo={noop}
        onRedo={noop}
        turnsBySwipe={false}
        rtl={false}
        onTurnLeft={noop}
        onTurnRight={noop}
        onDone={noop}
        onLayoutChange={noop}
      />
    </div>,
  );
  return screen.getAllByRole('button').map((button) => {
    const { left, top, right, bottom } = rectOf(button);
    return { name: button.getAttribute('aria-label'), left, top, right, bottom };
  });
};

describe('drawing bars on every screen', () => {
  const screens: [string, Screen][] = [
    ['the smaller side of a split tablet', { width: 164, height: 1180 }],
    ['the smaller side of a split window', { width: 200, height: 700 }],
    ['the smallest phone', { width: 320, height: 568 }],
    ['a phone', { width: 390, height: 844 }],
    ['a phone in landscape', { width: 740, height: 360 }],
    ['a tablet', { width: 820, height: 1180 }],
    ['a desktop window', { width: 1280, height: 720 }],
  ];
  for (const [name, cell] of screens) {
    it.each(['ltr', 'rtl'])(`keep every button on ${name} and apart, %s`, async (direction) => {
      await page.viewport(cell.width, cell.height);
      root.setAttribute('dir', direction);
      const buttons = showBars(cell);
      for (const b of buttons) {
        expect(b.left, `${b.name}`).toBeGreaterThanOrEqual(0);
        expect(b.top, `${b.name}`).toBeGreaterThanOrEqual(0);
        expect(b.right, `${b.name}`).toBeLessThanOrEqual(cell.width);
        expect(b.bottom, `${b.name}`).toBeLessThanOrEqual(cell.height);
      }
      const overlaps = buttons.flatMap((a, i) =>
        buttons
          .slice(i + 1)
          .filter(
            (b) =>
              a.left < b.right - 0.5 &&
              b.left < a.right - 0.5 &&
              a.top < b.bottom - 0.5 &&
              b.top < a.bottom - 0.5,
          )
          .map((b) => `${a.name} / ${b.name}`),
      );
      expect(overlaps).toEqual([]);
    });
  }

  it('stand the tools at the start of the line, clear of the notch', async () => {
    const cell = { width: 844, height: 390 };
    await page.viewport(cell.width, cell.height);
    const pen = () => showBars(cell, {}, { ...NO_INSETS, left: 47 }).find((b) => b.name === 'Pen')!;
    expect(pen().left).toBeGreaterThanOrEqual(47);
    cleanup();
    root.setAttribute('dir', 'rtl');
    expect(pen().right).toBeGreaterThan(cell.width / 2);
  });

  it.each([
    ['ltr', { left: 47 }],
    ['ltr', { right: 47 }],
    ['rtl', { left: 47 }],
    ['rtl', { right: 47 }],
  ])('lie clear of the notch beside a split book, %s %o', async (direction, notch) => {
    root.setAttribute('dir', direction);
    const insets = { ...NO_INSETS, ...notch };
    for (const width of [260, 200, 164]) {
      const cell = { width, height: 390 };
      await page.viewport(cell.width, cell.height);
      const buttons = showBars(cell, {}, insets);
      fireEvent.click(screen.getByRole('button', { name: 'Pen' }));
      const options = rectOf(screen.getByRole('slider').closest('[data-ink-exclude]')!);
      for (const b of [...buttons, { name: 'options', left: options.left, right: options.right }]) {
        expect(b.left, `${b.name} at ${width}`).toBeGreaterThanOrEqual(insets.left);
        expect(b.right, `${b.name} at ${width}`).toBeLessThanOrEqual(width - insets.right);
      }
      // What goes beside the ink stays off both bars, however many rows they take.
      const inside = insideDrawingBars(cell, insets);
      const bars = ['Pen', 'Undo'].map((name) =>
        rectOf(screen.getByRole('button', { name }).closest('[data-ink-exclude]')!),
      );
      expect(bars[0]!.top, `${width}`).toBeGreaterThanOrEqual(cell.height - inside.bottom - 1);
      expect(bars[1]!.bottom, `${width}`).toBeLessThanOrEqual(inside.top + 1);
      cleanup();
    }
  });

  it.each(['ltr', 'rtl'])('keep the options on screen, %s', async (direction) => {
    root.setAttribute('dir', direction);
    for (const [, cell] of screens) {
      await page.viewport(cell.width, cell.height);
      showBars(cell);
      fireEvent.click(screen.getByRole('button', { name: 'Pen' }));
      const options = rectOf(screen.getByRole('slider').closest('[data-ink-exclude]')!);
      expect(options.left, `${cell.width}`).toBeGreaterThanOrEqual(0);
      expect(options.top, `${cell.width}`).toBeGreaterThanOrEqual(0);
      expect(options.right, `${cell.width}`).toBeLessThanOrEqual(cell.width);
      expect(options.bottom, `${cell.width}`).toBeLessThanOrEqual(cell.height);
      cleanup();
    }
  });

  it.each(['ltr', 'rtl'])("keep the marker's options on screen, %s", async (direction) => {
    root.setAttribute('dir', direction);
    for (const [name, cell] of screens) {
      await page.viewport(cell.width, cell.height);
      showBars(cell, { tool: 'marker', penWidth: 0.02 });
      fireEvent.click(screen.getByRole('button', { name: 'Marker' }));
      const slider = screen.getByRole('slider');
      const options = rectOf(slider.closest('[data-ink-exclude]')!);
      expect(options.left, name).toBeGreaterThanOrEqual(0);
      expect(options.top, name).toBeGreaterThanOrEqual(0);
      expect(options.right, name).toBeLessThanOrEqual(cell.width);
      expect(options.bottom, name).toBeLessThanOrEqual(cell.height);
      // The steps stand beside the slider wherever a phone's width allows it.
      if (cell.width >= 320) {
        const middles = ['Decrease', 'Increase']
          .map((step) => screen.getByRole('button', { name: step }))
          .concat(slider)
          .map((el) => Math.round((rectOf(el).top + rectOf(el).bottom) / 2));
        expect(new Set(middles).size, name).toBe(1);
      }
      cleanup();
    }
  });

  it.each([
    [false, 'ltr'],
    [true, 'ltr'],
    [true, 'rtl'],
  ])('keep every button in place as tools turn on, e-ink %s, %s', async (eink, direction) => {
    const cell = { width: 674, height: 896 };
    await page.viewport(cell.width, cell.height);
    h.isEink = eink;
    root.setAttribute('data-eink', String(eink));
    root.setAttribute('dir', direction);
    const placed = (on: object) => {
      const buttons = showBars(cell, on);
      cleanup();
      return buttons;
    };
    const drawing = placed({});
    expect(placed({ selecting: true })).toEqual(drawing);
    expect(placed({ erasing: true })).toEqual(drawing);
  });

  it('are outlined on e-ink, with no shadow', async () => {
    root.setAttribute('data-eink', 'true');
    showBars({ width: 820, height: 1180 });
    for (const name of ['Pen', 'Undo']) {
      const bar = screen.getByRole('button', { name }).closest('[data-ink-exclude]')!;
      expect(getComputedStyle(bar).borderTopWidth, name).toBe('1px');
      expect(getComputedStyle(bar).boxShadow, name).toMatch(/^none$|rgba\(0, 0, 0, 0\)/);
    }
  });
});

describe('drawing tools that were moved', () => {
  type Place = { x: number; y: number };
  const toolbar = () => rectOf(screen.getByRole('toolbar'));
  const grip = () => screen.getByRole('button', { name: 'Drag to move' });
  const at = (cell: Screen, place: Place) => ({
    places: cell.width >= 600 ? { upright: place } : { flat: place },
  });
  /** Drags the grip by this much, and lets go. */
  const drag = (dx: number, dy: number, up = 'pointerUp' as 'pointerUp' | 'pointerCancel') => {
    const { left, top } = rectOf(grip());
    const to = (x: number, y: number) => ({ pointerId: 1, clientX: x, clientY: y, button: 0 });
    grip().setPointerCapture = noop;
    fireEvent.pointerDown(grip(), to(left + 5, top + 5));
    fireEvent.pointerMove(grip(), to(left + 5 + dx, top + 5 + dy));
    const dragged = toolbar();
    fireEvent[up](grip(), to(left + 5 + dx, top + 5 + dy));
    return dragged;
  };
  const TABLET = { width: 820, height: 1180 };
  const PHONE = { width: 390, height: 844 };

  it.each([
    ['tablet', TABLET, 'upright'],
    ['phone', PHONE, 'flat'],
  ] as const)('go where the grip is dragged on a %s, and stay there', async (_name, cell, key) => {
    await page.viewport(cell.width, cell.height);
    const onPlace = vi.fn();
    showBars(cell, { onPlace });
    const before = toolbar();
    const dx = key === 'upright' ? 300 : 30;
    const dragged = drag(dx, -200);
    expect(dragged.left - before.left).toBeCloseTo(dx, 0);
    expect(dragged.top - before.top).toBeCloseTo(-200, 0);
    expect(onPlace).toHaveBeenCalledTimes(1);
    const places = onPlace.mock.calls[0]![0];
    expect(Object.keys(places)).toEqual([key]);
    cleanup();
    showBars(cell, { places });
    expect(toolbar().left).toBeCloseTo(dragged.left, 0);
    expect(toolbar().top).toBeCloseTo(dragged.top, 0);
  });

  it('keep the place of the other layout', async () => {
    await page.viewport(PHONE.width, PHONE.height);
    const onPlace = vi.fn();
    const upright = { x: 1, y: 0.25 };
    showBars(PHONE, { places: { upright }, onPlace });
    drag(0, -100);
    expect(onPlace.mock.calls[0]![0]).toMatchObject({ upright, flat: { x: expect.any(Number) } });
  });

  it('stop at the edges, clear of the insets and of Done', async () => {
    const portrait = { top: 30, right: 0, bottom: 40, left: 0 };
    const landscape = { top: 0, right: 47, bottom: 21, left: 47 };
    for (const cell of [TABLET, PHONE, { width: 740, height: 360 }]) {
      const insets = cell.width > cell.height ? landscape : portrait;
      await page.viewport(cell.width, cell.height);
      for (const [dx, dy] of [
        [-2000, -2000],
        [2000, -2000],
        [-2000, 2000],
        [2000, 2000],
      ] as const) {
        showBars(cell, {}, insets);
        const bar = drag(dx, dy);
        const actions = rectOf(
          screen.getByRole('button', { name: 'Undo' }).closest('[data-ink-exclude]')!,
        );
        const name = `${cell.width}: ${dx}, ${dy}`;
        expect(bar.left, name).toBeGreaterThanOrEqual(insets.left);
        expect(bar.right, name).toBeLessThanOrEqual(cell.width - insets.right);
        expect(bar.top, name).toBeGreaterThanOrEqual(actions.bottom);
        expect(bar.bottom, name).toBeLessThanOrEqual(cell.height - insets.bottom);
        cleanup();
      }
    }
  });

  it('stay on the page when it turns, in the same corner', async () => {
    for (const cell of [TABLET, { width: 1180, height: 820 }]) {
      await page.viewport(cell.width, cell.height);
      showBars(cell, at(cell, { x: 1, y: 1 }));
      expect(toolbar().right).toBeCloseTo(cell.width - 8, 0);
      expect(toolbar().bottom).toBeCloseTo(cell.height - 8, 0);
      cleanup();
    }
  });

  it('stay on the page in a window too low for them', async () => {
    const cell = { width: 740, height: 300 };
    await page.viewport(cell.width, cell.height);
    for (const y of [0, 0.5, 1]) {
      showBars(cell, at(cell, { x: 0, y }));
      expect(toolbar().top, `${y}`).toBeGreaterThanOrEqual(0);
      expect(toolbar().bottom, `${y}`).toBeCloseTo(cell.height - 8, 0);
      cleanup();
    }
  });

  it.each(['ltr', 'rtl'])('open their options on the page, off both bars, %s', async (dir) => {
    root.setAttribute('dir', dir);
    for (const cell of [TABLET, PHONE, { width: 600, height: 520 }, { width: 320, height: 568 }]) {
      await page.viewport(cell.width, cell.height);
      for (const x of [0, 0.5, 1]) {
        for (const y of [0, 0.5, 1]) {
          showBars(cell, at(cell, { x, y }));
          fireEvent.click(screen.getByRole('button', { name: 'Pen' }));
          const options = rectOf(
            screen.getByRole('slider').closest('[data-ink-exclude]:not([role])')!,
          );
          const bar = toolbar();
          const actions = rectOf(
            screen.getByRole('button', { name: 'Undo' }).closest('[data-ink-exclude]')!,
          );
          const name = `${cell.width}: ${x}, ${y}`;
          expect(options.left, name).toBeGreaterThanOrEqual(0);
          expect(options.right, name).toBeLessThanOrEqual(cell.width);
          expect(options.top, name).toBeGreaterThanOrEqual(0);
          expect(options.bottom, name).toBeLessThanOrEqual(cell.height);
          for (const other of [bar, actions]) {
            const apart =
              options.left >= other.right - 1 ||
              options.right <= other.left + 1 ||
              options.top >= other.bottom - 1 ||
              options.bottom <= other.top + 1;
            expect(apart, name).toBe(true);
          }
          cleanup();
        }
      }
    }
  });

  it('tell the pen where they are once let go, not at each step', async () => {
    await page.viewport(TABLET.width, TABLET.height);
    const onLayoutChange = vi.fn();
    const Moved = () => {
      const [places, onPlace] = useState({});
      return (
        <div style={{ position: 'fixed', inset: 0 }}>
          <HandwritingTools {...toolProps(TABLET)} {...{ places, onPlace, onLayoutChange }} />
        </div>
      );
    };
    render(<Moved />);
    const seen: number[] = [];
    onLayoutChange.mockReset().mockImplementation(() => seen.push(toolbar().left));
    const { left, top } = rectOf(grip());
    const to = (x: number) => ({ pointerId: 1, clientX: left + x, clientY: top });
    grip().setPointerCapture = noop;
    fireEvent.pointerDown(grip(), to(0));
    for (const x of [50, 100, 200]) {
      fireEvent.pointerMove(grip(), to(x));
      expect(seen).toEqual([]);
    }
    const dragged = toolbar();
    fireEvent.pointerUp(grip(), to(200));
    expect(seen).toEqual([dragged.left]);
  });

  it('put the options away when they are moved', async () => {
    await page.viewport(TABLET.width, TABLET.height);
    showBars(TABLET);
    fireEvent.click(screen.getByRole('button', { name: 'Pen' }));
    drag(200, 50);
    expect(screen.queryByRole('slider')).toBeNull();
  });

  it('move with one pointer, and keep their place when it is taken away', async () => {
    await page.viewport(TABLET.width, TABLET.height);
    const onPlace = vi.fn();
    showBars(TABLET, { onPlace });
    const { left } = toolbar();
    grip().setPointerCapture = noop;
    fireEvent.pointerDown(grip(), { pointerId: 1, clientX: 20, clientY: 400 });
    fireEvent.pointerDown(grip(), { pointerId: 2, clientX: 25, clientY: 405 });
    fireEvent.pointerMove(grip(), { pointerId: 2, clientX: 400, clientY: 400 });
    expect(toolbar().left).toBeCloseTo(left, 0);
    fireEvent.pointerMove(grip(), { pointerId: 1, clientX: 120, clientY: 400 });
    const moved = toolbar().left;
    expect(moved).toBeCloseTo(left + 100, 0);
    fireEvent.pointerCancel(grip(), { pointerId: 1, clientX: 0, clientY: 0 });
    expect(onPlace).toHaveBeenCalledTimes(1);
    const places = onPlace.mock.calls[0]![0];
    cleanup();
    showBars(TABLET, { places });
    expect(toolbar().left).toBeCloseTo(moved, 0);
  });

  it('go all the way in a flick that ends before it is drawn', async () => {
    await page.viewport(TABLET.width, TABLET.height);
    const onPlace = vi.fn();
    showBars(TABLET, { onPlace });
    act(() => void drag(2000, 0));
    expect(onPlace.mock.calls[0]?.[0].upright.x).toBe(1);
  });

  it('move by the arrow keys', async () => {
    await page.viewport(TABLET.width, TABLET.height);
    const onPlace = vi.fn();
    showBars(TABLET, { places: { upright: { x: 0.5, y: 0.5 } }, onPlace });
    fireEvent.keyDown(grip(), { key: 'ArrowRight' });
    expect(onPlace.mock.calls[0]![0].upright.x).toBeGreaterThan(0.5);
    expect(onPlace.mock.calls[0]![0].upright.y).toBeCloseTo(0.5, 2);
  });
});

describe('bar beside selected ink', () => {
  const cell = { left: 0, top: 0, width: 390, height: 700 };
  const insets = { top: 44, right: 0, bottom: 34, left: 0 };
  // The tools' bar and its gap over the bottom inset.
  const barTop = cell.height - insets.bottom - 56;
  const show = async (rect: typeof cell, eink = false, gridInsets = insets, cellRect = cell) => {
    await page.viewport(cell.width, cell.height);
    h.isEink = eink;
    root.setAttribute('data-eink', String(eink));
    render(
      <HandwritingSelection
        cellRect={cellRect}
        gridInsets={gridInsets}
        box={null}
        selection={{ ids: ['a'], rect, marker: false }}
        noteWidth={null}
        onSetNoteWidth={noop}
        onSelectColor={noop}
        onDelete={noop}
        onLayoutChange={noop}
      />,
    );
    const button = screen.getByRole('button', { name: 'Delete' });
    return rectOf(button.closest('[data-ink-exclude]')!);
  };

  it('sits over the ink', async () => {
    const bar = await show({ left: 150, top: 300, width: 100, height: 60 });
    expect(bar.bottom).toBeLessThanOrEqual(300);
    expect(bar.bottom).toBeGreaterThan(280);
    expect(Math.abs(bar.left + bar.width / 2 - 200)).toBeLessThanOrEqual(1);
  });

  it('goes under ink at the top, clear of the notch', async () => {
    const bar = await show({ left: 0, top: 50, width: 40, height: 60 });
    expect(bar.top).toBeGreaterThanOrEqual(110);
    expect(bar.left).toBeGreaterThanOrEqual(0);
  });

  // Android's navigation buttons, or the notch of a phone in landscape.
  it.each(['left', 'right'] as const)('stays clear of what covers the %s side', async (side) => {
    const ink = { left: side === 'left' ? 0 : 350, top: 300, width: 40, height: 60 };
    const bar = await show(ink, false, { ...insets, [side]: 48 });
    expect(bar.left).toBeGreaterThanOrEqual(side === 'left' ? 48 : 0);
    expect(bar.right).toBeLessThanOrEqual(cell.width - (side === 'right' ? 48 : 0));
  });

  it('wraps where a split leaves a book narrower than it', async () => {
    const rows = () =>
      new Set(screen.getAllByRole('button').map((button) => rectOf(button).top)).size;
    // The least share of a 1000px wide window, with ink at its right edge.
    const ink = { left: 150, top: 300, width: 40, height: 60 };
    const bar = await show(ink, false, insets, { ...cell, width: 200 });
    expect(bar.left).toBeGreaterThanOrEqual(8);
    expect(bar.right).toBeLessThanOrEqual(200 - 8);
    expect(bar.bottom).toBeLessThanOrEqual(ink.top);
    expect(rows()).toBe(2);
    for (const button of screen.getAllByRole('button').map(rectOf)) {
      expect(button.left).toBeGreaterThanOrEqual(bar.left);
      expect(button.right).toBeLessThanOrEqual(bar.right);
      expect(button.width).toBe(32);
    }
    cleanup();
    await show({ ...ink, left: 340 });
    expect(rows()).toBe(1);
  });

  it('stays clear of the notch when most of the ink is scrolled off the top', async () => {
    const bar = await show({ left: 0, top: -100, width: 40, height: 110 });
    expect(bar.top).toBeGreaterThanOrEqual(insets.top);
  });

  it('stays off the tools when most of the ink is scrolled off the bottom', async () => {
    const bar = await show({ left: 0, top: 690, width: 40, height: 110 });
    expect(bar.bottom).toBeLessThanOrEqual(barTop);
  });

  it('gives each color and Delete at least 32px to tap', async () => {
    await show({ left: 150, top: 300, width: 100, height: 60 });
    const sizes = screen.getAllByRole('button').map(rectOf);
    expect(sizes).toHaveLength(6);
    expect(Math.min(...sizes.flatMap(({ width, height }) => [width, height]))).toBe(32);
  });

  it('stays on screen and off the tools when the ink fills the page', async () => {
    const bar = await show({ left: -10, top: 0, width: 420, height: 700 });
    expect(bar.top).toBeGreaterThanOrEqual(insets.top);
    expect(bar.bottom).toBeLessThanOrEqual(barTop);
    expect(bar.right).toBeLessThanOrEqual(cell.width);
  });

  it('offers Delete alone on black and white e-ink, inside a border', async () => {
    const bar = await show({ left: 150, top: 300, width: 100, height: 60 }, true);
    expect(screen.queryAllByRole('button', { name: 'Ink Color' })).toHaveLength(0);
    expect(bar.width).toBeGreaterThan(32);
    const el = screen.getByRole('button', { name: 'Delete' }).closest('[data-ink-exclude]')!;
    expect(getComputedStyle(el).borderTopWidth).toBe('1px');
    expect(getComputedStyle(el).boxShadow).toMatch(/^none$|rgba\(0, 0, 0, 0\)/);
  });

  it('offers marker ink the marker colors, and reports a pick', () => {
    const onSelectColor = vi.fn();
    h.isEink = false;
    render(
      <HandwritingSelection
        cellRect={cell}
        gridInsets={insets}
        box={null}
        selection={{
          ids: ['a'],
          rect: { left: 150, top: 300, width: 100, height: 60 },
          marker: true,
          color: MARKER_COLORS[0],
        }}
        noteWidth={null}
        onSetNoteWidth={noop}
        onSelectColor={onSelectColor}
        onDelete={noop}
        onLayoutChange={noop}
      />,
    );
    const swatches = screen.getAllByRole('button', { name: 'Ink Color' });
    expect(swatches.map((el) => el.getAttribute('aria-pressed') === 'true').indexOf(true)).toBe(0);
    fireEvent.click(swatches[1]!);
    expect(onSelectColor).toHaveBeenCalledWith(MARKER_COLORS[1]);
  });

  it('lets the ink show through in an engine without color-mix()', async () => {
    const drop = (rules: CSSRuleList, parent: { deleteRule(index: number): void }) => {
      for (let i = rules.length - 1; i >= 0; i--) {
        const rule = rules[i]!;
        if (rule instanceof CSSSupportsRule && rule.conditionText.includes('color-mix')) {
          parent.deleteRule(i);
        } else if ('cssRules' in rule) {
          drop(rule.cssRules as CSSRuleList, rule as CSSGroupingRule);
        }
      }
    };
    for (const sheet of document.styleSheets) drop(sheet.cssRules, sheet);

    const box = { left: 100, top: 200, width: 120, height: 80 };
    const { container } = render(
      <HandwritingSelection
        cellRect={cell}
        gridInsets={insets}
        box={box}
        selection={null}
        noteWidth={null}
        onSetNoteWidth={noop}
        onSelectColor={noop}
        onDelete={noop}
        onLayoutChange={noop}
      />,
    );
    const outline = container.firstElementChild!;
    expect(rectOf(outline)).toMatchObject(box);
    const painted = [outline, ...outline.querySelectorAll('*')].map(
      (el) => [getComputedStyle(el).backgroundColor, getComputedStyle(el).opacity] as const,
    );
    const solid = painted.filter(
      ([color, opacity]) => color !== 'rgba(0, 0, 0, 0)' && +opacity > 0.2,
    );
    expect(solid).toEqual([]);
    expect(painted.some(([color]) => color !== 'rgba(0, 0, 0, 0)')).toBe(true);
  });
});

describe('the width handle of a margin note', () => {
  const rect = { left: 200, top: 300, width: 100, height: 60 };
  const show = async (side: 'L' | 'R', at = rect) => {
    await page.viewport(390, 700);
    const onSetNoteWidth = vi.fn();
    const onLayoutChange = vi.fn();
    const selection = (rect: typeof at | null, id = 'a') => (
      <HandwritingSelection
        cellRect={{ left: 0, top: 0, width: 390, height: 700 }}
        gridInsets={NO_INSETS}
        box={null}
        selection={rect && { ids: [id], rect, marker: false }}
        noteWidth={rect && { side, value: 100, min: 60, max: 180 }}
        onSetNoteWidth={onSetNoteWidth}
        onSelectColor={noop}
        onDelete={noop}
        onLayoutChange={onLayoutChange}
      />
    );
    const { rerender } = render(selection(at));
    // No pointer is down for the made-up events.
    const gripOf = () => {
      const grip = screen.getByRole('slider', { name: 'Note Width' });

      grip.setPointerCapture = noop;
      return grip;
    };
    const move = (rect: typeof at | null, id?: string) => rerender(selection(rect, id));
    return { grip: gripOf(), gripOf, onSetNoteWidth, onLayoutChange, move };
  };
  const pointer = { pointerId: 1, clientY: 330 };

  it.each([
    ['R', 1],
    ['L', -1],
  ] as const)('is at the outer side of a note at the %s, and widens it outward', async (side, out) => {
    const { grip, onSetNoteWidth } = await show(side);
    const box = rectOf(grip);
    if (side === 'R') expect(box.left).toBeGreaterThanOrEqual(rect.left + rect.width);
    else expect(box.right).toBeLessThanOrEqual(rect.left);
    expect(box.height, 'enough to grab').toBeGreaterThanOrEqual(44);
    expect(box.width, 'enough to grab').toBeGreaterThanOrEqual(32);
    fireEvent.pointerDown(grip, { ...pointer, clientX: 300 });
    fireEvent.pointerMove(grip, { ...pointer, clientX: 300 + 20 * out });
    expect(onSetNoteWidth).toHaveBeenLastCalledWith(120, false);
    fireEvent.pointerUp(grip, { ...pointer, clientX: 300 + 30 * out });
    expect(onSetNoteWidth).toHaveBeenLastCalledWith(130, true);
    fireEvent.pointerMove(grip, { ...pointer, clientX: 300 });
    expect(onSetNoteWidth, 'after it is let go').toHaveBeenCalledTimes(2);
  });

  it.each([
    ['R', { ...rect, left: 200, width: 185 }],
    ['L', { ...rect, left: 5, width: 100 }],
  ] as const)('stays on the page beside a note near its edge, %s', async (side, at) => {
    const box = rectOf((await show(side, at)).grip);
    expect(box.left).toBeGreaterThanOrEqual(0);
    expect(box.right).toBeLessThanOrEqual(390);
    expect(box.width).toBe(32);
  });

  // The BOOX pen draws natively, but for the areas it was last told of.
  it('says when it moved, though the bar over the note did not', async () => {
    const high = { ...rect, left: 0, width: 60 };
    const { grip, onLayoutChange, move } = await show('R', high);
    const bar = () => rectOf(screen.getByRole('button', { name: 'Delete' }).closest('div')!);
    const [before, barBefore] = [rectOf(grip).left, bar().left];
    onLayoutChange.mockClear();
    move({ ...high, width: 80 });
    expect([rectOf(grip).left - before, bar().left - barBefore]).toEqual([20, 0]);
    expect(onLayoutChange).toHaveBeenCalledTimes(1);
    move({ ...high, width: 80 });
    expect(onLayoutChange, 'only when it moved').toHaveBeenCalledTimes(1);
  });

  it('follows the finger that took it, not a second one', async () => {
    const { grip, onSetNoteWidth } = await show('R');
    fireEvent.pointerDown(grip, { ...pointer, clientX: 304 });
    fireEvent.pointerDown(grip, { ...pointer, pointerId: 2, clientX: 324 });
    fireEvent.pointerMove(grip, { ...pointer, pointerId: 2, clientX: 360 });
    fireEvent.pointerUp(grip, { ...pointer, pointerId: 2, clientX: 360 });
    expect(onSetNoteWidth).not.toHaveBeenCalled();
    fireEvent.pointerUp(grip, { ...pointer, clientX: 304 });
    expect(onSetNoteWidth.mock.calls).toEqual([[100, true]]);
  });

  it('leaves alone a note that is selected during the drag of another', async () => {
    const { grip, onSetNoteWidth, move } = await show('R');
    fireEvent.pointerDown(grip, { ...pointer, clientX: 304 });
    move(rect, 'b');
    fireEvent.pointerMove(grip, { ...pointer, clientX: 330 });
    fireEvent.pointerUp(grip, { ...pointer, clientX: 330 });
    expect(onSetNoteWidth).not.toHaveBeenCalled();
  });

  it('works again after the note went away in a drag', async () => {
    const { grip, gripOf, onSetNoteWidth, move } = await show('R');
    fireEvent.pointerDown(grip, { ...pointer, clientX: 304 });
    move(null);
    move(rect);
    const next = gripOf();
    expect(next).not.toBe(grip);
    fireEvent.pointerDown(next, { ...pointer, pointerId: 2, clientX: 304 });
    fireEvent.pointerUp(next, { ...pointer, pointerId: 2, clientX: 314 });
    expect(onSetNoteWidth.mock.calls).toEqual([[110, true]]);
  });

  it('works from the keyboard, and says how wide the note is', async () => {
    const { grip, onSetNoteWidth } = await show('L');
    expect(['min', 'now', 'max'].map((v) => grip.getAttribute(`aria-value${v}`))).toEqual([
      '60',
      '100',
      '180',
    ]);
    fireEvent.keyDown(grip, { key: 'ArrowLeft' });
    expect(onSetNoteWidth).toHaveBeenLastCalledWith(112, true);
    fireEvent.keyDown(grip, { key: 'ArrowRight' });
    expect(onSetNoteWidth).toHaveBeenLastCalledWith(88, true);
  });

  it('is out of the way of the bar over the note', async () => {
    const { grip } = await show('R');
    const bar = rectOf(
      screen.getByRole('button', { name: 'Delete' }).closest('[data-ink-exclude]')!,
    );
    expect(rectOf(grip).top).toBeGreaterThanOrEqual(bar.bottom);
  });
});
