import { describe, expect, test } from 'vitest';
import * as CFI from 'foliate-js/epubcfi.js';
import type { BookDoc } from '@/libs/document';
import type { BookNote } from '@/types/book';
import {
  findPageTextRange,
  getCFIFromPageText,
  getPageStartCFI,
  needsPageTextAnchor,
} from '@/utils/pageTextAnchor';

// A PDF page as foliate-js' pdf.js adapter builds it (createDocument): an empty
// canvas, the pdf.js text layer with one span per text run and <br> at line
// ends, and the annotation layer. The runs are split where pdf.js splits them,
// not where KOReader's MuPDF does.
const makePageDoc = (runs: Array<string | null>): Document => {
  const doc = document.implementation.createHTMLDocument('');
  const canvas = doc.createElement('div');
  canvas.id = 'canvas';
  doc.body.appendChild(canvas);
  const textLayer = doc.createElement('div');
  textLayer.className = 'textLayer';
  for (const run of runs) {
    if (run === null) {
      textLayer.appendChild(doc.createElement('br'));
    } else {
      const span = doc.createElement('span');
      span.textContent = run;
      textLayer.appendChild(span);
    }
  }
  doc.body.appendChild(textLayer);
  const annotationLayer = doc.createElement('div');
  annotationLayer.className = 'annotationLayer';
  doc.body.appendChild(annotationLayer);
  return doc;
};

const SPIEGEL_RUNS = [
  'Am Beginn des Wahl-',
  null,
  'abends waren die Demo',
  'kraten auf ihrer Party',
  null,
  'noch zurückhaltend.',
];

// The text KOReader saved for the highlight: MuPDF joined the hyphenated word
// with a soft hyphen and spaced the runs its own way.
const KOREADER_TEXT = 'Beginn des Wahl­abends waren die Demokraten';

const makeBookDoc = (pages: Document[]): BookDoc =>
  ({
    sections: pages.map((doc, id) => ({
      id,
      size: 1000,
      linear: 'yes',
      load: async () => '',
      unload: () => {},
      createDocument: async () => doc,
    })),
  }) as unknown as BookDoc;

const note = (overrides: Partial<BookNote>): BookNote => ({
  id: 'ko1',
  type: 'annotation',
  cfi: '',
  note: '',
  createdAt: 1,
  updatedAt: 1,
  ...overrides,
});

describe('findPageTextRange', () => {
  test('finds KOReader text across pdf.js runs, spacing and hyphenation', () => {
    const doc = makePageDoc(SPIEGEL_RUNS);
    const range = findPageTextRange(doc, KOREADER_TEXT);
    expect(range).not.toBeNull();
    expect(range!.toString()).toBe('Beginn des Wahl-abends waren die Demokraten');
  });

  test('is case-insensitive', () => {
    const doc = makePageDoc(SPIEGEL_RUNS);
    expect(findPageTextRange(doc, 'NOCH ZURÜCKHALTEND')?.toString()).toBe('noch zurückhaltend');
  });

  test('folds the needle and the page text the same way (final sigma)', () => {
    // Whole-string lowercasing turns a word-final 'Σ' into 'ς' but a page
    // character folded alone into 'σ'; both sides must fold alike.
    const doc = makePageDoc(['ΟΔΟΣ ΚΑΙ']);
    expect(findPageTextRange(doc, 'ΟΔΟΣ')?.toString()).toBe('ΟΔΟΣ');
  });

  test('folds astral letters whole and maps the range in UTF-16 units', () => {
    // U+10400 DESERET CAPITAL LONG I lowercases to U+10428, a surrogate pair.
    const doc = makePageDoc(['ab \u{10400}x cd']);
    expect(findPageTextRange(doc, '\u{10400}X')?.toString()).toBe('\u{10400}x');
    expect(findPageTextRange(doc, '\u{10428}x')?.toString()).toBe('\u{10400}x');
  });

  test('finds a list selection KOReader saved without its bullets', () => {
    const doc = makePageDoc(['\u2022 First point', null, '\u25A0 Second point', null, 'After']);
    expect(findPageTextRange(doc, 'First point\nSecond point')?.toString()).toBe(
      'First point\u25A0 Second point',
    );
  });

  test('ignores control characters KOReader leaves in the text', () => {
    const doc = makePageDoc(['one', null, 'two three']);
    expect(findPageTextRange(doc, 'one\u0007 two')?.toString()).toBe('onetwo');
  });

  test('returns null for text the page does not contain', () => {
    const doc = makePageDoc(SPIEGEL_RUNS);
    expect(findPageTextRange(doc, 'nicht auf dieser Seite')).toBeNull();
    expect(findPageTextRange(doc, ' ­ ')).toBeNull();
    expect(findPageTextRange(doc, '\u2022')).toBeNull();
  });
});

describe('getCFIFromPageText', () => {
  const pages = [makePageDoc(['Titel']), makePageDoc(['Inhalt']), makePageDoc(SPIEGEL_RUNS)];
  const bookDoc = makeBookDoc(pages);

  test('builds the cfi the reader would build for the same selection on that page', async () => {
    const cfi = await getCFIFromPageText(bookDoc, 3, KOREADER_TEXT);
    const range = findPageTextRange(pages[2]!, KOREADER_TEXT)!;
    expect(cfi).toBe(CFI.joinIndir(CFI.fake.fromIndex(2), CFI.fromRange(range)));
    expect(cfi!.startsWith('epubcfi(/6/6!/4/')).toBe(true);
  });

  test('anchors a note whose text is not on its page at the page start', async () => {
    expect(await getCFIFromPageText(bookDoc, 2, 'woanders')).toBe('epubcfi(/6/4!)');
    expect(await getCFIFromPageText(bookDoc, 2, undefined)).toBe(getPageStartCFI(1));
  });

  test('returns null for a page outside the book', async () => {
    expect(await getCFIFromPageText(bookDoc, 0, 'Titel')).toBeNull();
    expect(await getCFIFromPageText(bookDoc, 4, 'Titel')).toBeNull();
  });
});

describe('needsPageTextAnchor', () => {
  test('selects live cfi-less highlights and bookmarks with a page', () => {
    expect(needsPageTextAnchor(note({ page: 3 }))).toBe(true);
    expect(needsPageTextAnchor(note({ type: 'bookmark', page: 3 }))).toBe(true);
  });

  test('skips notes with a cfi, tombstones, other types and page-less notes', () => {
    expect(needsPageTextAnchor(note({ page: 3, cfi: 'epubcfi(/6/6!)' }))).toBe(false);
    expect(needsPageTextAnchor(note({ page: 3, deletedAt: 5 }))).toBe(false);
    expect(needsPageTextAnchor(note({ type: 'ink', page: 3 }))).toBe(false);
    expect(needsPageTextAnchor(note({}))).toBe(false);
    expect(needsPageTextAnchor(note({ page: 0 }))).toBe(false);
  });
});
