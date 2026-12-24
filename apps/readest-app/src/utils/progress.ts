import { collectAllTocItems } from '@/services/nav/grouping';
import { localizeNumber } from './number';
import type { BookProgress } from '@/types/book';
import type { TOCItem } from '@/libs/document';

interface ChapterTickSource {
  getSectionFractions: () => number[];
  resolveNavigation: (href: string) => { index?: number } | null | undefined;
}

/**
 * Reading-fraction positions (0..1) of chapter boundaries for the sticky
 * progress bar's tick marks. Each TOC entry's href is resolved to its spine
 * section index, then mapped to that section's start fraction (the same
 * size-domain as the bar fill). Ticks at the book start/end are dropped and
 * duplicates collapsed, so multiple TOC entries inside one spine file yield a
 * single tick. The first and last remaining ticks are also dropped so they
 * never crowd the bar's rounded ends.
 */
export function getChapterTickFractions(
  view: ChapterTickSource | null | undefined,
  toc: TOCItem[] | null | undefined,
  comic = false,
): number[] {
  if (!view || !toc?.length) return [];
  const sectionFractions = view.getSectionFractions();
  if (!sectionFractions?.length) return [];
  // sectionFractions = [0, ...interior boundaries..., 1]; section `i` starts at
  // sectionFractions[i]. Keep interior starts only (1 .. length-2).
  const lastIndex = sectionFractions.length - 1;
  const ticks = new Set<number>();
  // Comic pages and folders already carry their page index. Like resolveHref,
  // take the first occurrence when an archive repeats a name.
  const seen = comic ? new Set<string>() : undefined;
  for (const { href, index: page } of collectAllTocItems(toc)) {
    if (!href || seen?.has(href)) continue;
    seen?.add(href);
    const index = comic && page != null ? page : view.resolveNavigation(href)?.index;
    if (typeof index === 'number' && index >= 1 && index < lastIndex) {
      ticks.add(sectionFractions[index]!);
    }
  }
  return [...ticks].sort((a, b) => a - b).slice(1, -1);
}

export function formatProgress(
  current: number | undefined,
  total: number | undefined,
  template: string,
  localize: boolean = false,
  language: string = 'en',
  fractionDigits: number = 1,
): string {
  if (current !== undefined && total !== undefined && total > 0 && current >= 0) {
    const currentStr = localize ? localizeNumber(current + 1, language, true) : String(current + 1);
    const totalStr = localize ? localizeNumber(total, language, true) : String(total);
    return template
      .replace('{current}', currentStr)
      .replace('{total}', totalStr)
      .replace(
        '{percent}',
        (((current + 1) / total) * 100).toFixed(
          current + 1 < total && total > 100 ? fractionDigits : 0,
        ),
      );
  } else {
    return '';
  }
}

/**
 * The '{percent}%' readout driven by the continuous reading fraction instead
 * of the page pair. The pair is foliate's location estimate floored to a
 * size-per-location grid, so a percent derived from it stays put for several
 * page turns and always reads low by up to one grid cell; the fraction is the
 * same position before that flooring (chapter-local layout interpolated,
 * section sizes byte-weighted). The display semantics are unchanged: still the
 * book-level percent, with the same decimals rule as formatProgress (one
 * decimal only mid-book on books with more than 100 locations, integer
 * elsewhere, exactly 100% on the last page). Before the first relocate has
 * populated `fraction`, falls back to the pair-based percent.
 *
 * Reflowable books only: for fixed-layout books foliate weights `fraction` by
 * section byte size (image sizes in a CBZ), so callers pass `undefined` there
 * to keep the page-count percent.
 */
export function formatProgressPercent(
  fraction: number | undefined,
  current: number | undefined,
  total: number | undefined,
  localize: boolean = false,
  language: string = 'en',
  fractionDigits: number = 1,
): string {
  if (total === undefined || total <= 0) return '';
  if (fraction === undefined || !Number.isFinite(fraction)) {
    return formatProgress(current, total, '{percent}%', localize, language, fractionDigits);
  }
  const atEnd = current !== undefined && current + 1 >= total;
  if (atEnd) return '100%';
  const digits = total > 100 ? fractionDigits : 0;
  // Only the last page reads 100%: cap below it so rounding (e.g. 99.96 at one
  // decimal) cannot print "100.0%" a page early.
  const maxPercent = 100 - 10 ** -digits;
  const percent = Math.min(maxPercent, Math.max(0, fraction * 100));
  return `${percent.toFixed(digits)}%`;
}

export interface ReferencePageItem {
  label?: string;
  index?: number;
  subitems?: ReferencePageItem[] | null;
}

export interface ReferencePageInfo {
  current: string;
  total: number;
}

