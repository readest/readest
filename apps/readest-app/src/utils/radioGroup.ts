import type { KeyboardEvent } from 'react';
import { getOSPlatform } from './misc';

// Without a touchscreen, as on a TV, Android moves the focus with the arrow keys itself, and to
// Tab stops only.
const hasArrowKeyFocus = () => getOSPlatform() === 'android' && navigator.maxTouchPoints === 0;

/** One Tab stop for the group: its selected option. */
export const getRadioTabIndex = (selected: boolean) => (selected || hasArrowKeyFocus() ? 0 : -1);

/**
 * Arrow keys for a `role='radiogroup'` of `role='radio'` buttons: they select the next or previous
 * option and wrap around, as in a group of native radio inputs. For `onKeyDownCapture`: Dialog
 * stops every keydown at its own box.
 */
export const handleRadioGroupKeyDown = (event: KeyboardEvent<HTMLElement>) => {
  if (event.altKey || event.ctrlKey || event.metaKey || hasArrowKeyFocus()) return;
  const group = event.currentTarget;
  // The arrow keys go through all the buttons there (useSpatialNavigation).
  if (group.closest('.footer-bar')) return;
  const rtl = getComputedStyle(group).direction === 'rtl';
  const steps: Record<string, number> = {
    ArrowUp: -1,
    ArrowDown: 1,
    ArrowLeft: rtl ? 1 : -1,
    ArrowRight: rtl ? -1 : 1,
  };
  const step = steps[event.key];
  if (!step) return;
  const radios = [...group.querySelectorAll<HTMLButtonElement>('[role=radio]:not(:disabled)')];
  const next = radios.at(
    (radios.indexOf(event.target as HTMLButtonElement) + step) % radios.length,
  );
  // Not for the page either, which would scroll, or turn in the reader.
  event.preventDefault();
  event.stopPropagation();
  next?.focus();
  // The focus can be on another option than the selected one, where a click does more (Theme Mode).
  if (next?.getAttribute('aria-checked') === 'false') next.click();
};
