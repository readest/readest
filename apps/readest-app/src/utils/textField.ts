export type TextField = HTMLInputElement | HTMLTextAreaElement;

const TEXT_TYPES = new Set(['', 'text', 'search', 'email', 'password', 'url', 'tel', 'number']);

/** `target` if it is a field someone can type in, else null. */
export const asTextField = (target: EventTarget | null): TextField | null => {
  const field = target as TextField | null;
  const isText =
    field?.localName === 'textarea' ||
    (field?.localName === 'input' && TEXT_TYPES.has(field.getAttribute('type') ?? ''));
  return isText && !field.disabled && !field.hasAttribute('readonly') ? field : null;
};

const edit = (field: TextField, start: number, end: number, text: string, inputType: string) => {
  const value = field.value.slice(0, start) + text + field.value.slice(end);
  if (value.length > Number(field.getAttribute('maxlength') ?? Infinity)) return;
  // The element's own setter, not the one React wraps it with: React would take the new value for
  // one it set itself, and skip onChange.
  const { prototype } = field.localName === 'textarea' ? HTMLTextAreaElement : HTMLInputElement;
  Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(field, value);
  const caret = start + text.length;
  // email and number fields have no selection to read or set
  if (field.selectionStart !== null) field.setSelectionRange(caret, caret);
  field.dispatchEvent(new InputEvent('input', { bubbles: true, data: text || null, inputType }));
};

const selection = (field: TextField): [number, number] => [
  field.selectionStart ?? field.value.length,
  field.selectionEnd ?? field.value.length,
];

/** Types `text` in place of the selection and of the `replaced` characters before it. */
export const typeText = (field: TextField, text: string, replaced = 0) => {
  const [start, end] = selection(field);
  edit(field, start - replaced, end, text, 'insertText');
};

export const textBeforeCaret = (field: TextField) => field.value.slice(0, selection(field)[0]);

/**
 * Presses Backspace or Enter in `field`: its listeners see the key first, then it does what a
 * browser does, unless they prevented that.
 */
export const pressKey = (field: TextField, key: 'Backspace' | 'Enter') => {
  const init = { key, code: key, bubbles: true, cancelable: true };
  if (field.dispatchEvent(new KeyboardEvent('keydown', init))) {
    if (key === 'Backspace') {
      const [start, end] = selection(field);
      const last = Array.from(field.value.slice(0, start)).pop() ?? '';
      const from = start < end ? start : start - last.length;
      if (from < end) edit(field, from, end, '', 'deleteContentBackward');
    } else if (field.localName === 'textarea') {
      typeText(field, '\n');
    } else {
      const submit = field.form?.querySelector<HTMLButtonElement>(
        'button:not([type]), [type="submit"]',
      );
      // A browser submits a form without a button too (NumberInput's).
      if (!submit)
        field.form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      else if (!submit.disabled) submit.click();
    }
  }
  field.dispatchEvent(new KeyboardEvent('keyup', init));
};
