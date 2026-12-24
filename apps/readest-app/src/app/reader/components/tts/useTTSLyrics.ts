import { useCallback, useEffect, useRef, useState } from 'react';
import { eventDispatcher } from '@/utils/event';

// `sheet` names the document the lines come from: a section read in chunks
// has one sheet per chunk, under the same section index.
export type TTSLyrics = {
  sectionIndex: number;
  sheet?: number;
  lines: string[];
  // Real foliate mark name per line, for fragment-level highlighting.
  markNames?: string[];
};

// The spoken line moves on sentence boundaries and 'tts-position' delivers
// those, so this poll is only a backstop for a position event missed while the
// sheet was closed. The setter bails on an unchanged value, so a quiet session
// re-renders nothing — which is what keeps this affordable on e-ink.
const STATE_POLL_MS = 500;

// The lyric view renders the whole section so its scroll geometry is measured
// rather than estimated. A chapter is the natural unit for that; a whole book
// imported as one section is not, and past this the player keeps its cover.
export const LYRIC_MAX_LINES = 2000;

// Stable identity: the view re-measures its whole scroll geometry whenever the
// line array changes, and a fresh [] every render would do that forever.
const NO_LINES: string[] = [];

type UseTTSLyricsOptions = {
  bookKey: string;
  // False for engines with no sentence alignment: nothing is fetched or polled.
  enabled: boolean;
  onGetLyrics: () => Promise<TTSLyrics | null>;
  onGetActiveIndex: () => number;
  onGetActiveMark?: () => string;
  // A change here forces a reload. The sheet passes the role config signature
  // so a dialogue review / AI recognition fix (which changes speakerBlocks) refreshes labels
  // without needing a chapter turn.
  reloadKey?: string;
};

// Section transcript + live position for the Read Aloud lyric view (#5755).
// `unavailable` stays false until a load actually comes back empty (or too
// long), so the player commits to the lyric layout up front and only falls
// back to the cover for the sections that genuinely have no sheet to show.
export const useTTSLyrics = ({
  bookKey,
  enabled,
  onGetLyrics,
  onGetActiveIndex,
  onGetActiveMark,
  reloadKey,
}: UseTTSLyricsOptions) => {
  const [lyrics, setLyrics] = useState<TTSLyrics | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  // The spoken mark name (e.g. "12~1") tells the lyric sheet which FRAGMENT is
  // sounding, not just which sentence. Polled with the same timer as the index
  // and only when a getter is supplied, so single-role sessions pay nothing.
  const [activeMark, setActiveMark] = useState('');
  const loadingRef = useRef(false);
  const reloadWantedRef = useRef(false);

  const loadLyrics = useCallback(async () => {
    if (loadingRef.current) {
      // A chapter turned while the previous fetch was still out. Dropping the
      // request would leave the previous chapter's lines (or the cover) up
      // until the next sentence boundary happened to ask again, so queue it.
      reloadWantedRef.current = true;
      return;
    }
    loadingRef.current = true;
    try {
      do {
        reloadWantedRef.current = false;
        try {
          const next = await onGetLyrics();
          const usable = !!next && next.lines.length > 0 && next.lines.length <= LYRIC_MAX_LINES;
          setUnavailable(!usable);
          setLyrics((prev) =>
            // Identity matters: a new array re-measures the whole list.
            prev &&
            next &&
            prev.sectionIndex === next.sectionIndex &&
            prev.sheet === next.sheet &&
            prev.lines.length === next.lines.length &&
            // Mark names are block-scoped and can change when lines are the
            // same length; dropping them would break fragment highlighting.
            (prev.markNames?.join('\u0000') ?? '') === (next.markNames?.join('\u0000') ?? '')
              ? prev
              : usable
                ? next
                : null,
          );
        } catch {
          // A transcript that cannot be read is a section with no sheet to
          // show: fall back to the cover rather than leaving the lyric layout
          // standing over nothing (and leaving the rejection unhandled).
          setUnavailable(true);
          setLyrics(null);
        }
        // Bounded by the number of chapter changes that actually queued up:
        // each pass clears the flag before fetching, so only a change that
        // arrived during THAT fetch runs another.
      } while (reloadWantedRef.current);
    } finally {
      loadingRef.current = false;
    }
  }, [onGetLyrics]);

  useEffect(() => {
    if (!enabled) return;
    void loadLyrics();
  }, [enabled, loadLyrics, reloadKey]);

  const refreshState = useCallback(() => {
    const next = onGetActiveIndex();
    setActiveIndex((prev) => (prev === next ? prev : next));
    if (onGetActiveMark) {
      const mark = onGetActiveMark();
      setActiveMark((prev) => (prev === mark ? prev : mark));
    }
  }, [onGetActiveIndex, onGetActiveMark]);

  const sectionIndex = lyrics?.sectionIndex;
  const sheet = lyrics?.sheet;
  useEffect(() => {
    if (!enabled) return;
    refreshState();
    const handler = (event: CustomEvent) => {
      const detail = event.detail as { bookKey?: string; sectionIndex?: number; sheet?: number };
      if (detail.bookKey !== bookKey) return;
      refreshState();
      // A chapter (or chunk) change is the only thing that replaces the sheet,
      // and the position event is the first place it shows up.
      if (
        (detail.sectionIndex !== undefined && detail.sectionIndex !== sectionIndex) ||
        (detail.sheet !== undefined && detail.sheet !== sheet)
      ) {
        void loadLyrics();
      }
    };
    eventDispatcher.on('tts-position', handler);
    const interval = setInterval(refreshState, STATE_POLL_MS);
    return () => {
      eventDispatcher.off('tts-position', handler);
      clearInterval(interval);
    };
  }, [bookKey, enabled, refreshState, loadLyrics, sectionIndex, sheet]);

  return {
    lines: lyrics?.lines ?? NO_LINES,
    markNames: lyrics?.markNames,
    unavailable,
    activeIndex,
    activeMark,
  };
};
