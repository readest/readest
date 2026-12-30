import { useEffect, useRef } from 'react';
import { eventDispatcher } from '@/utils/event';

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
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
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
      window.removeEventListener('keydown', handleEscape, true);
      eventDispatcher.offSync('native-key-down', handleBack);
    };
  }, [isOpen]);
};
