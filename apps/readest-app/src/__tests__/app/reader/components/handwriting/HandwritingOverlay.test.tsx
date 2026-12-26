// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import HandwritingOverlay from '@/app/reader/components/handwriting/HandwritingOverlay';
import { eventDispatcher } from '@/utils/event';

const h = vi.hoisted(() => ({
  enabled: false,
  layers: [] as { strokes: unknown[]; rect: unknown }[],
  setHoveredBookKey: vi.fn(),
  setErasing: vi.fn(),
  setEnabled: vi.fn(),
  tapInk: vi.fn(() => true),
  selection: null as object | null,
  recolorSelected: vi.fn(),
  deleteSelected: vi.fn(),
}));

vi.mock('@/app/reader/hooks/useHandwriting', () => ({
  useHandwriting: () => ({
    visible: true,
    editable: true,
    enabled: h.enabled,
    setEnabled: h.setEnabled,
    tapInk: h.tapInk,
    openNote: null,
    closeNote: vi.fn(),
    noteWidth: null,
    setNoteWidth: vi.fn(),
    turnsBySwipe: false,
    canUndo: false,
    canRedo: false,
    layers: h.layers,
    cellRect: { left: 0, top: 0, width: 400, height: 800 },
    containerRef: vi.fn(),
    attach: vi.fn(),
    detach: vi.fn(),
    erasing: false,
    setErasing: h.setErasing,
    undo: vi.fn(),
    redo: vi.fn(),
    turnPage: vi.fn(),
    penColor: '#1a1a1a',
    penWidth: 0.004,
    selectPenColor: vi.fn(),
    selectPenWidth: vi.fn(),
    tool: 'pen',
    selectTool: vi.fn(),
    refreshObstructions: vi.fn(),
    selecting: false,
    setSelecting: vi.fn(),
    selectBox: null,
    selection: h.selection,
    recolorSelected: h.recolorSelected,
    deleteSelected: h.deleteSelected,
  }),
}));

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));

vi.mock('@/hooks/useResponsiveSize', () => ({ useResponsiveSize: (size: number) => size }));

vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({ settings: { globalViewSettings: { isEink: false } } }),
}));

vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({ setHoveredBookKey: h.setHoveredBookKey }),
}));

afterEach(() => {
  cleanup();
  h.layers = [];
  h.selection = null;
  h.setHoveredBookKey.mockClear();
  h.setErasing.mockClear();
  h.setEnabled.mockClear();
  h.tapInk.mockClear();
});

const insets = { top: 0, right: 0, bottom: 0, left: 0 };

describe('HandwritingOverlay', () => {
  it('recolors and deletes the selected ink from the bar beside it', () => {
    h.enabled = true;
    const rect = { left: 100, top: 300, width: 100, height: 60 };
    h.selection = { ids: ['a'], rect, color: '#1a1a1a', marker: false };
    render(<HandwritingOverlay bookKey='book-1' gridInsets={insets} />);
    const bar = screen.getByRole('button', { name: 'Delete' }).closest('[data-ink-exclude]')!;
    fireEvent.click(bar.querySelectorAll('[aria-label="Ink Color"]')[1]!);
    expect(h.recolorSelected).toHaveBeenCalledWith('#1f6feb');
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(h.deleteSelected).toHaveBeenCalled();
  });

  it('hides the header and footer when drawing starts, so they cannot cover the toolbar', () => {
    h.enabled = true;
    render(<HandwritingOverlay bookKey='book-1' gridInsets={insets} />);
    expect(h.setHoveredBookKey).toHaveBeenCalledWith(null);
  });

  it('leaves drawing with Done', () => {
    h.enabled = true;
    render(<HandwritingOverlay bookKey='book-1' gridInsets={insets} />);
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(h.setEnabled).toHaveBeenCalledWith(false);
  });

  it('gives a tap on the page to the ink there, and passes it on when there is none', () => {
    h.enabled = false;
    render(<HandwritingOverlay bookKey='book-1' gridInsets={insets} />);
    const tap = (bookKey: string) =>
      eventDispatcher.dispatchSync('iframe-single-click', { bookKey, windowX: 40, windowY: 50 });
    expect(tap('book-1')).toBe(true);
    expect(h.tapInk).toHaveBeenCalledWith(40, 50);
    h.tapInk.mockReturnValueOnce(false);
    expect(tap('book-1')).toBe(false);
    expect(tap('book-2')).toBe(false);
    expect(h.tapInk).toHaveBeenCalledTimes(2);
  });

  it('starts each drawing session with the pen, not the eraser left on last time', () => {
    h.enabled = true;
    render(<HandwritingOverlay bookKey='book-1' gridInsets={insets} />);
    expect(h.setErasing).toHaveBeenCalledWith(false);
  });

  it('leaves the bars alone while not drawing', () => {
    h.enabled = false;
    render(<HandwritingOverlay bookKey='book-1' gridInsets={insets} />);
    expect(h.setHoveredBookKey).not.toHaveBeenCalled();
  });

  // The ink layer spans the whole book cell, scrolled mode's scrollbar
  // included. Painted while empty, it kept Chromium from seeing the pointer on
  // that overlay scrollbar, which then faded mid-drag and lost the drag (#7796).
  describe('cell-wide ink layer', () => {
    const inkLayer = () => document.querySelector('canvas')!.parentElement!;
    const rect = { left: 0, top: 0, width: 400, height: 800 };

    it('paints nothing while the page has no ink and the pen is off', () => {
      h.enabled = false;
      h.layers = [{ strokes: [], rect }];
      render(<HandwritingOverlay bookKey='book-1' gridInsets={insets} />);
      expect(getComputedStyle(inkLayer()).visibility).toBe('hidden');
    });

    it('shows the ink on the page', () => {
      h.enabled = false;
      h.layers = [{ strokes: [{ points: [[0.1, 0.1, 0.5]], width: 0.004, color: '#000' }], rect }];
      render(<HandwritingOverlay bookKey='book-1' gridInsets={insets} />);
      expect(getComputedStyle(inkLayer()).visibility).not.toBe('hidden');
    });

    it('takes the pen on a page with no ink yet', () => {
      h.enabled = true;
      h.layers = [{ strokes: [], rect }];
      render(<HandwritingOverlay bookKey='book-1' gridInsets={insets} />);
      expect(getComputedStyle(inkLayer()).visibility).not.toBe('hidden');
    });
  });
});