export const collectLabels = (items: ReferencePageItem[]): string[] =>
  items.flatMap((item) => [
    item.label?.trim() ?? '',
    ...(item.subitems?.length ? collectLabels(item.subitems) : []),
  ]);

const estimatePage = (fraction: number, total: number) =>
  Math.min(total, Math.max(1, Math.ceil(fraction * total)));

/**
 * Resolve the physical-book page info shown by the 'reference' progress style.
 * Prefers the book's own page list (EPUB page-list nav / NCX pageList); when
 * the book has none, maps the reading fraction linearly onto a user-entered
 * page count. Returns null when neither source is available.
 */
export function getReferencePageInfo({
  pageList,
  pageItem,
  fraction,
  referencePageCount,
}: {
  pageList?: ReferencePageItem[] | null;
  pageItem?: ReferencePageItem | null;
  fraction: number;
  referencePageCount?: number;
}): ReferencePageInfo | null {
  if (pageList?.length) {
    const labels = collectLabels(pageList).filter(Boolean);
    // PDF page lists contain one top-level entry per physical page and retain
    // its zero-based index. Their labels can restart or switch numbering
    // systems, so the physical count is authoritative. EPUB page lists are
    // semantic anchors instead; keep their highest-numeric-label behavior
    // because they can be sparse and may end in a non-numeric index page.
    const hasPhysicalPageIndexes = pageList.every((item, index) => item.index === index);
    const numericLabels = labels.filter((label) => /^\d+$/.test(label));
    const total = hasPhysicalPageIndexes
      ? pageList.length
      : numericLabels.length
        ? Math.max(...numericLabels.map(Number))
        : labels.length;
    const current = pageItem?.label?.trim() || String(estimatePage(fraction, total));
    return { current, total };
  }
  if (referencePageCount && referencePageCount > 0) {
    return {
      current: String(estimatePage(fraction, referencePageCount)),
      total: referencePageCount,
    };
  }
  return null;
}

/**
 * Merge policy for the user-entered reference page count (issue #5716).
 *
 * The count stands in for a page list the book doesn't ship, so it describes
 * the BOOK — its print edition — not this screen. That makes it the one
 * `viewSettings` key that has to cross devices, and both sync backends call
 * this so the two can never drift apart: `useProgressSync.applyRemoteProgress`
 * for the Readest cloud, `mergeBookConfig` for the file-sync providers.
 *
 * A device with no count always adopts a peer's, regardless of which config is
 * newer — the common case is that the peer typed the count first and this
 * device has simply read the book more recently. When both sides carry one the
 * newer config wins.
 *
 * `remoteIsNewer` must be a STRICT `remote > local` comparison, so an equal
 * timestamp keeps the local count. Both callers have to derive it the same way
 * or the two backends pick different winners for the same pair of configs; a
 * tie is ordinary rather than rare, because a remote-wins merge copies the
 * remote `updatedAt` onto the local config.
 *
 * A missing remote count never clears a local one. Neither wire can tell
 * "the user cleared it" from "written by a client that predates this merge"
 * (`serializeConfig` drops every setting equal to the global default, and the
 * default is 0), and silently wiping a number the user typed is the worse
 * failure. The cost is that clearing the count doesn't propagate; the user
 * re-clears it on the other device.
 */
export const resolveReferencePageCount = (
  local: number | undefined,
  remote: number | undefined,
  remoteIsNewer: boolean,
): number => {
  if (!remote || remote <= 0) return local ?? 0;
  if (!local || local <= 0) return remote;
  return remoteIsNewer ? remote : local;
};

export function formatNumber(
  number: number | undefined,
  localize: boolean = false,
  language: string = 'en',
): string {
  if (number === undefined || number < 0) {
    return '';
  }
  return localize ? localizeNumber(number, language) : String(number);
}

/** Logical location where the current TOC chapter ends, including chapters sharing a spine file. */
export function getChapterEndLocation(
  progress: BookProgress | null | undefined,
  toc: TOCItem[] | null | undefined,
): number | undefined {
  if (!progress || !toc?.length) return undefined;
  const flatten = (items: TOCItem[]): TOCItem[] =>
    items.flatMap((item) => [item, ...flatten(item.subitems ?? [])]);
  const items = flatten(toc);
  const index = items.findIndex((item) => item.href === progress.sectionHref);
  const start = items[index]?.location?.current;
  if (index < 0 || start === undefined) return undefined;
  const next = items
    .slice(index + 1)
    .find((item) => !item.location || item.location.current > start);
  // Use the spine fallback until the next chapter's navigation location is baked.
  if (next && !next.location) return undefined;
  return Math.min(next?.location?.current ?? progress.pageinfo.total, progress.pageinfo.total);
}
