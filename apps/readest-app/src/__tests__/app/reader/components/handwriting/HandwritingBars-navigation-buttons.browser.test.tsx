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
    openNote: null,
    noteWidth: null,
    turnsBySwipe: false,
    canUndo: true,
    canRedo: true,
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

const Book = ({ gridInsets = none }: { gridInsets?: Insets }) => (
  <div style={{ position: 'fixed', left: 0, top: 0, ...CELL }}>
    <HandwritingOverlay bookKey='book' gridInsets={gridInsets} />
  </div>
);

/** The tools' bar and the one with Done. */
const bars = () =>
  ['Pen', 'Done'].map((name) => {
    const bar = screen.getByRole('button', { name }).closest('[data-ink-exclude]')!;
    const { left, right, top, bottom } = bar.getBoundingClientRect();
    return { left, right, top, bottom };
  });

beforeEach(async () => {
  await page.viewport(720, 360);
  h.refreshObstructions.mockReset();
});
afterEach(cleanup);

describe('the drawing bars while another book shows the navigation buttons', () => {
  it('move above buttons at the bottom, and back when they hide', () => {
    const { rerender } = render(<Book />);
    const [tools, actions] = bars();
    rerender(<Book gridInsets={{ ...none, bottom: 48 }} />);
    expect(bars()[0]!.bottom).toBeCloseTo(tools!.bottom - 48, 1);
    expect(bars()[1], 'nothing covers the top').toEqual(actions);
    rerender(<Book />);
    expect(bars()).toEqual([tools, actions]);
  });

  it.each(['left', 'right'] as const)('stay clear of buttons at the %s', (side) => {
    render(<Book gridInsets={{ ...none, [side]: 48 }} />);
    for (const { left, right } of bars()) {
      expect(left).toBeGreaterThanOrEqual(side === 'left' ? 48 : 0);
      expect(right).toBeLessThanOrEqual(CELL.width - (side === 'right' ? 48 : 0));
    }
  });

  // The BOOX pen draws everywhere but on the bars, as they were last measured.
  it.each([
    ['the bottom', { ...none, bottom: 48 }],
    ['a side', { ...none, right: 48 }],
  ])('tell the pen where they went for buttons at %s', (_name, insets) => {
    const { rerender } = render(<Book />);
    let measured: ReturnType<typeof bars> | null = null;
    h.refreshObstructions.mockImplementation(() => (measured = bars()));
    rerender(<Book gridInsets={insets} />);
    expect(measured).toEqual(bars());
  });
});
