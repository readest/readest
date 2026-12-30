import { useEffect } from 'react';
import { useEnv } from '@/context/EnvContext';
import { getOSPlatform } from '@/utils/misc';
import type { TextSelection } from '@/utils/sel';

const TEXT_FIELD = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';

/** The element with the focus, also when that is in a book. */
const focusedElement = () => {
  let element = document.activeElement;
  for (let inner = element; inner; ) {
    element = inner;
    const { shadowRoot, contentDocument } = element as HTMLIFrameElement;
    inner = (shadowRoot ?? contentDocument)?.activeElement ?? null;
  }
  return element;
};

/**
 * iOS moves a selection's highlight along when the book is laid out again, but only
 * while the focus is in the book, and a tap on a button takes it out. A Notebook that
 * closed or a rotation then left the highlight over other words, or removed it. Give the
 * focus back in the frame the size changes, as doing so later redraws nothing.
 */
export const useSelectionFocusOnResize = (bookKey: string, selection: TextSelection | null) => {
  const { appService } = useEnv();
  const isIOS = !!appService?.isIOSApp || getOSPlatform() === 'ios';
  // With the app's own handles, or over several pages, iOS has no highlight to move.
  const range =
    isIOS && selection && !selection.handlesSuppressed && !selection.segments
      ? selection.range
      : null;

  useEffect(() => {
    const cell = document.querySelector(`#gridcell-${bookKey}`);
    if (!range || !cell || typeof ResizeObserver === 'undefined') return;
    let started = false;
    const observer = new ResizeObserver(() => {
      // The first call tells the size the cell has already.
      if (!started) {
        started = true;
        return;
      }
      if (focusedElement()?.closest(TEXT_FIELD)) return;
      const doc = range.startContainer.ownerDocument;
      if (doc?.getSelection()?.isCollapsed === false) doc.defaultView?.focus();
    });
    observer.observe(cell);
    return () => observer.disconnect();
  }, [bookKey, range]);
};
