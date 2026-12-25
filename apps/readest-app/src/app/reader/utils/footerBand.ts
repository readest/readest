import type { ViewSettings } from '@/types/book';
import { getInsetEdges } from '@/utils/grid';

/** Radii (px) of the rounded screen corners a book cell meets at its top or bottom. */
export interface CornerRadii {
  left: number;
  right: number;
}

export const NO_CORNERS: CornerRadii = { left: 0, right: 0 };

/**
 * Whether the footer currently displays any info widget, mirroring the
 * per-widget gating in ProgressBar.
 */
export const footerInfoVisible = (viewSettings: ViewSettings): boolean =>
  !!(
    viewSettings.showRemainingTime ||
    viewSettings.showRemainingPages ||
    viewSettings.showProgressInfo ||
    viewSettings.showCurrentTime ||
    viewSettings.showCurrentBatteryStatus
  );

/**
 * Whether the footer occupies the bottom edge of the page (its marginBottomPx
 * strip), so overlays anchored there must sit above it. In vertical books the
 * footer is a side column instead, and over the pages of a vertically scrolled
 * fixed-layout book it hides (isPageOverflowing) unless it has its own band.
 */
export const footerAtBottom = (viewSettings: ViewSettings, isFixedLayout = false): boolean =>
  viewSettings.showFooter &&
  !viewSettings.vertical &&
  (footerInfoVisible(viewSettings) || viewSettings.showStickyProgressBar) &&
  (!isFixedLayout ||
    !viewSettings.scrolled ||
    viewSettings.scrolledDirection === 'horizontal' ||
    footerReservesBand(viewSettings));

/**
 * Inline padding (px) the footer or header needs so its text keeps clear of a
 * rounded screen corner of `radius` px, given the distance (px) of the text's
 * outermost point from the screen's bottom or top. At height h the corner arc reaches
 * R - sqrt(R^2 - (R - h)^2) px inward; a small gap is added on top. Zero when
 * there is no corner or the text sits above the arc.
 */
export const getCornerClearance = (radius: number, textEdge: number): number => {
  if (radius <= 0 || textEdge >= radius) return 0;
  const gap = 4;
  const rise = radius - Math.max(0, textEdge);
  return radius - Math.sqrt(radius * radius - rise * rise) + gap;
};

/**
 * The rounded bottom (or top) corners a book cell shares with the screen. Only
 * cells on that row meet them, and only on their outer side: next to another
 * book the edge sits mid-screen.
 */
export const getCellCornerRadii = (
  index: number,
  count: number,
  aspectRatio: number,
  radius: number,
  rtl = false,
  edge: 'top' | 'bottom' = 'bottom',
): CornerRadii => {
  const { right, left, [edge]: meets } = getInsetEdges(index, count, aspectRatio, rtl);
  return {
    left: meets && left ? radius : 0,
    right: meets && right ? radius : 0,
  };
};

/**
 * Whether the book layout must reserve the full-width bottom band
 * (marginBottomPx of page margin / scroll padding) for the footer.
 *
 * The band used to be reserved whenever Show Footer was on, which read as a
 * "solid bar" across the bottom of the screen: scrolled text clipped hard at
 * its edge, and it lingered even when the footer had nothing to show. Now:
 *   - the sticky progress bar (always-visible, display-only) keeps its band
 *   - scrolled mode reserves it only with Solid Footer on (#6793); otherwise
 *     the info floats over the text in shrink-wrapped pills (see ProgressBar)
 *     instead of a full-width strip
 *   - paginated mode, and scrolled mode with Solid Footer on, reserve it only
 *     while some info actually renders
 */
export const footerReservesBand = (viewSettings: ViewSettings): boolean => {
  if (!viewSettings.showFooter) return false;
  if (viewSettings.showStickyProgressBar) return true;
  if (viewSettings.scrolled && !viewSettings.solidScrolledFooter) return false;
  return footerInfoVisible(viewSettings);
};
