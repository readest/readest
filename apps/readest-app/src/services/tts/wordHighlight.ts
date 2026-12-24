// Helpers for word-level TTS highlighting driven by Edge TTS word-boundary
// metadata. Boundary words are matched sequentially against the text of the
// currently spoken sentence range; an unmatched word (e.g. rewritten by a
// TTS-only proofread rule) is skipped without advancing the search cursor so
// later words still align.

import { isMutedRubyNode } from '@/utils/ruby';

export interface TTSWordOffset {
  start: number;
  end: number;
}

// Edge TTS word-boundary offsets are in 100-nanosecond ticks.
const TICKS_PER_SECOND = 10_000_000;

// Any cfi-inert subtree is injected, non-book content — invisible to CFI and to
// spoken text. Word-offset matching must ignore it too, or boundary words
// (gloss-free) won't align with the walked text. Ruby follows the same rule the
// TTS node filter applies, so whichever side of a ruby pair is muted there is
// muted here: for a kana reading that is the base, otherwise the annotation.
const isInertText = (node: Node): boolean => {
  if (isMutedRubyNode(node)) return true;
  let p: Node | null = node.parentNode;
  while (p) {
    if (p.nodeType === Node.ELEMENT_NODE && (p as Element).hasAttribute('cfi-inert')) return true;
    p = p.parentNode;
  }
  return false;
};

/** range.toString() minus any inert (gloss) text — the matching baseline. */
export const rangeTextExcludingInert = (base: Range): string => {
  const root = base.commonAncestorContainer;
  const doc = root.ownerDocument ?? (root as Document);
  if (root.nodeType === Node.TEXT_NODE) {
    // A range contained in one text node (e.g. a middle sentence of a paragraph
    // wrapped in a single <span>) must honour the range offsets, exactly as
    // getTextSubRange does. Returning the whole node would make word offsets
    // drift relative to the highlighted sub-range.
    if (isInertText(root)) return '';
    return (root as Text).data.slice(base.startOffset, base.endOffset);
  }
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let out = '';
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!base.intersectsNode(node) || isInertText(node)) continue;
    const text = node as Text;
    const from = node === base.startContainer ? base.startOffset : 0;
    const to = node === base.endContainer ? base.endOffset : text.data.length;
    if (to > from) out += text.data.slice(from, to);
  }
  return out;
};

export const computeWordOffsets = (text: string, words: string[]): (TTSWordOffset | null)[] => {
  const offsets: (TTSWordOffset | null)[] = [];
  let cursor = 0;
  for (const word of words) {
    const trimmed = word.trim();
    if (!trimmed) {
      offsets.push(null);
      continue;
    }
    let index = text.indexOf(trimmed, cursor);
    let length = trimmed.length;
    if (/\s/.test(trimmed)) {
      // Cached boundaries can come from a copy of the sentence with other
      // whitespace in it ("de ex." with a no-break space).
      const words = trimmed.split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      const match = new RegExp(words.join('\\s+')).exec(text.slice(cursor));
      index = match ? cursor + match.index : -1;
      length = match?.[0].length ?? 0;
    }
    if (index === -1) {
      offsets.push(null);
      continue;
    }
    offsets.push({ start: index, end: index + length });
    cursor = index + length;
  }
  return offsets;
};

