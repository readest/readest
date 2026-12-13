import * as CFI from 'foliate-js/epubcfi.js';
import { BookDoc } from '@/libs/document';
import { isMalformedLocationCfi } from '@/utils/cfi';
import { FoliateView } from '@/types/view';
import { getCFIFromXPointer } from '@/utils/xcfi';
import { KoSyncProgress } from '@/services/sync/KOSyncClient';

/**
 * True when a KOSync `progress` string is a CREngine XPointer — KOReader's
 * native position format, e.g. `/body/DocFragment[11]/body/div/p[3]/text().0`.
 *
 * Servers other than KOReader — notably Kavita's KOReader-compatible sync
 * endpoint — also emit `/body/DocFragment[...]` XPointers, and Readest resolves
 * every one of them the same way: through the XPointer's own `DocFragment[N]`.
 * A server's `percentage` never picks the section (see `getCFIFromXPointer`),
 * so no server sniffing is needed here.
 *
 * crengine reads FB2 natively, so an FB2 book's XPointer starts at its
 * FictionBook root instead: `/FictionBook/body[1]/section[3]/p[9]/text().322`,
 * and a MOBI book's at its HTML root: `/html/body/body/div[8]/p[152]/text().596`.
 * Newer crengine writes `[1]` on every first step, so the roots can also read
 * `/body[1]`, `/FictionBook[1]` and `/html[1]`.
 */
export const isXPointerProgress = (progress?: string): boolean =>
  !!progress &&
  ['/body', '/FictionBook', '/html/', '/html[1]/'].some((root) => progress.startsWith(root));

/** True when a remote position is an EPUB CFI, as Grimmory's own reader writes. */
export const isCfiProgress = (progress?: string): boolean =>
  !!progress && progress.startsWith('epubcfi(');

/**
 * True when a remote CFI starts on the page this device shows (`pageCfi` is
 * the visible range). Its fraction would sit a page before the page-end
 * percentage, so it is compared by position instead.
 */
type ParsedCfiPart = Array<{ index: number; offset?: number }>;

const isValidCollapsedCfi = (parsed: unknown): parsed is ParsedCfiPart[] => {
  if (!Array.isArray(parsed) || parsed.length === 0) return false;
  return parsed.every(
    (part) =>
      Array.isArray(part) &&
      part.length > 0 &&
      part.every(
        (step) =>
          step &&
          typeof step.index === 'number' &&
          Number.isFinite(step.index) &&
          (step.offset === undefined ||
            (typeof step.offset === 'number' && Number.isFinite(step.offset))),
      ),
  );
};

const hasSameStepIndices = (a: ParsedCfiPart[], b: ParsedCfiPart[]): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i]!.length !== b[i]!.length) return false;
    for (let j = 0; j < a[i]!.length; j++) {
      if (a[i]![j]!.index !== b[i]![j]!.index) return false;
    }
  }
  return true;
};

export const isCfiOnPage = (cfi: string, pageCfi: string): boolean => {
  if (!CFI.isCFI.test(cfi) || !CFI.isCFI.test(pageCfi)) return false;
  if (isMalformedLocationCfi(cfi) || isMalformedLocationCfi(pageCfi)) return false;
  try {
    const start = CFI.collapse(cfi);
    const pageStart = CFI.collapse(pageCfi);
    const pageEnd = CFI.collapse(pageCfi, true);
    const parsedStart = CFI.parse(start);
    const parsedPageStart = CFI.parse(pageStart);
    const parsedPageEnd = CFI.parse(pageEnd);
    if (
      !isValidCollapsedCfi(parsedStart) ||
      !isValidCollapsedCfi(parsedPageStart) ||
      !isValidCollapsedCfi(parsedPageEnd)
    ) {
      return false;
    }
    // An omitted character offset on a text node represents offset 0, which sits
    // before a page range that starts at a positive offset in the same text node.
    if (hasSameStepIndices(parsedStart, parsedPageStart)) {
      const startLast = parsedStart[parsedStart.length - 1]!.at(-1);
      const pageStartLast = parsedPageStart[parsedPageStart.length - 1]!.at(-1);
      if (
        startLast?.offset === undefined &&
        pageStartLast?.offset !== undefined &&
        pageStartLast.offset > 0
      ) {
        return false;
      }
    }
    return CFI.compare(start, pageStart) >= 0 && CFI.compare(start, pageEnd) <= 0;
  } catch {
    return false;
  }
};

