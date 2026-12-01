import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  PACER_HIGHLIGHT_KEY,
  clearPacerHighlight,
  showPacerHighlight,
} from '@/services/pacer/view';
import type { FoliateView } from '@/types/view';

const draw = vi.fn();

const shown = (range: Range) => {
  range.getClientRects = () =>
    [{ width: 8, height: 12, x: 4, y: 4 } as DOMRect] as unknown as DOMRectList;
  return range;
};

const textDoc = () => {
  const doc = document.implementation.createHTMLDocument('book');
  const text = doc.createTextNode('abcdefghijklmnopqrstuvwxyz');
  doc.body.append(text);
  return { doc, text };
};

const slice = (text: Text, start: number, end: number) => {
  const range = document.createRange();
  range.setStart(text, start);
  range.setEnd(text, end);
  return shown(range);
};

afterEach(() => {
  draw.mockClear();
});

describe('showPacerHighlight', () => {
  it('paints the re-anchored range and clears the previous highlight', () => {
    const { doc, text } = textDoc();
    const range = slice(text, 0, 5);
    const previous = { remove: vi.fn(), add: vi.fn() };
    const overlayer = { remove: vi.fn(), add: vi.fn() };
    const view = {
      renderer: {
        getContents: () => [
          { doc, index: 1, overlayer: previous },
          { doc, index: 0, overlayer },
        ],
      },
      getCFI: vi.fn(() => 'epubcfi(/6/4)'),
      resolveCFI: vi.fn(() => ({ anchor: () => range })),
    } as unknown as FoliateView;

    const painted = showPacerHighlight(view, range, 0, draw);

    expect(painted).toBe(range);
    expect(previous.remove).toHaveBeenCalledWith(PACER_HIGHLIGHT_KEY);
    expect(overlayer.remove).toHaveBeenCalledWith(PACER_HIGHLIGHT_KEY);
    expect(overlayer.add).toHaveBeenCalledWith(PACER_HIGHLIGHT_KEY, range, draw, {
      color: 'gray',
    });
  });

  it('draws nothing when the range does not resolve', () => {
    const { doc, text } = textDoc();
    const overlayer = { remove: vi.fn(), add: vi.fn() };
    const view = {
      renderer: { getContents: () => [{ doc, index: 0, overlayer }] },
      getCFI: () => 'epubcfi(/6/4)',
      resolveCFI: () => ({ anchor: () => null }),
    } as unknown as FoliateView;

    expect(showPacerHighlight(view, slice(text, 0, 5), 0, draw)).toBeNull();
    expect(overlayer.add).not.toHaveBeenCalled();
  });

  it('clears the highlight from every live view', () => {
    const first = { remove: vi.fn() };
    const second = { remove: vi.fn() };
    const view = {
      renderer: { getContents: () => [{ overlayer: first }, { overlayer: second }] },
    } as unknown as FoliateView;

    clearPacerHighlight(view);

    expect(first.remove).toHaveBeenCalledWith(PACER_HIGHLIGHT_KEY);
    expect(second.remove).toHaveBeenCalledWith(PACER_HIGHLIGHT_KEY);
  });
});
