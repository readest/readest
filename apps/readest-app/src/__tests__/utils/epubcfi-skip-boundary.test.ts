import { describe, expect, it } from 'vitest';
import * as CFI from 'foliate-js/epubcfi.js';

// Readest wraps each table and display equation in a cfi-skip div
// (applyScrollableStyle), which has no CFI step of its own. A range boundary
// on that wrapper must be written as the same place without it: a page that
// begins with a table starts at its first visible node, the outermost wrapper,
// so at (wrapper, 0), and it reopened at the start of the wrapper's parent
// (readest#9190). Without a wrapper the same place is just before the table.
// jsdom, not happy-dom: happy-dom collapses these ranges.

const TABLE = `<table id="tbl"><tbody><tr><td><p id="cell">xxx<em>yyy</em>0123456789</p></td></tr></tbody></table>`;

const page = (table: string) =>
  new DOMParser().parseFromString(
    `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Test</title></head>
  <body id="body01">
    <p id="p1">First paragraph</p>
    <p>Second paragraph</p>
    ${table}
    <p>Fourth paragraph</p>
  </body>
</html>`,
    'application/xhtml+xml',
  );

const PAGES = {
  'no wrapper': () => page(TABLE),
  'a wrapper': () => page(`<div class="scroll-wrapper" cfi-skip="">${TABLE}</div>`),
  'nested wrappers': () => page(`<div cfi-skip=""><div cfi-skip="">${TABLE}</div></div>`),
};

const boundaries = (doc: Document): Record<string, Range> => {
  const table = doc.getElementById('tbl')!;
  const wrapper = doc.querySelector('[cfi-skip]');
  const atTable = (range: Range, end = false) => {
    if (wrapper) {
      if (end) range.setEnd(wrapper, 0);
      else range.setStart(wrapper, 0);
    } else if (end) range.setEndBefore(table);
    else range.setStartBefore(table);
  };
  const digits = doc.getElementById('cell')!.childNodes[2]!;
  const pageFromTable = doc.createRange();
  atTable(pageFromTable);
  pageFromTable.setEnd(digits, 4);
  const atTableStart = doc.createRange();
  atTable(atTableStart);
  atTableStart.collapse(true);
  const pageToTable = doc.createRange();
  pageToTable.setStart(doc.getElementById('p1')!.firstChild!, 0);
  atTable(pageToTable, true);
  return { pageFromTable, atTableStart, pageToTable };
};

// Where a range's boundaries are, as the text of the page before each: the
// same with and without a wrapper, and it tells a point at the table from one
// at the start of the body, though both hold no text
const place = (doc: Document, range: Range) => {
  const before = (node: Node, offset: number) => {
    const r = doc.createRange();
    r.setStart(doc.body, 0);
    r.setEnd(node, offset);
    return r.toString();
  };
  return {
    start: before(range.startContainer, range.startOffset),
    end: before(range.endContainer, range.endOffset),
    text: range.toString(),
  };
};

const expected = Object.fromEntries(
  Object.entries(boundaries(PAGES['no wrapper']())).map(([key, range]) => [
    key,
    { cfi: CFI.fromRange(range), place: place(range.startContainer.ownerDocument!, range) },
  ]),
);

describe.each(Object.entries(PAGES))('a range boundary on a cfi-skip wrapper, %s', (_, make) => {
  it.each(Object.keys(expected))('%s is written and read back as without the wrapper', (key) => {
    const doc = make();
    const range = boundaries(doc)[key]!;
    // the range as built is where the baseline is
    expect(place(doc, range)).toEqual(expected[key]!.place);
    const cfi = CFI.fromRange(range);
    expect.soft(cfi).toBe(expected[key]!.cfi);
    expect(place(doc, CFI.toRange(doc, CFI.parse(cfi))!)).toEqual(expected[key]!.place);
  });
});

it('reads back the place before the table as text up to it', () => {
  // the baseline itself: a page from the table holds the table's text, one up
  // to it holds the two paragraphs before it, and the point at the table has
  // them before it
  const words = (text: string) => text.replace(/\s+/g, ' ').trim();
  expect(expected['pageFromTable']!.place.text).toBe('xxxyyy0123');
  expect(words(expected['pageToTable']!.place.text)).toBe('First paragraph Second paragraph');
  expect(words(expected['atTableStart']!.place.start)).toBe('First paragraph Second paragraph');
});
