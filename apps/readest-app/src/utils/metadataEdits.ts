import type { BookMetadata } from '@/libs/document';

const EDITABLE_FIELDS = [
  'title',
  'subtitle',
  'author',
  'series',
  'seriesIndex',
  'seriesTotal',
  'publisher',
  'published',
  'language',
  'isbn',
  'identifier',
  'subject',
  'description',
] as const;

// An emptied field is '' or [] in the form, and missing once stored as JSON.
const isEmpty = (value: unknown) =>
  value === undefined ||
  value === null ||
  value === '' ||
  (Array.isArray(value) && value.length === 0);

const isSame = (a: unknown, b: unknown) =>
  isEmpty(a) ? isEmpty(b) : JSON.stringify(a) === JSON.stringify(b);

/** Whether a saved edit of this field can be reset. */
export const isMetadataFieldEdited = (metadata: BookMetadata, field: string): boolean => {
  const { original } = metadata;
  return (
    !!original &&
    field in original &&
    !isSame(metadata[field as keyof BookMetadata], original[field])
  );
};

/**
 * Record in `original` what an edit replaced. A field set back to the value it
 * had is no longer an edit.
 */
export const markMetadataEdits = (before: BookMetadata, after: BookMetadata): BookMetadata => {
  const { original: previous, ...metadata } = after;
  const original = { ...previous };
  for (const field of EDITABLE_FIELDS) {
    if (!(field in original) && !isSame(before[field], after[field])) {
      original[field] = before[field] ?? null;
    }
    if (field in original && isSame(after[field], original[field])) delete original[field];
  }
  return Object.keys(original).length ? { ...metadata, original } : metadata;
};

/** Newly read metadata with the edits kept, and what they replace updated. */
export const keepMetadataEdits = (edited: BookMetadata, source: BookMetadata): BookMetadata => {
  if (!edited.original) return source;
  const fields = Object.keys(edited.original) as (keyof BookMetadata)[];
  const original = Object.fromEntries(fields.map((field) => [field, source[field] ?? null]));
  // The source's index and total belong to its own series, not the edited one.
  if (fields.includes('series')) fields.push('seriesIndex', 'seriesTotal');
  const edits = Object.fromEntries(fields.map((field) => [field, edited[field]]));
  return { ...source, ...edits, original };
};
