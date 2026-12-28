import { RefObject, useEffect, useState } from 'react';
import { focusEnd, hasTabStopAhead } from '@/utils/tabFocus';

/**
 * Focus for a modal layer: as Dialog does, it takes focus as it opens, keeps Tab
 * inside, and gives focus back as it closes (#8564). The page behind isn't inert,
 * so Tab would walk out to it. The layer needs a `tabIndex` of -1.
 */
export const useModalFocus = (layerRef: RefObject<HTMLElement | null>, enabled = true) => {
  // Read while rendering: a field inside with autoFocus (AppLockDialog's PIN)
  // takes focus as the layer commits, before any effect could read it.
  const [opener] = useState(() => document.activeElement as HTMLElement | null);

  useEffect(() => {
    const layer = layerRef.current;
    if (!enabled || !layer) return;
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
  }, [layerRef, enabled, opener]);
};