export const findBoundaryIndexAtTime = (
  boundaries: { offset: number }[],
  seconds: number,
): number => {
  const ticks = seconds * TICKS_PER_SECOND;
  let low = 0;
  let high = boundaries.length - 1;
  let result = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (boundaries[mid]!.offset <= ticks) {
      result = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return result;
};

// No word starts before the speech does. A forced aligner can still place the
// first word inside the leading silence, and its words run early by about the
// same amount throughout the clip, so shift them all by that lead. Otherwise
// the second word lights up as soon as the first becomes audible.
export const alignBoundariesToSpeech = <T extends { offset: number }>(
  boundaries: T[],
  speechStartSec: number,
): T[] => {
  const lead = Math.round(speechStartSec * TICKS_PER_SECOND) - (boundaries[0]?.offset ?? Infinity);
  if (!(lead > 0)) return boundaries;
  return boundaries.map((boundary) => ({ ...boundary, offset: boundary.offset + lead }));
};

// Extract the sub-range covering [start, end) of base.toString(). Walks the
// text nodes intersecting the base range, slicing partially-contained
// boundary nodes the same way Range stringification does.
export const getTextSubRange = (base: Range, start: number, end: number): Range | null => {
  if (start < 0 || end <= start) return null;
  const root = base.commonAncestorContainer;
  const doc = root.ownerDocument ?? (root as Document);
  // A TreeWalker never yields its root, which is the node itself when the
  // base range lies within a single text node.
  const textNodes = function* () {
    if (root.nodeType === Node.TEXT_NODE) {
      yield root;
      return;
    }
    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!isInertText(node)) yield node;
    }
  };
  let pos = 0;
  let startNode: Text | null = null;
  let startOffset = 0;
  for (const node of textNodes()) {
    if (!base.intersectsNode(node)) continue;
    const text = node as Text;
    const from = node === base.startContainer ? base.startOffset : 0;
    const to = node === base.endContainer ? base.endOffset : text.data.length;
    if (to <= from) continue;
    const len = to - from;
    if (!startNode && pos + len > start) {
      startNode = text;
      startOffset = from + (start - pos);
    }
    if (startNode && pos + len >= end) {
      const range = doc.createRange();
      range.setStart(startNode, startOffset);
      range.setEnd(text, from + (end - pos));
      return range;
    }
    pos += len;
  }
  return null;
};

// The spoken copy rewrites punctuation before synthesis (dash → comma, `...`
// and `……` → spaces, `*`/`·` → spaces), while the page keeps the book's own
// characters. Matching a spoken fragment literally fails on any paragraph with
// a dash and falls back to the whole parent mark. Normalise both sides with the
// same length-aware map so the fragment still lands on the exact page
// characters.
const normalizeHighlightText = (
  text: string,
): { text: string; starts: number[]; ends: number[] } => {
  let out = '';
  const starts: number[] = [];
  const ends: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (ch === '–' || ch === '—') {
      out += ',';
      starts.push(i);
      ends.push(i + 1);
    } else if (ch === '*' || ch === '·' || ch === '…') {
      out += ' ';
      starts.push(i);
      ends.push(i + 1);
    } else if (ch === '.') {
      let j = i;
      while (j < text.length && text[j] === '.') j += 1;
      if (j - i >= 3) {
        for (let k = 0; k < 3; k += 1) {
          out += ' ';
          starts.push(i);
          ends.push(j);
        }
      } else {
        for (let k = i; k < j; k += 1) {
          out += '.';
          starts.push(k);
          ends.push(k + 1);
        }
      }
      i = j - 1;
    } else {
      out += ch;
      starts.push(i);
      ends.push(i + 1);
    }
  }
  return { text: out, starts, ends };
};

/**
 * The sub-range of `base` matching a sounding fragment. Exact text first; if
 * the spoken copy no longer matches (normalised dashes, ellipses), both sides
 * are tried with punctuation normalised. Returns null when neither locates, so
 * callers keep the whole-sentence highlight instead of guessing.
 */
export const locateTextSubRange = (base: Range, fragment: string): Range | null => {
  if (!fragment) return null;
  // Use the same inert-excluding text the sub-range mapper walks, so a ruby
  // gloss / cfi-inert annotation before the fragment does not shift offsets.
  const sentence = rangeTextExcludingInert(base);
  const exact = sentence.indexOf(fragment);
  if (exact >= 0) return getTextSubRange(base, exact, exact + fragment.length);
  const haystack = normalizeHighlightText(sentence);
  const needle = normalizeHighlightText(fragment).text;
  if (!needle) return null;
  const at = haystack.text.indexOf(needle);
  if (at < 0) return null;
  const start = haystack.starts[at];
  const end = haystack.ends[at + needle.length - 1];
  if (start === undefined || end === undefined || end <= start) return null;
  return getTextSubRange(base, start, end);
};
