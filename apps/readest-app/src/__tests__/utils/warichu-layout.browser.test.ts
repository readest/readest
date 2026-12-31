import { afterEach, describe, expect, it } from 'vitest';

import type { BookDoc } from '@/libs/document';
import type { Renderer } from '@/types/view';
import type { ViewSettings } from '@/types/book';
import {
  DEFAULT_BOOK_FONT,
  DEFAULT_BOOK_LAYOUT,
  DEFAULT_BOOK_STYLE,
  DEFAULT_VIEW_CONFIG,
} from '@/services/constants';
import { warichuTransformer } from '@/services/transformers/warichu';
import { getStyles } from '@/utils/style';
import { layoutWarichu, relayoutWarichu } from '@/utils/warichu';

// Warichu, notes set in two small lines within a line of vertical text. Where a note's lines
// end was found by adding one piece after another and measuring each, which laid the chapter
// out again every time: over a second in WebKit for four notes (#10202).

const BEFORE = 'ここには本文中の専門用語';
const AFTER = 'が登場し、その直後から通常の文章が続けて配置されています。';
const NOTE = '（テスト用の割注です。行内での折り返しの計算を確かめます）';
const LONG_NOTE = `（${'割注の長い補足説明をここに入れます'.repeat(24)}）`;

const NOTE_SPAN = `<span class="warichu">${NOTE}</span>`;

const paragraph = (note: string) => `<p>${BEFORE}<span class="warichu">${note}</span>${AFTER}</p>`;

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

let paginator: Renderer | undefined;

afterEach(() => {
  paginator?.destroy();
  paginator?.remove();
  paginator = undefined;
});

const settled = () => new Promise((resolve) => setTimeout(resolve, 300));

const setSize = (el: Renderer, [width, height]: [number, number]) =>
  Object.assign(el.style, { width: `${width}px`, height: `${height}px` });

const open = async (body: string, size: [number, number]) => {
  await import('foliate-js/paginator.js');
  const content = await warichuTransformer.transform({
    content: `<html xmlns="http://www.w3.org/1999/xhtml" lang="ja"><head><style>html { writing-mode: vertical-rl }</style></head><body>${body}</body></html>`,
  } as Parameters<typeof warichuTransformer.transform>[0]);
  const src = URL.createObjectURL(new Blob([content], { type: 'application/xhtml+xml' }));
  const el = document.createElement('foliate-paginator') as Renderer;
  paginator = el;
  Object.assign(el.style, { position: 'absolute', left: '0', top: '0' });
  setSize(el, size);
  el.setAttribute('max-column-count', '2');
  document.body.append(el);
  const sections = [{ load: () => src, unload: () => {}, size: content.length }];
  el.open({ dir: 'rtl', sections } as unknown as BookDoc);
  el.setStyles?.(getStyles(settings));
  await el.goTo({ index: 0 });
  await settled();
  return { el, doc: el.getContents()[0]!.doc };
};

/** How often `run` makes the browser lay the document out to measure it. */
const countLayouts = (doc: Document, run: () => void) => {
  const changes = new MutationObserver(() => {});
  changes.observe(doc, { childList: true, subtree: true });
  const proto = (doc.defaultView as Window & typeof globalThis).Element.prototype;
  const { getBoundingClientRect } = proto;
  let layouts = 0;
  proto.getBoundingClientRect = function () {
    if (changes.takeRecords().length) layouts++;
    return getBoundingClientRect.call(this);
  };
  try {
    run();
  } finally {
    proto.getBoundingClientRect = getBoundingClientRect;
    changes.disconnect();
  }
  return layouts;
};

/** The first piece of each note in the paragraph. */
const findNotes = (p: Element) => Array.from(p.querySelectorAll<HTMLElement>('.warichu-head'));

const findPieces = (head: HTMLElement, name: string) =>
  Array.from(
    head.parentElement!.querySelectorAll(
      `.warichu-${name}[data-warichu-id="${head.dataset['warichuId']}"]`,
    ),
  );

/** A note's lines on the page: how far each reaches, and what its two small lines say. */
const readLines = (head: HTMLElement) => {
  const lines: { left: number; length: number; top: string; bottom: string }[] = [];
  for (const chunk of findPieces(head, 'chunk')) {
    const { left, height } = chunk.getBoundingClientRect();
    const [top, bottom] = Array.from(chunk.querySelectorAll('.warichu-line'), (line) =>
      line.textContent!.replace('\u200B', ''),
    );
    let line = lines.at(-1);
    if (!line || Math.abs(line.left - left) > 2) {
      line = { left, length: 0, top: '', bottom: '' };
      lines.push(line);
    }
    line.length += height;
    line.top += top;
    line.bottom += bottom;
  }
  return lines;
};

