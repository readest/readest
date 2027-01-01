import type { BookNote } from '@/types/book';
import { md5 } from '@/utils/md5';

/**
 * What a reader types or picks in a book's own form fields (a workbook's
 * textareas, a quiz's radios, #8863) is kept as `form` booknotes: one per
 * field, at the field's CFI, holding its value. Notes sync per note, so two
 * devices answering different questions don't overwrite each other.
 */
export type FormField = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

// Buttons hold no answer, a file can't be put back, and a password isn't kept.
const SKIPPED_INPUTS = new Set([
  'button',
  'submit',
  'reset',
  'image',
  'file',
  'hidden',
  'password',
]);

const isCheckable = (field: FormField): field is HTMLInputElement =>
  field.localName === 'input' && (field.type === 'checkbox' || field.type === 'radio');

export const formFieldsOf = (doc: Document): FormField[] =>
  Array.from(doc.querySelectorAll<FormField>('input, textarea, select')).filter(
    (field) => field.localName !== 'input' || !SKIPPED_INPUTS.has(field.type),
  );

export const fieldValue = (field: FormField): string => {
  if (isCheckable(field)) return field.checked ? 'checked' : '';
  if (field.localName === 'select') {
    return Array.from((field as HTMLSelectElement).selectedOptions, (o) => o.value).join('\n');
  }
  return field.value;
};

export const setFieldValue = (field: FormField, value: string) => {
  if (isCheckable(field)) {
    field.checked = value === 'checked';
  } else if (field.localName === 'select') {
    const values = value.split('\n');
    for (const option of Array.from((field as HTMLSelectElement).options)) {
      option.selected = values.includes(option.value);
    }
  } else {
    field.value = value;
  }
};

/**
 * Makes a textarea tall enough for its text, up to most of a page, so that its
 * question stays beside it (#10222). Never smaller: the reader may have sized
 * it. Does nothing until the page is laid out.
 */
export const growToText = (field: HTMLTextAreaElement) => {
  const hidden = field.scrollHeight - field.clientHeight;
  if (hidden <= 0) return;
  const height = Number.parseFloat(getComputedStyle(field).height);
  const root = field.ownerDocument.documentElement;
  const page = Number.parseFloat(getComputedStyle(root).getPropertyValue('--available-height'));
  if (!(height < page * 0.8)) return;
  // The limit follows the page, as when a phone is turned.
  field.style.height = `min(${height + hidden}px, calc(var(--available-height) * 0.8px))`;
};

/** The booknotes with this field's answer in: the field's note, made or updated. */
export const withFormValue = (
  notes: BookNote[],
  cfi: string,
  value: string,
  now = Date.now(),
): BookNote[] => {
  // Named after the field, so every device writes the same note.
  const id = `form-${md5(cfi)}`;
  const prev = notes.find((n) => n.id === id);
  if (prev && !prev.deletedAt && prev.note === value) return notes;
  const note: BookNote = {
    id,
    type: 'form',
    cfi,
    note: value,
    createdAt: prev && !prev.deletedAt ? prev.createdAt : now,
    updatedAt: now,
  };
  return [...notes.filter((n) => n.id !== id), note];
};

/** The saved answer of each field, by its CFI. */
export const formValues = (notes: BookNote[]) =>
  new Map(notes.filter((n) => n.type === 'form' && !n.deletedAt).map((n) => [n.cfi, n.note]));