/**
 * Remote reading completion as a 0–1 fraction suitable for
 * `view.goToFraction`, or `undefined` when the server reported no usable
 * percentage (missing, non-finite, or out of range).
 */
export const getRemoteFraction = (remote: KoSyncProgress): number | undefined => {
  const { percentage } = remote;
  if (typeof percentage !== 'number' || !Number.isFinite(percentage) || percentage <= 0) {
    return undefined;
  }
  return Math.min(percentage, 1);
};

/**
 * The 1-based page a remote fixed-layout position names. KOReader sends the
 * page number as `progress`; Grimmory sends only a percentage for progress
 * made in its own PDF reader (page / total), so the page comes from that.
 */
export const getRemotePage = (remote: KoSyncProgress, totalPages: number): number | undefined => {
  const page = parseInt(remote.progress ?? '', 10);
  if (!isNaN(page)) return page;
  const fraction = getRemoteFraction(remote);
  if (fraction === undefined || totalPages <= 0) return undefined;
  return Math.max(1, Math.round(fraction * totalPages));
};

/**
 * The total page count a remote fixed-layout position implies.
 *
 * KOReader reports `percentage = page / total` (1-based), but Kavita's
 * KOReader-compatible endpoint reports `percentage = (page - 1) / total`
 * (0-based, #7503): reading a Kavita report with the KOReader formula
 * doubles the total (2 / 0.09090909 = 22 for an 11-page PDF). A report from a
 * server that may be zero-based (`mayBeZeroBased`, Kavita) is read the
 * zero-based way only when that matches the local copy's total within a page
 * and better than the other reading; KOReader's page 2 of 22 has the same
 * numbers as Kavita's page 2 of 11, so the server decides first. Otherwise
 * `page / percentage` stands. Returns `undefined` when the percentage is
 * unusable.
 */
export const getRemoteTotalPages = (
  remotePage: number,
  remotePercentage: number,
  localTotalPages: number,
  mayBeZeroBased: boolean,
): number | undefined => {
  if (!Number.isFinite(remotePercentage) || remotePercentage <= 0) return undefined;
  const fromOneBased = Math.round(remotePage / remotePercentage);
  if (!mayBeZeroBased || localTotalPages <= 0) return fromOneBased;
  const fromZeroBased = Math.round((remotePage - 1) / remotePercentage);
  const zeroBasedDiff = Math.abs(fromZeroBased - localTotalPages);
  return zeroBasedDiff <= 1 && zeroBasedDiff < Math.abs(fromOneBased - localTotalPages)
    ? fromZeroBased
    : fromOneBased;
};

/**
 * Outcome of resolving a remote KOReader position against the LOCAL book.
 *
 * The distinction between `unresolved` and `not-xpointer` is critical for
 * conflict detection (see {@link decideRemoteConflict}):
 *
 * - `resolved`     — the XPointer maps to a local position; `fraction` is an
 *                    apples-to-apples value comparable to Readest's progress.
 * - `unresolved`   — the progress IS a KOReader XPointer (or a CFI) but couldn't be
 *                    converted to a local position (conversion threw, or the
 *                    CFI resolves to no local progress). This is common on iOS
 *                    (WKWebView) and is often a symptom of the DocFragment↔spine
 *                    drift (Bug A). It is NOT the same as "no conflict".
 * - `not-xpointer` — the server reported progress in a format Readest can't
 *                    resolve positionally (e.g. Kavita). The reported
 *                    percentage is the only comparable signal.
 */
export type RemoteFractionResolution =
  | { status: 'resolved'; fraction: number }
  | { status: 'unresolved' }
  | { status: 'not-xpointer' };

export type RemotePositionResolution =
  | { status: 'resolved'; fraction: number; cfi?: string }
  | { status: 'unresolved'; cfi?: string }
  | { status: 'not-xpointer' };

/**
 * Resolves a remote KOReader position to a 0–1 progress fraction expressed in
 * the LOCAL book's pagination terms, reporting WHY it couldn't when it fails.
 *
 * KOReader and Readest paginate differently, so the server-reported
 * `percentage` is not directly comparable to Readest's own progress. When the
 * remote position is a CREngine XPointer we convert it to a local CFI and ask
 * the view for the equivalent fraction, giving an apples-to-apples value.
 *
 * Callers must treat `unresolved` differently from `not-xpointer`: a KOReader
 * XPointer that failed to resolve must never be assumed to match the local
 * position just because the (incomparable) percentages happen to line up.
 */
