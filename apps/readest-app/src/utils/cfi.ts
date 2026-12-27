import * as CFI from 'foliate-js/epubcfi.js';
import type { BookNote } from '@/types/book';
import type { BookDoc } from '@/libs/document';

const unwrapCfi = (cfi: string): string => {
  const match = cfi.match(/^epubcfi\((.+)\)$/);
  return match ? match[1]! : cfi;
};

const CFI_STEP_DELIMITERS = new Set(['/', '!', ':', '[', ',', '@', '~']);

const isCfiPrefix = (cfiInner: string, locationInner: string): boolean => {
  if (!locationInner || !cfiInner.startsWith(locationInner)) return false;
  if (cfiInner.length === locationInner.length) return true;
  return CFI_STEP_DELIMITERS.has(cfiInner[locationInner.length]!);
};

export function isCfiInLocation(cfi: string, location: string | null | undefined): boolean {
  if (!cfi || !location) return false;
  if (cfi === location) return true;
  if (isCfiPrefix(unwrapCfi(cfi), unwrapCfi(location))) return true;

  const start = CFI.collapse(location);
  const end = CFI.collapse(location, true);

  try {
    return CFI.compare(cfi, start) >= 0 && CFI.compare(cfi, end) <= 0;
  } catch (err) {
    console.warn('Failed to compare CFIs', { cfi, location, error: err });
    return false;
  }
}

// Whether a live bookmark falls on the page at this location.
export const isLocationBookmarked = (
  booknotes: BookNote[] | undefined,
  location: string | null | undefined,
): boolean =>
  (booknotes ?? []).some(
    (booknote) =>
      booknote.type === 'bookmark' &&
      !booknote.deletedAt &&
      isCfiInLocation(booknote.cfi, location),
  );

/**
 * Batch variant of {@link isCfiInLocation}. The standalone function calls
 * `CFI.collapse(location)` twice on every invocation — that's two CFI
 * parses plus the prefix dance in `unwrapCfi`. When the reader hooks
 * (useBooknotesNav, useSearchNav) loop over hundreds of annotations or
 * search hits per page turn, those redundant parses add up to a real
 * fraction of main-thread time (visible as `c` and the anonymous
 * `parse` callback in Bottom-Up profiles of the foliate `epubcfi.js`
 * chunk).
 *
 * `createCfiLocationMatcher(location)` collapses the location once and
 * returns a `matches(cfi)` predicate that reuses the cached bounds for
 * every call. Use it whenever you're iterating a list of CFIs against
 * the same `currentLocation`.
 */
export function createCfiLocationMatcher(
  location: string | null | undefined,
): (cfi: string) => boolean {
  if (!location) return () => false;

  // Pre-unwrap the location once for the cheap prefix match below.
  const unwrappedLocation = unwrapCfi(location);

  // Collapse once. If collapse throws on a malformed location the
  // matcher degrades to the cheap equality / prefix branch only —
  // matching the failure mode of the original isCfiInLocation, which
  // would also bail via the catch block on a bad compare input.
  let start: string | null = null;
  let end: string | null = null;
  try {
    start = CFI.collapse(location);
    end = CFI.collapse(location, true);
  } catch (err) {
    console.warn('Failed to collapse location for matcher', { location, error: err });
  }

  return (cfi: string): boolean => {
    if (!cfi) return false;
    if (cfi === location) return true;
    if (isCfiPrefix(unwrapCfi(cfi), unwrappedLocation)) return true;
    if (start === null || end === null) return false;
    try {
      return CFI.compare(cfi, start) >= 0 && CFI.compare(cfi, end) <= 0;
    } catch (err) {
      console.warn('Failed to compare CFIs', { cfi, location, error: err });
      return false;
    }
  };
}

/**
 * Binary search a sorted CFI array to find the nearest CFI to a location.
 * Returns the CFI of the item just before or at the location.
 */
export function findNearestCfi(
  sortedCfis: string[],
  location: string | null | undefined,
): string | null {
  if (!location) return null;

  // `CFI.compare` dereferences both arguments, so a hole in the array throws.
  // A booknote whose stored `cfi` is NULL round-trips through sync as a literal
  // null despite BookNote.cfi being typed `string`, and this runs inside a
  // render-phase useMemo — an unguarded throw here reaches the app error
  // boundary and replaces the whole reader with the crash screen.
  const cfis = sortedCfis.filter((cfi) => typeof cfi === 'string' && cfi.length > 0);
  if (cfis.length === 0) return null;

  const target = CFI.collapse(location);
  let lo = 0;
  let hi = cfis.length;

  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (CFI.compare(cfis[mid]!, target) <= 0) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }

  // lo is the first index where cfi > target
  // The nearest item at or before target is lo - 1
  if (lo === 0) return cfis[0]!;
  if (lo >= cfis.length) return cfis[cfis.length - 1]!;
  return cfis[lo - 1]!;
}

