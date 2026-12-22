/**
 * Another book's toolbar shows Android's navigation buttons while this book is
 * being drawn in, and they cover this book's edge too (#9294).
 *
 * Needs real layout, so it runs as a browser test.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { page } from 'vitest/browser';

import '@/styles/globals.css';
import type { Insets } from '@/types/misc';

const h = vi.hoisted(() => ({ refreshObstructions: vi.fn() }));

vi.mock('@/app/reader/hooks/useHandwriting', () => {
  const noop = () => {};
  const handwriting = {
    visible: true,
    editable: true,
    enabled: true,
    tool: 'pen',
    penColor: '#1a1a1a',
    penWidth: 0.004,
    layers: [],
    outer: null,
    cellRect: { left: 0, top: 0, width: 360, height: 360 },
    refreshObstructions: h.refreshObstructions,
    containerRef: noop,
    attach: noop,
    detach: noop,
    setErasing: noop,
    selecting: false,
    selectBox: null,
    selection: null,
    setSelecting: noop,
    recolorSelected: noop,
    deleteSelected: noop,
  };
  return { useHandwriting: () => handwriting };
});
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: {} }) }));
vi.mock('@/store/readerStore', () => {
  const setHoveredBookKey = () => {};
  return { useReaderStore: () => ({ setHoveredBookKey }) };
});

const { default: HandwritingOverlay } = await import(
  '@/app/reader/components/handwriting/HandwritingOverlay'
);

// Half of a small phone in landscape.
const CELL = { width: 360, height: 360 };
const none: Insets = { top: 0, right: 0, bottom: 0, left: 0 };

const Book = ({
  gridInsets = none,
  buttonInsets,
}: {
  gridInsets?: Insets;
  buttonInsets?: Insets;
}) => (
  <div style={{ position: 'fixed', left: 0, top: 0, ...CELL }}>
    <HandwritingOverlay bookKey='book' gridInsets={gridInsets} buttonInsets={buttonInsets} />
  </div>
);

const bar = () => {
  const dock = document.querySelector('[data-ink-exclude]')!;
  const { left, right, top, bottom } = dock.getBoundingClientRect();
  const icons = screen.getAllByRole('button').map((button) => button.getBoundingClientRect());
  return {
    box: { left, right, top, bottom },
    icons: {
      left: Math.min(...icons.map((rect) => rect.left)),
      right: Math.max(...icons.map((rect) => rect.right)),
      bottom: Math.max(...icons.map((rect) => rect.bottom)),
    },
  };
};

beforeEach(async () => {
  await page.viewport(720, 360);
  h.refreshObstructions.mockReset();
});
afterEach(cleanup);

describe('the drawing bar while another book shows the navigation buttons', () => {
  it('moves above buttons at the bottom, and back when they hide', () => {
    const { rerender } = render(<Book />);
    const hidden = bar();
    const bottom = { ...none, bottom: 48 };
    rerender(<Book gridInsets={bottom} buttonInsets={bottom} />);
    const shown = bar();
    expect(shown.icons.bottom).toBeCloseTo(hidden.icons.bottom - 48, 1);
    // It reaches under them, so the pen does not draw there either.
    expect(shown.box.bottom).toBe(CELL.height);
    rerender(<Book />);
    expect(bar()).toEqual(hidden);
  });

  it.each(['left', 'right'] as const)('ends beside buttons at the %s', (side) => {
    render(<Book buttonInsets={{ ...none, [side]: 48 }} />);
    const { box, icons } = bar();
    const clear = { left: 0, right: CELL.width };
    clear[side] += side === 'left' ? 48 : -48;
    expect({ left: box.left, right: box.right }).toEqual(clear);
    expect(icons.left).toBeGreaterThanOrEqual(clear.left);
    expect(icons.right).toBeLessThanOrEqual(clear.right);
  });

  // The BOOX pen draws everywhere but on the bar, as it was last measured.
  it.each([
    ['the bottom', { ...none, bottom: 48 }],
    ['a side', { ...none, right: 48 }],
  ])('tells the pen where it went for buttons at %s', (_name, insets) => {
    const { rerender } = render(<Book />);
    let measured: ReturnType<typeof bar>['box'] | null = null;
    h.refreshObstructions.mockImplementation(() => (measured = bar().box));
    rerender(<Book gridInsets={insets} buttonInsets={insets} />);
    expect(measured).toEqual(bar().box);
  });
});
