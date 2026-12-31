import { afterEach, describe, expect, it } from 'vitest';

import type { ViewSettings } from '@/types/book';
import {
  DEFAULT_BOOK_FONT,
  DEFAULT_BOOK_LAYOUT,
  DEFAULT_BOOK_STYLE,
  DEFAULT_VIEW_CONFIG,
} from '@/services/constants';
import { warichuTransformer } from '@/services/transformers/warichu';
import { getStyles } from '@/utils/style';
import { layoutWarichu } from '@/utils/warichu';

// Warichu sets a note in two small lines, in pieces of two characters. The pieces were as
// narrow as a line is thick, which in horizontal text left room for one character: the note
// came out as four lines, in the wrong order.

const NOTE = '（テスト用の割注です。行内での折り返しの計算を確かめます）';

let frame: HTMLIFrameElement | undefined;

afterEach(() => frame?.remove());

const open = async (writingMode: string) => {
  const settings = {
    ...DEFAULT_BOOK_FONT,
    ...DEFAULT_BOOK_LAYOUT,
    ...DEFAULT_BOOK_STYLE,
    ...DEFAULT_VIEW_CONFIG,
    vertical: writingMode !== 'horizontal-tb',
    writingMode,
    // On CI another font is taken for kanji, which gives them no length in vertical text
    defaultCJKFont: 'IPAGothic',
  } as unknown as ViewSettings;
  const html = await warichuTransformer.transform({
    content: `<p>ここには専門用語<span class="warichu">${NOTE}</span>が登場します。</p>`,
  } as Parameters<typeof warichuTransformer.transform>[0]);
  frame = document.createElement('iframe');
  frame.style.cssText = 'width: 500px; height: 500px; border: 0';
  document.body.append(frame);
  const doc = frame.contentDocument!;
  doc.documentElement.style.cssText = `writing-mode: ${writingMode}; --available-width: 480; --available-height: 480`;
  const style = doc.createElement('style');
  style.textContent = getStyles(settings);
  doc.head.append(style);
  doc.body.innerHTML = html;
  layoutWarichu(doc);
  return doc;
};

describe('a piece of a warichu note', () => {
  for (const writingMode of ['horizontal-tb', 'vertical-rl'])
    it(`is two lines of two characters (${writingMode})`, async () => {
      const doc = await open(writingMode);
      const [along, across] =
        writingMode === 'horizontal-tb'
          ? (['width', 'top'] as const)
          : (['height', 'left'] as const);
      const side =
        writingMode === 'horizontal-tb'
          ? (['top', 'bottom'] as const)
          : (['left', 'right'] as const);
      const range = doc.createRange();
      range.setEnd(doc.querySelector('p')!.firstChild!, 1);
      range.setStart(doc.querySelector('p')!.firstChild!, 0);
      const text = range.getBoundingClientRect();
      const pieces = Array.from(doc.querySelectorAll('.warichu-chunk'));
      expect(pieces.length).toBeGreaterThan(4);
      for (const piece of pieces.slice(0, -1)) {
        const { fontSize } = doc.defaultView!.getComputedStyle(piece);
        const lines = Array.from(piece.querySelectorAll('.warichu-line'), (line) =>
          Array.from(line.getClientRects()),
        );
        expect(lines.map((rects) => rects.length)).toEqual([1, 1]);
        const [first, second] = lines.map((rects) => rects[0]!);
        expect(first![along]).toBeCloseTo(parseFloat(fontSize) * 2, 0);
        expect(second![across]).not.toBeCloseTo(first![across], 0);
        // Both lines beside the text, half above its middle and half below
        const [start, end] = side;
        const middle =
          (Math.min(first![start], second![start]) + Math.max(first![end], second![end])) / 2;
        expect(Math.abs(middle - (text[start] + text[end]) / 2)).toBeLessThan(
          parseFloat(fontSize) / 4,
        );
      }
    });
});
