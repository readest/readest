import type { ViewSettings } from '@/types/book';
import { footerAtBottom } from './footerBand';

// Card height of the TTS mini player (h-14). See getTTSMiniPlayerClearance for
// when the reader text reserves a band of this height.
export const TTS_MINI_PLAYER_HEIGHT = 56;

// 64px mobile nav bar / 52px desktop footer bar, plus an 8px gap.
const ABOVE_MOBILE_BAR = 72;
const ABOVE_DESKTOP_BAR = 60;
const PANEL_GAP = 8;
const BASE_OFFSET = 16;

/**
 * Bottom offset (px) of the TTS mini player, excluding the safe-area inset
 * (applied separately as margin-bottom). The card stacks above whatever
 * occupies the bottom edge:
 *   - the bottom bar while it is shown (hoveredBookKey === bookKey), or the
 *     expanded action panel above it (panelTopOffset: measured distance from
 *     the bottom edge to the open panel's top, safe-area margin excluded)
 *   - the Paragraph Mode bar while it shows (paragraphBarOffset: measured
 *     distance from the bottom edge to the bar's top, safe-area margin
 *     excluded)
 *   - the footer info band / floating pills once the bar is dismissed
 *   - otherwise a 16px resting offset above the bottom edge
 *
 * Under the 'minimal' card the footer info always shows: the card's clearance
 * keeps the pages of a scrolled fixed-layout book off it (see ProgressBar).
 */
export const getTTSMiniPlayerBottomOffset = (
  viewSettings: ViewSettings,
  {
    barVisible = false,
    usesMobileBar = false,
    panelTopOffset = 0,
    paragraphBarOffset = 0,
    isFixedLayout = false,
  } = {},
): number => {
  if (paragraphBarOffset > 0) {
    return Math.max(BASE_OFFSET, paragraphBarOffset + PANEL_GAP);
  }
  if (barVisible) {
    const aboveBar = usesMobileBar ? ABOVE_MOBILE_BAR : ABOVE_DESKTOP_BAR;
    return Math.max(aboveBar, panelTopOffset + PANEL_GAP);
  }
  return footerAtBottom(viewSettings, isFixedLayout && viewSettings.ttsPlayerStyle !== 'minimal')
    ? Math.max(viewSettings.marginBottomPx, BASE_OFFSET)
    : BASE_OFFSET;
};

/**
 * Band of book text (px) kept clear for the mini player while a TTS session is
 * active, measured at the card's resting position (bottom bar dismissed).
 * FoliateViewer consumes it via applyMarginAndGap.
 *
 * Only the 'minimal' card earns one. The 'full' card follows the toolbar and
 * auto-hides with it (#5310), so a permanent reservation would cost a line of
 * text for a card that is off screen most of the session; it overlaps the text
 * during its brief visible window instead, exactly as the toolbars do.
 */
export const getTTSMiniPlayerClearance = (
  viewSettings: ViewSettings,
  safeAreaBottom: number,
): number => {
  if (viewSettings.ttsPlayerStyle !== 'minimal') return 0;
  return getTTSMiniPlayerBottomOffset(viewSettings) + TTS_MINI_PLAYER_HEIGHT + safeAreaBottom;
};

/**
 * Bottom offset (px), excluding the safe-area inset, of the row JumpReturn and
 * WholePageButton share. It clears the footer or the 'minimal' card, the 52px
 * at the bottom that bring up the desktop footer bar, and either card while it
 * rides above the bottom bar.
 */
export const getFloatingRowOffset = (
  viewSettings: ViewSettings | null | undefined,
  { ttsEnabled = false, barVisible = false },
): number => {
  if (!viewSettings) return 56;
  const footer = footerAtBottom(viewSettings) ? viewSettings.marginBottomPx : 0;
  const player = ttsEnabled ? getTTSMiniPlayerClearance(viewSettings, 0) : 0;
  const raised = ttsEnabled && barVisible ? ABOVE_MOBILE_BAR + TTS_MINI_PLAYER_HEIGHT : 0;
  return Math.max(footer + 56, player + 56, raised + PANEL_GAP);
};
