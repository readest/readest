// Keeping Tab inside a modal layer: Dialog and useModalFocus (#8007, #8564).

// Elements that can take Tab focus; `tabIndex`, layout and visibility filter
// the rest (`visibility: hidden` keeps a layout box but can't take focus).
const TABBABLE =
  'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), ' +
  'textarea:not(:disabled), iframe, summary, [contenteditable], [tabindex]';

export const getTabbables = (root: HTMLElement) =>
  Array.from(root.querySelectorAll<HTMLElement>(TABBABLE)).filter(
    (el) =>
      el.tabIndex >= 0 &&
      el.getClientRects().length > 0 &&
      getComputedStyle(el).visibility !== 'hidden',
  );

export const isSameRadioGroup = (a: Element, b: Element) =>
  a instanceof HTMLInputElement &&
  b instanceof HTMLInputElement &&
  a.type === 'radio' &&
  b.type === 'radio' &&
  !!a.name &&
  a.name === b.name &&
  a.form === b.form;

/** Focuses the first or last Tab stop in `root`, or `root` itself when it has none. */
export const focusEnd = (root: HTMLElement, last: boolean) => {
  const tabbables = getTabbables(root);
  (tabbables[last ? tabbables.length - 1 : 0] ?? root).focus();
};

/** Whether a Tab (or Shift+Tab) from `active` has a stop left inside `root`. */
export const hasTabStopAhead = (root: HTMLElement, active: Element, back: boolean) => {
  const ahead = back ? Node.DOCUMENT_POSITION_PRECEDING : Node.DOCUMENT_POSITION_FOLLOWING;
  // The rest of a radio group isn't a Tab stop: Tab leaves the group.
  return getTabbables(root).some(
    (el) =>
      el !== active && !isSameRadioGroup(el, active) && active.compareDocumentPosition(el) & ahead,
  );
};

/** Whether `el` has focus from the keyboard, not from a click. Safari before 15.4 doesn't
 * know the selector and throws: no there. */
export const hasVisibleFocus = (el: Element | null) => {
  try {
    return !!el?.matches(':focus-visible');
  } catch {
    return false;
  }
};
