import { useEffect, useRef } from 'react';
import { eventDispatcher } from '@/utils/event';
import { isPickerOpen } from '@/utils/picker';

// The menus open now, the newest last: Escape closes only that one.
const openMenus: symbol[] = [];

/**
 * While `isOpen`, Escape and Back (Android's key, a controller's B) call `onClose` and go no
 * further. For a menu inside a Dialog, which closes on Escape from a listener on its box: a key
 * handler of the menu itself would run too late, so this listens on the window's capture phase.
 */
export const useCloseOnEscape = (isOpen: boolean, onClose: () => void) => {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!isOpen) return;
    const menu = Symbol();
    openMenus.push(menu);
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || openMenus.at(-1) !== menu) return;
      // Escape in an open <select> closes its list, not the menu.
      const select = event.target instanceof Element && event.target.closest('select');
      if (select && isPickerOpen(select)) return;
      event.stopPropagation();
      onCloseRef.current();
    };
    const handleBack = (event: CustomEvent) => {
      if (event.detail?.keyName !== 'Back') return false;
      onCloseRef.current();
      return true;
    };
    window.addEventListener('keydown', handleEscape, true);
    eventDispatcher.onSync('native-key-down', handleBack);
    return () => {
      openMenus.splice(openMenus.indexOf(menu), 1);
      window.removeEventListener('keydown', handleEscape, true);
      eventDispatcher.offSync('native-key-down', handleBack);
    };
  }, [isOpen]);
};
