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

// Warichu sets a note in two small lines. A 。 or 、 must not start one of them, so it was put
// at the end of the line before, which was full: its last piece went to the next line of the
// page, and the note read in the wrong order.

const settings = {
  ...DEFAULT_BOOK_FONT,
  ...DEFAULT_BOOK_LAYOUT,
  ...DEFAULT_BOOK_STYLE,
  ...DEFAULT_VIEW_CONFIG,
  vertical: true,
  writingMode: 'vertical-rl',
  // On CI another font is taken for kanji, which gives them no length in vertical text
  defaultCJKFont: 'IPAGothic',
} as unknown as ViewSettings;

let frame: HTMLIFrameElement | undefined;

afterEach(() => frame?.remove());

const open = async (note: string, lineLength: number) => {
  const html = await warichuTransformer.transform({
    content: `<p>本文<span class="warichu">${note}</span>が続きます。</p>`,
  } as Parameters<typeof warichuTransformer.transform>[0]);
  frame?.remove();
  frame = document.createElement('iframe');
  frame.style.cssText = `width: 600px; height: ${lineLength}px; border: 0`;
  document.body.append(frame);
  const doc = frame.contentDocument!;
  const root = doc.documentElement;
  root.style.cssText = `writing-mode: vertical-rl; height: ${lineLength}px; column-width: ${lineLength}px; column-gap: 0; --available-width: 600; --available-height: ${lineLength}`;
  const style = doc.createElement('style');
  style.textContent = `${getStyles(settings)} html, body { margin: 0 !important; padding: 0 !important }`;
  doc.head.append(style);
  doc.body.innerHTML = html;
  layoutWarichu(doc);
  return doc;
};

/** The note's small lines in the order they are read on the page. */
const readLines = (doc: Document) => {
  const lines: { left: number; top: string; bottom: string }[] = [];
  for (const chunk of doc.querySelectorAll('.warichu-chunk')) {
    const { left } = chunk.getBoundingClientRect();
    const [top, bottom] = Array.from(chunk.querySelectorAll('.warichu-line'), (line) =>
      line.textContent!.replace('\u200B', ''),
    );
    if (Math.abs((lines.at(-1)?.left ?? Infinity) - left) > 2)
      lines.push({ left, top: '', bottom: '' });
    lines.at(-1)!.top += top;
    lines.at(-1)!.bottom += bottom;
  }
  return lines.flatMap(({ top, bottom }) => [top, bottom]).filter(Boolean);
};

describe('punctuation in a warichu note', () => {
  // The room left at the end of a line depends on its length
  for (const sentence of ['割注。', '割注の長。', '割注の長い補足。', '「割注の長い。」'])
    it(`starts no line and leaves the note in order (${sentence})`, async () => {
      const note = sentence.repeat(Math.ceil(200 / sentence.length));
      for (let lineLength = 300; lineLength < 340; lineLength += 3) {
        const lines = readLines(await open(note, lineLength));
        expect(lines.join(''), `lines of ${lineLength}`).toBe(note);
        expect(
          lines.filter((line) => /^[。」]/.test(line)),
          `lines of ${lineLength}`,
        ).toEqual([]);
      }
    });

  for (const [name, sentence] of [
    ['a note', '甲𠮷乙𠮷丙。'],
    ['a note with emphasis', '甲<b>𠮷乙</b>𠮷丙。'],
  ] as const)
    it(`cuts no rare kanji of ${name} in half`, async () => {
      const doc = await open(sentence.repeat(12), 320);
      const pieces = Array.from(doc.querySelectorAll('.warichu-line'), (line) => line.textContent!);
      expect(pieces.filter((piece) => /\p{Surrogate}/u.test(piece))).toEqual([]);
      expect(readLines(doc).join('')).toBe('甲𠮷乙𠮷丙。'.repeat(12));
    });

  for (const [note, lines] of [
    ['長東。', ['長', '東。']],
    ['東。', ['東。']],
    ['東', ['東']],
  ] as const)
    it(`stays with its word in a short note (${note})`, async () => {
      expect(readLines(await open(note, 300))).toEqual(lines);
    });
});
