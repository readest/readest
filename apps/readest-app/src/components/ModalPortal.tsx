import clsx from 'clsx';
import React, { ReactNode, useEffect, useRef, useState } from 'react';
import ReactDOM from 'react-dom';
import { focusEnd, hasTabStopAhead } from '@/utils/tabFocus';

interface ModalPortalProps {
  children: ReactNode;
  showOverlay?: boolean;
}

// Coordinated overlay z-index scale (all clear the desktop `.window-border`
// page frame at z-99 — see globals.css). Low -> high:
//   100 RSVP overlay · 101 RSVP controls · 110 Settings dialog ·
//   120 modal / command palette · 130 toast · 200 app-lock.
// ModalPortal is the top modal layer, so it sits above the Settings dialog —
// a modal opened from inside Settings (e.g. Add OPDS Catalog) must win.
// Invariants are enforced by src/__tests__/styles/zIndexScale.test.ts.
const ModalPortal: React.FC<ModalPortalProps> = ({ children, showOverlay = true }) => {
  const layerRef = useRef<HTMLDivElement>(null);
  // Read while rendering: a field inside with autoFocus (AppLockDialog's PIN)
  // takes focus as the layer commits, before any effect could read it.
  const [opener] = useState(() => document.activeElement as HTMLElement | null);

  // A layer with a scrim is modal: as Dialog does, it takes focus as it opens,
  // keeps Tab inside, and gives focus back as it closes (#8564). The page
  // behind isn't inert, so Tab would walk out to it. A layer without a scrim
  // (a menu, an image viewer) leaves focus alone.
  useEffect(() => {
    const layer = layerRef.current;
    if (!showOverlay || !layer) return;
    if (!layer.contains(document.activeElement)) layer.focus();

    let tabFromInside: 'forward' | 'back' | null = null;
    // On the document, capturing: fields inside stop their own keydown
    // (GroupingModal's name editor), and a Dialog beneath is still listening.
    const handleKeyDown = (event: KeyboardEvent) => {
      const active = document.activeElement;
      if (event.key !== 'Tab' || !active || !layer.contains(active)) return;
      if (!hasTabStopAhead(layer, active, event.shiftKey)) {
        event.preventDefault();
        focusEnd(layer, event.shiftKey);
        return;
      }
      // Engines differ on Tab stops (macOS WebKit stops only on text fields by
      // default), so watch where this Tab lands and bring it back if it left.
      tabFromInside = event.shiftKey ? 'back' : 'forward';
      setTimeout(() => (tabFromInside = null));
    };
    const handleFocusIn = (event: FocusEvent) => {
      if (!tabFromInside || layer.contains(event.target as Node)) return;
      const back = tabFromInside === 'back';
      tabFromInside = null;
      focusEnd(layer, back);
    };
    document.addEventListener('keydown', handleKeyDown, true);
    document.addEventListener('focusin', handleFocusIn);
    return () => {
      document.removeEventListener('keydown', handleKeyDown, true);
      document.removeEventListener('focusin', handleFocusIn);
      // Unless focus has moved on elsewhere (a tap behind, a layer's own choice).
      const active = document.activeElement;
      if (!active || active === document.body || layer.contains(active)) opener?.focus();
    };
  }, [showOverlay, opener]);

  return ReactDOM.createPortal(
    <div
      ref={layerRef}
      data-capture-blocking-overlay='true'
      tabIndex={showOverlay ? -1 : undefined}
      className={clsx(
        'fixed inset-0 isolate z-[120] flex items-center justify-center',
        // Focused as it opens, so Enter can't land on an action (Upload All).
        'focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-base-content/15',
        showOverlay && 'bg-black/50',
      )}
      style={{ transform: 'translateZ(0)' }}
    >
      {children}
    </div>,
    document.body,
  );
};

export default ModalPortal;