/** A note as it reads on the page: in each line, the upper small line and then the lower one. */
const readNote = (head: HTMLElement) =>
  [
    ...findPieces(head, 'open').map((open) => open.textContent),
    ...readLines(head).map((line) => line.top + line.bottom),
    ...findPieces(head, 'close').map((close) => close.textContent),
  ].join('');

const readNotes = (p: Element | undefined) => findNotes(p!).map(readNote);

describe('warichu layout', () => {
  it('lays a chapter out a few times, however many notes it has', async () => {
    const { doc } = await open(paragraph(NOTE).repeat(40), [600, 800]);
    expect(countLayouts(doc, () => layoutWarichu(doc))).toBeLessThan(6);
    expect(doc.querySelectorAll('.warichu-pending')).toHaveLength(0);
    expect(readNotes(doc.querySelectorAll('p')[39])).toEqual([NOTE]);
  });

  it('measures nothing again while the lines stay as long', async () => {
    const { doc } = await open(paragraph(NOTE), [600, 800]);
    layoutWarichu(doc);
    expect(countLayouts(doc, () => relayoutWarichu(doc))).toBe(0);
  });

  it('keeps a note whose characters have no length', async () => {
    const { doc } = await open(paragraph(NOTE), [600, 800]);
    // As in a font without measures for vertical text
    const style = doc.createElement('style');
    style.textContent = '* { letter-spacing: -1em !important }';
    doc.head.append(style);
    layoutWarichu(doc);
    expect(readNotes(doc.querySelector('p')!)).toEqual([NOTE]);
  });

  it('starts a second note of a paragraph where the first one leaves it', async () => {
    const note = `<span class="warichu">${LONG_NOTE}</span>`;
    const { doc } = await open(`<p>${BEFORE}${note}${BEFORE}${note}${AFTER}</p>`, [600, 800]);
    layoutWarichu(doc);
    expect(readNotes(doc.querySelector('p')!)).toEqual([LONG_NOTE, LONG_NOTE]);
  });

  /** Whether a long note reads in order, with full lines from its second line on. */
  const checkLines = (doc: Document) => {
    const p = doc.querySelector('p')!;
    expect(readNotes(p)).toEqual([LONG_NOTE]);
    const lines = readLines(findNotes(p)[0]!);
    expect(lines.length).toBeGreaterThan(2);
    // The paragraph may go on in another column of the page
    const lineLength = p.getClientRects()[0]!.height;
    // A piece of a note is two small characters long
    const piece = p.querySelector('.warichu-chunk')!.getBoundingClientRect().height;
    for (const line of lines.slice(1, -1))
      expect(line.length).toBeGreaterThan(lineLength - piece * 2);
  };

  for (const [name, size] of [
    ['a page', [600, 800]],
    ['a spread', [1000, 900]],
  ] as [string, [number, number]][])
    it(`fills the lines of ${name}`, async () => {
      const { doc } = await open(paragraph(LONG_NOTE), size);
      layoutWarichu(doc);
      checkLines(doc);
    });

  for (const [name, before, style] of [
    ['after a note in a large heading', `<h1 style="font-size: 2em">${NOTE_SPAN}</h1>`, ''],
    ['in smaller text', '', 'font-size: 0.7em'],
    ['in an indented quote', '', 'margin: 5em 0'],
  ] as const)
    it(`fills the lines ${name}`, async () => {
      const quote = `<blockquote style="${style}">${paragraph(LONG_NOTE)}</blockquote>`;
      const { doc } = await open(before + quote, [600, 800]);
      layoutWarichu(doc);
      checkLines(doc);
    });

  it('keeps a note in its place when the page changes size', async () => {
    const { el, doc } = await open(paragraph(LONG_NOTE), [600, 800]);
    layoutWarichu(doc);
    const p = doc.querySelector('p')!;
    setSize(el, [600, 640]);
    await settled();
    relayoutWarichu(doc);
    expect(readNotes(p)).toEqual([LONG_NOTE]);
    expect(p.textContent!.startsWith(`${BEFORE}（`)).toBe(true);
    expect(p.textContent!.endsWith(`）${AFTER}`)).toBe(true);
  });

  it('fits the lines again after a new font size', async () => {
    const { el, doc } = await open(paragraph(LONG_NOTE), [600, 800]);
    layoutWarichu(doc);
    el.setStyles?.(getStyles({ ...settings, defaultFontSize: 26 }));
    await settled();
    relayoutWarichu(doc);
    expect(readNotes(doc.querySelector('p')!)).toEqual([LONG_NOTE]);
  });
});
