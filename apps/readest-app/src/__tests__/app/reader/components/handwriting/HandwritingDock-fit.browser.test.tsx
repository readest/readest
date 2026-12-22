import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { HandwritingDock } from '@/app/reader/components/handwriting/HandwritingBars';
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

describe('drawing dock on a phone', () => {
  for (const width of [320, 360, 390]) {
    for (const direction of ['ltr', 'rtl']) {
      it(`fits every button at ${width}px, ${direction}`, async () => {
        await page.viewport(width, 640);
        root.setAttribute('dir', direction);
        render(
          <HandwritingDock
            erasing={false}
            onToggleErase={noop}
            selecting
            onToggleSelect={noop}
            onUndo={noop}
            onRedo={noop}
            onTurnLeft={noop}
            onTurnRight={noop}
            penColor='#1a1a1a'
            penWidth={0.006}
            onSelectColor={noop}
            onSelectWidth={noop}
            onSave={noop}
            onClose={noop}
            tool='pen'
            onSelectTool={noop}
          />,
        );
        const buttons = screen.getAllByRole('button').map(rectOf);
        expect(buttons).toHaveLength(10);
        expect(Math.min(...buttons.map(({ left }) => left))).toBeGreaterThanOrEqual(0);
        expect(Math.max(...buttons.map(({ right }) => right))).toBeLessThanOrEqual(width);
        const sorted = buttons.sort((a, b) => a.left - b.left);
        sorted.slice(1).forEach((b, i) => expect(b.left).toBeGreaterThanOrEqual(sorted[i]!.right));
      });
    }
  }
});

describe('drawing dock as its tools turn on and off', () => {
  it.each([
    [false, 'ltr'],
    [true, 'ltr'],
    [true, 'rtl'],
  ])('keeps every button in place, e-ink %s, %s', async (eink, direction) => {
    await page.viewport(674, 896);
    root.setAttribute('data-eink', String(eink));
    root.setAttribute('dir', direction);
    const placed = (on: { erasing?: boolean; selecting?: boolean }) => {
      render(
        <HandwritingDock
          erasing={false}
          onToggleErase={noop}
          selecting={false}
          onToggleSelect={noop}
          onUndo={noop}
          onRedo={noop}
          onTurnLeft={noop}
          onTurnRight={noop}
          penColor='#1a1a1a'
          penWidth={0.006}
          onSelectColor={noop}
          onSelectWidth={noop}
          onSave={noop}
          onClose={noop}
          tool='pen'
          onSelectTool={noop}
          {...on}
        />,
      );
      const buttons = screen.getAllByRole('button').map((button) => {
        const { left, top, width, height } = rectOf(button);
        return [button.getAttribute('aria-label'), left, top, width, height];
      });
      cleanup();
      return buttons;
    };
    const drawing = placed({});
    expect(drawing).toHaveLength(10);
    expect(placed({ selecting: true })).toEqual(drawing);
    expect(placed({ erasing: true })).toEqual(drawing);
  });
});

describe('bar beside selected ink', () => {
  const cell = { left: 0, top: 0, width: 390, height: 700 };
  const insets = { top: 44, right: 0, bottom: 34, left: 0 };
  // The dock's own height over the bottom inset.
  const dockTop = cell.height - insets.bottom - 52;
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

  it('stays off the dock when most of the ink is scrolled off the bottom', async () => {
    const bar = await show({ left: 0, top: 690, width: 40, height: 110 });
    expect(bar.bottom).toBeLessThanOrEqual(dockTop);
  });

  it('gives each color and Delete at least 32px to tap', async () => {
    await show({ left: 150, top: 300, width: 100, height: 60 });
    const sizes = screen.getAllByRole('button').map(rectOf);
    expect(sizes).toHaveLength(6);
    expect(Math.min(...sizes.flatMap(({ width, height }) => [width, height]))).toBe(32);
  });

  it('stays on screen and off the dock when the ink fills the page', async () => {
    const bar = await show({ left: -10, top: 0, width: 420, height: 700 });
    expect(bar.top).toBeGreaterThanOrEqual(insets.top);
    expect(bar.bottom).toBeLessThanOrEqual(dockTop);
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
