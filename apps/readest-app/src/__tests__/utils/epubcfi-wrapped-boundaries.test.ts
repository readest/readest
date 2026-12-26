import { describe, expect, it } from 'vitest';
import * as CFI from 'foliate-js/epubcfi.js';
import { XCFI } from '@/utils/xcfi';

// Readest adds elements to a chapter that the book doesn't have: cfi-skip
// wrappers around its text (Dialogue Highlighting, Word Lens) and cfi-inert
// ones holding text of their own (a Word Lens gloss). A location must be the
// same with and without them (readest#9389).
// jsdom, not happy-dom: happy-dom collapses these ranges.

const quote = (text: string) => `<span class="readest-dialogue" cfi-skip="">${text}</span>`;
const gloss = (word: string) =>
  `<ruby class="wl-gloss" cfi-skip="">${word}<rt cfi-inert="">hint</rt></ruby>`;

const PARAGRAPHS = {
  'a quote in the middle': `He said ${quote('“Hi there”')} and left.`,
  'a quote at the start': `${quote('“Hi”')} he said.`,
  'a quote at the end': `He said ${quote('“Hi”')}`,
  'quotes side by side': `${quote('“Hi”')}${quote('“Yo”')} they said`,
  'a quote over the book’s own ruby': `私は${quote('「')}<ruby>${quote('漢')}<rt>かん</rt></ruby>${quote('字」')}と言う`,
  'a gloss in the middle': `The ${gloss('quick')} fox`,
  'a gloss at the start': `${gloss('Quick')} fox`,
  'a gloss at the end': `The ${gloss('fox')}`,
  'a gloss in a quote': `He said ${quote(`“the ${gloss('quick')} fox”`)} twice`,
  'a gloss that is the whole quote': `He ${quote(gloss('ran'))} off`,
  'a wrapper that starts with an inert element': `One <span cfi-skip=""><i cfi-inert="">x</i>two</span> three`,
  'a wrapper with only an inert element': `One <span cfi-skip=""><i cfi-inert="">x</i></span> three`,
  'an empty wrapper': `One <span cfi-skip=""></span> three`,
};

const page = (paragraph: string) =>
  new DOMParser().parseFromString(
    `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Test</title></head><body><p>First.</p><p id="p">${paragraph}</p><p>Last.</p></body></html>`,
    'application/xhtml+xml',
  );

/** The same page as the book has it. */
const bookPage = (paragraph: string) => {
  const doc = page(paragraph);
  doc.querySelectorAll('[cfi-inert]').forEach((el) => el.remove());
  doc.querySelectorAll('[cfi-skip]').forEach((el) => el.replaceWith(...el.childNodes));
  doc.documentElement.normalize();
  return doc;
};

type Point = [node: Node, offset: number];

// Each endpoint occurs in many ranges on the same unchanged page.
const prefixes = new WeakMap<Node, Map<number, string>>();

/** The book's text before a point: its place on the page, whichever node it is given in. */
const textBefore = (doc: Document, [node, offset]: Point) => {
  const offsets = prefixes.get(node) ?? new Map<number, string>();
  const cached = offsets.get(offset);
  if (cached !== undefined) return cached;

  const range = doc.createRange();
  range.setStart(doc.body, 0);
  range.setEnd(node, offset);
  const text = range.cloneContents();
  text.querySelectorAll('[cfi-inert]').forEach((el) => el.remove());
  const prefix = text.textContent!;
  offsets.set(offset, prefix);
  prefixes.set(node, offsets);
  return prefix;
};

const place = (doc: Document, range: Range | null) =>
  range && [
    textBefore(doc, [range.startContainer, range.startOffset]),
    textBefore(doc, [range.endContainer, range.endOffset]),
  ];

/** Every point of the paragraph, in text and between child nodes. */
const pointsIn = (node: Node): Point[] =>
  node.nodeType === Node.TEXT_NODE
    ? Array.from({ length: (node as Text).length + 1 }, (_, i) => [node, i])
    : [
        [node, 0],
        ...[...node.childNodes].flatMap((child, i): Point[] => [...pointsIn(child), [node, i + 1]]),
      ];

const rangesIn = (doc: Document) => {
  const points = pointsIn(doc.getElementById('p')!);
  return points.flatMap((start, i) =>
    points.slice(i).map((end) => {
      const range = doc.createRange();
      range.setStart(...start);
      range.setEnd(...end);
      return range;
    }),
  );
};

/** The CFIs of a page's ranges that read back elsewhere on another page. */
const misplaced = (from: Document, to: Document) => {
  const wrong = new Map<string, unknown>();
  for (const range of rangesIn(from)) {
    const cfi = CFI.fromRange(range);
    const got = place(to, CFI.toRange(to, CFI.parse(cfi)));
    const want = place(from, range);
    if (JSON.stringify(got) !== JSON.stringify(want)) wrong.set(cfi, { want, got });
  }
  return Object.fromEntries(wrong);
};

describe.each(Object.entries(PARAGRAPHS))('%s', (_, paragraph) => {
  it('writes every range so that it reads back in the same place', () => {
    expect(misplaced(page(paragraph), page(paragraph))).toEqual({});
    expect(misplaced(page(paragraph), bookPage(paragraph))).toEqual({});
  });

  it('reads every location of the unwrapped page in the same place', () => {
    expect(misplaced(bookPage(paragraph), page(paragraph))).toEqual({});
  });

  it('reads a text offset that is missing or past the end as the unwrapped page does', () => {
    const wrapped = page(paragraph);
    const book = bookPage(paragraph);
    for (const offset of ['', ':0', ':3', ':999']) {
      for (const cfi of [`/4/4/1${offset}`, `/4/4,/1:0,/1${offset}`]) {
        const parts = CFI.parse(`epubcfi(${cfi})`);
        expect
          .soft(place(wrapped, CFI.toRange(wrapped, parts)), cfi)
          .toEqual(place(book, CFI.toRange(book, parts)));
      }
      const point = `epubcfi(/6/2!/4/4/1${offset})`;
      expect
        .soft(new XCFI(wrapped, 0).cfiToXPointer(point), point)
        .toEqual(new XCFI(book, 0).cfiToXPointer(point));
    }
  });
});

// Dragging to a hint ends the selection in it. The end was written with the
// hint's offset, here before the start, so the highlight was never drawn.
it('writes a selection that ends in a gloss up to the word it belongs to', () => {
  const doc = page(PARAGRAPHS['a gloss in the middle']);
  const range = doc.createRange();
  range.setStart(doc.getElementById('p')!.firstChild!, 4);
  range.setEnd(doc.querySelector('rt')!.firstChild!, 2);
  expect(CFI.fromRange(range)).toBe('epubcfi(/4/4[p],/1:4,/1:9)');
});
