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
  /** UTF-16 length of the source code point. */
  length: number;
}

// Whitespace, control characters, soft hyphens and hyphens: MuPDF and pdf.js
// space and hyphenate the same text differently, so neither side's spacing is
// compared. The rest are the bullets KOReader drops from the start of a line
// (is_unicode_bullet in its ffi/mupdf.lua) and pdf.js keeps. The plugin's
// IGNORED_CHARS holds the same set.
const IGNORED_CHARS =
  /[\s\p{Cc}\u00AD\u2010\u2011\-*\u2022\u2023\u2043\u2219\u25A0\u25CB\u25CF\u25E6]/u;

// Lowercase one code point at a time, on both the needle and the page text:
// whole-string lowercasing is context-sensitive (a word-final 'Σ' becomes 'ς',
// a lone one 'σ'), so the two sides could fold the same text differently.
const foldChar = (char: string): string => char.toLowerCase();

export const normalizeText = (text: string): string =>
  Array.from(text)
    .filter((char) => !IGNORED_CHARS.test(char))
    .map(foldChar)
    .join('');

const collectTextNodes = (doc: Document): Text[] => {
  const body = doc.body;
  if (!body) return [];
  const walker = doc.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text);
  return nodes;
};

/**
 * Locate `text` in a page document, ignoring spacing and hyphenation: its first
 * match, or the one closest to `near`.
 */
export const findPageTextRange = (
  doc: Document,
  text: string,
  near?: Range | null,
): Range | null => {
  const needle = normalizeText(text);
  if (!needle) return null;
  let haystack = '';
  const positions: TextPosition[] = [];
  for (const node of collectTextNodes(doc)) {
    let offset = 0;
    // Iterate code points, not UTF-16 units, so astral characters (surrogate
    // pairs) are folded whole; offsets stay in UTF-16 units for the Range.
    for (const char of node.data) {
      const length = char.length;
      if (!IGNORED_CHARS.test(char)) {
        // Folding can change a character's length (e.g. 'İ'); keep one
        // position per emitted code unit so a match maps back to its node.
        const folded = foldChar(char);
        haystack += folded;
        for (let i = 0; i < folded.length; i++) positions.push({ node, offset, length });
      }
      offset += length;
    }
  }
  let start = haystack.indexOf(needle);
  if (start < 0) return null;
  if (near) {
    const from = positions.findIndex(({ node, offset }) => near.comparePoint(node, offset) >= 0);
    const at = from < 0 ? positions.length : from;
    for (let next = start; next >= 0; next = haystack.indexOf(needle, next + 1)) {
      if (Math.abs(next - at) < Math.abs(start - at)) start = next;
    }
  }
  const first = positions[start];
  const last = positions[start + needle.length - 1];
  if (!first || !last) return null;
  const range = doc.createRange();
  range.setStart(first.node, first.offset);
  range.setEnd(last.node, last.offset + last.length);
  return range;
};

/** A cfi pointing at the start of a page. */
export const getPageStartCFI = (index: number): string =>
  CFI.joinIndir(CFI.fake.fromIndex(index), '');

/**
 * The cfi for a note that carries only a 1-based page (and, for a highlight,
 * its text). A highlight whose text the page does not contain falls back to
 * `fallback`, or the start of its page, so it is still listed and reachable
 * there. Returns null when the page is not part of the book.
 */
export const getCFIFromPageText = async (
  bookDoc: BookDoc,
  page: number,
  text: string | undefined,
  fallback?: string,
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
  return fallback || getPageStartCFI(index);
};

/** Whether a fixed-layout note needs a cfi from its page and text. */
export const needsPageTextAnchor = (note: BookNote): boolean =>
  !note.cfi &&
  !note.deletedAt &&
  (note.type === 'annotation' || note.type === 'bookmark') &&
  typeof note.page === 'number' &&
  note.page >= 1;