export const resolveRemoteLocalPosition = async (
  remote: KoSyncProgress,
  view: FoliateView,
  bookDoc: BookDoc,
): Promise<RemotePositionResolution> => {
  const isCfi = isCfiProgress(remote.progress);
  if (!isCfi && !isXPointerProgress(remote.progress)) return { status: 'not-xpointer' };
  let cfi: string | undefined = isCfi ? remote.progress : undefined;
  try {
    if (!isCfi) {
      // Resolve against the XPointer's own spine section; the converter loads the
      // correct off-screen document when it differs from the primary view.
      const content = view.renderer
        .getContents()
        .find((x) => x.index === view.renderer.primaryIndex);
      cfi = await getCFIFromXPointer(remote.progress!, content?.doc, content?.index, bookDoc);
    }
    if (!cfi) return { status: 'unresolved' };
    const progress = await view.getCFIProgress(cfi);
    const fraction = progress?.fraction;
    if (typeof fraction !== 'number' || !Number.isFinite(fraction)) {
      return { status: 'unresolved', cfi };
    }
    return { status: 'resolved', fraction, cfi };
  } catch (error) {
    console.error('Failed to resolve remote progress to a local fraction', error);
    return { status: 'unresolved', cfi };
  }
};

export const resolveRemoteLocalFraction = async (
  remote: KoSyncProgress,
  view: FoliateView,
  bookDoc: BookDoc,
): Promise<RemoteFractionResolution> => {
  const resolution = await resolveRemoteLocalPosition(remote, view, bookDoc);
  return resolution.status === 'resolved'
    ? { status: 'resolved', fraction: resolution.fraction }
    : { status: resolution.status };
};

/**
 * Backwards-compatible helper: the local fraction, or `undefined` when the
 * remote position couldn't be resolved for any reason. Prefer
 * {@link resolveRemoteLocalFraction} when the failure reason matters.
 */
export const getRemoteLocalFraction = async (
  remote: KoSyncProgress,
  view: FoliateView,
  bookDoc: BookDoc,
): Promise<number | undefined> => {
  const resolution = await resolveRemoteLocalFraction(remote, view, bookDoc);
  return resolution.status === 'resolved' ? resolution.fraction : undefined;
};

/** Decision on whether a remote position conflicts with the local one. */
export interface RemoteConflictDecision {
  /** Whether to surface the conflict prompt (and hold off auto-push). */
  showConflictDetails: boolean;
  /** The 0–1 value used for the remote side of the comparison/preview. */
  comparePercentage: number;
}

/**
 * Decides whether a remote reflowable position conflicts with the local one.
 *
 * The core fix for #5065: an `unresolved` KOReader XPointer must NEVER be
 * assimilated to "no conflict" by comparing KOReader's percentage (from its own
 * CREngine pagination) against Readest's. Those percentages are not comparable,
 * so a coincidental match previously suppressed the prompt entirely — the
 * remote position was never applied and auto-push then clobbered it with the
 * stale local position. Failure to resolve ≠ absence of conflict: we surface
 * the prompt so the user decides and the reader stays in a conflict state,
 * which blocks the auto-push that would otherwise overwrite the remote side.
 */
export const decideRemoteConflict = (
  resolution: RemoteFractionResolution,
  localPercentage: number,
  remotePercentage: number,
  threshold: number,
): RemoteConflictDecision => {
  switch (resolution.status) {
    case 'resolved':
      // Apples-to-apples: both sides are expressed in Readest's pagination.
      return {
        showConflictDetails: Math.abs(localPercentage - resolution.fraction) > threshold,
        comparePercentage: resolution.fraction,
      };
    case 'unresolved':
      // Can't compare a KOReader XPointer's percentage to Readest's — treat as
      // a conflict so the position is never silently dropped or overwritten.
      return { showConflictDetails: true, comparePercentage: remotePercentage };
    case 'not-xpointer':
      // Non-KOReader server (e.g. Kavita): the percentage is the only
      // comparable signal we have, so compare against it directly.
      return {
        showConflictDetails: Math.abs(localPercentage - remotePercentage) > threshold,
        comparePercentage: remotePercentage,
      };
  }
};