/**
 * Detect a degenerate range CFI whose start or end path is empty — e.g.
 * `epubcfi(/6/24!/4,,/20/1:58)`. These were produced by the cfi-inert skip-link
 * bug (fixed in foliate 569cc06): the visible-range start/end anchored on an
 * injected a11y skip-link, foliate dropped that inert step, and the range
 * silently collapsed to the section boundary. Such a CFI resolves to a
 * section-spanning range that navigates to the wrong end of the section, so a
 * synced/saved location matching this shape should be discarded rather than
 * trusted. Well-formed point and range CFIs return false.
 */
export function isMalformedLocationCfi(cfi: string): boolean {
  try {
    const parts = CFI.parse(cfi);
    if (!parts.parent) return false;
    const isEmptyPath = (segment: unknown): boolean =>
      Array.isArray(segment) &&
      segment.every((group) => Array.isArray(group) && group.length === 0);
    // The bug left the body as the parent. Below it, an empty start is the start
    // of the block that the page begins and ends in.
    const isInBody = parts.parent.at(-1).length <= 1;
    return (isInBody && isEmptyPath(parts.start)) || isEmptyPath(parts.end);
  } catch {
    return false;
  }
}

export function getIndexFromCfi(cfi: string): number | null {
  try {
    const parts = CFI.parse(cfi);
    return CFI.fake.toIndex((parts.parent ?? parts).shift());
  } catch {
    return null;
  }
}

/**
 * The index of the section a CFI points into. It is the CFI's spine step, except
 * in a feed, whose CFIs carry a stable slot for their article: only the book
 * knows where that is, and gives -1 for an article it doesn't have.
 */
export const getSectionIndex = (book: BookDoc | null | undefined, cfi: string): number | null => {
  const step = getIndexFromCfi(cfi);
  return step !== null && book?.sections && step >= book.sections.length
    ? (book.resolveCFI?.(cfi)?.index ?? step)
    : step;
};

/**
 * Extract the EPUB CFI "spine prefix" — the portion that identifies the
 * spine item (chapter / section) without descending into the in-document
 * path.
 *
 * EPUB CFI form: `epubcfi(<spine-path>!<inside-path>)` or
 * `epubcfi(<spine-path>)`. The spine path uniquely identifies which
 * chapter the CFI lives in; everything past `!` is intra-chapter.
 *
 * Returns the unwrapped spine prefix (no `epubcfi(...)` wrapper) suitable
 * for bucketing CFIs by chapter. Returns null for inputs that aren't
 * recognisably a CFI — callers should use this as a hint and fall back
 * to the full range matcher when the prefix is missing.
 *
 * Examples:
 *   'epubcfi(/6/24!/4/2:5)' → '/6/24'
 *   'epubcfi(/6/12)'        → '/6/12'
 *   'not a cfi'             → null
 *
 * This is a pure string operation — no CFI.parse round-trip, so it's
 * cheap enough to call once per booknote when bucketing.
 */
export function getCfiSpinePrefix(cfi: string | null | undefined): string | null {
  if (!cfi) return null;
  const match = cfi.match(/^epubcfi\((.+)\)$/);
  if (!match) return null;
  const inner = match[1]!;
  const bang = inner.indexOf('!');
  return bang === -1 ? inner : inner.slice(0, bang);
}

// The nearest ancestor a CFI indexes a node in: a cfi-skip wrapper takes no
// step of its own, so its text shares one chunk with the text around it.
const cfiParent = (node: Node): Element | null => {
  let parent = node.parentElement;
  while (parent?.hasAttribute('cfi-skip')) parent = parent.parentElement;
  return parent;
};

/**
 * A CFI offset where two text nodes of one chunk meet reads back as the end of
 * the first node. That happens where a cfi-skip wrapper opens, such as the
 * quote spans of Dialogue Highlighting. The spot holds the same text, but it
 * sorts before whatever starts in the second node, so a TTS from() seeded with
 * it picks the sentence before one that opens with a quote. Move such a start
 * into the next text node; any other range comes back unchanged.
 */
export function startInNextText(range: Range): Range {
  const node = range.startContainer;
  if (node.nodeType !== Node.TEXT_NODE || range.startOffset < (node as Text).length) return range;
  const doc = node.ownerDocument!;
  const walker = doc.createTreeWalker(doc.documentElement, NodeFilter.SHOW_TEXT);
  walker.currentNode = node;
  let next = walker.nextNode();
  while (next && !(next as Text).length) next = walker.nextNode();
  if (!next || cfiParent(next) !== cfiParent(node)) return range;
  const moved = range.cloneRange();
  moved.setStart(next, 0);
  return moved;
}
