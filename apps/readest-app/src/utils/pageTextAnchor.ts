import * as CFI from 'foliate-js/epubcfi.js';
import type { BookDoc } from '@/libs/document';
import type { BookNote } from '@/types/book';

/**
 * Anchoring of fixed-layout (PDF) notes that arrive without a cfi.
 *
 * KOReader renders PDFs with MuPDF and anchors a highlight by page and page
 * coordinates; Readest renders them with pdf.js and anchors it by a cfi into
 * the page's pdf.js text layer. The two engines split a page's text into
 * different runs, so KOReader cannot compute that cfi. It sends the 1-based
 * page and the highlighted text instead, and the cfi is found here by searching
 * the text in the page's own text layer.
 */

interface TextPosition {
  node: Text;
  offset: number;
}

// Whitespace, soft hyphens and hyphens: MuPDF and pdf.js space and hyphenate
// the same text differently, so neither side's spacing is compared.
const IGNORED_CHARS = /[\s­‐‑-]/;

const normalizeText = (text: string): string =>
  Array.from(text)
    .filter((char) => !IGNORED_CHARS.test(char))
    .join('')
    .toLowerCase();

const collectTextNodes = (doc: Document): Text[] => {
  const body = doc.body;
  if (!body) return [];
  const walker = doc.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text);
  return nodes;
};

/** Locate `text` in a page document, ignoring spacing and hyphenation. */
export const findPageTextRange = (doc: Document, text: string): Range | null => {
  const needle = normalizeText(text);
  if (!needle) return null;
  let haystack = '';
  const positions: TextPosition[] = [];
  for (const node of collectTextNodes(doc)) {
    const data = node.data;
    for (let offset = 0; offset < data.length; offset++) {
      const char = data[offset]!;
      if (IGNORED_CHARS.test(char)) continue;
      // toLowerCase can change a character's length (e.g. 'İ'); keep one
      // position per emitted code unit so a match maps back to its node.
      const lowered = char.toLowerCase();
      haystack += lowered;
      for (let i = 0; i < lowered.length; i++) positions.push({ node, offset });
    }
  }
  const start = haystack.indexOf(needle);
  if (start < 0) return null;
  const first = positions[start];
  const last = positions[start + needle.length - 1];
  if (!first || !last) return null;
  const range = doc.createRange();
  range.setStart(first.node, first.offset);
  range.setEnd(last.node, last.offset + 1);
  return range;
};

/** A cfi pointing at the start of a page. */
export const getPageStartCFI = (index: number): string =>
  CFI.joinIndir(CFI.fake.fromIndex(index), '');

/**
 * The cfi for a note that carries only a 1-based page (and, for a highlight,
 * its text). A highlight whose text the page does not contain falls back to
 * the start of its page, so it is still listed and reachable there. Returns
 * null when the page is not part of the book.
 */
export const getCFIFromPageText = async (
  bookDoc: BookDoc,
  page: number,
  text: string | undefined,
): Promise<string | null> => {
  const sections = bookDoc.sections ?? [];
  const index = Math.floor(page) - 1;
  if (!Number.isFinite(index) || index < 0 || index >= sections.length) return null;
  if (text) {
    try {
      const doc = await sections[index]!.createDocument();
      const range = doc ? findPageTextRange(doc, text) : null;
      // The same cfi the reader builds for a selection (view.getCFI): a PDF
      // page's section has no cfi of its own, so it gets foliate's fake step.
      if (range) return CFI.joinIndir(CFI.fake.fromIndex(index), CFI.fromRange(range));
    } catch (error) {
      console.warn('Failed to anchor note by page text:', error);
    }
  }
  return getPageStartCFI(index);
};

/** Whether a fixed-layout note needs a cfi from its page and text. */
export const needsPageTextAnchor = (note: BookNote): boolean =>
  !note.cfi &&
  !note.deletedAt &&
  (note.type === 'annotation' || note.type === 'bookmark') &&
  typeof note.page === 'number' &&
  note.page >= 1;
