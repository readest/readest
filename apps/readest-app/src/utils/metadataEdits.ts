import type { BookMetadata } from '@/libs/document';
import {
  flattenContributors,
  formatAuthors,
  formatPublisher,
  formatTitle,
  type Contributor,
  type LanguageMap,
} from '@/utils/book';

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

/** A series' index and total are its own: they stay and are reset with it. */
export const SERIES_FIELDS = ['series', 'seriesIndex', 'seriesTotal'] as const;

// The text the form shows. It saves a field as plain text, where a file can
// have a language map or contributors, so only the text tells an edit.
const getFieldText = (field: string, value: unknown): string => {
  if (value === undefined || value === null) return '';
  switch (field) {
    case 'title':
    case 'subtitle':
      return formatTitle(value as string | LanguageMap);
    case 'author':
      return formatAuthors(value as string | Contributor);
    case 'publisher':
      return formatPublisher(value as string | LanguageMap);
    case 'subject':
      return flattenContributors(value as string[] | Contributor[]);
    default:
      return [value].flat().join(', ');
  }
};

const isSame = (field: string, a: unknown, b: unknown) =>
  getFieldText(field, a) === getFieldText(field, b);

/** Whether a saved edit of this field can be reset. */
export const isMetadataFieldEdited = (metadata: BookMetadata, field: string): boolean => {
  const { original } = metadata;
  if (!original || !(field in original)) return false;
  // The form requires these.
  const isRequired = field === 'title' || field === 'author';
  if (isRequired && !getFieldText(field, original[field]).trim()) return false;
  return !isSame(field, metadata[field as keyof BookMetadata], original[field]);
};

/**
 * Record in `original` what an edit replaced. A field set back to the value it
 * had is no longer an edit.
 */
export const markMetadataEdits = (before: BookMetadata, after: BookMetadata): BookMetadata => {
  const { original: previous, ...metadata } = after;
  const original = { ...previous };
  for (const field of EDITABLE_FIELDS) {
    if (isSame(field, before[field], after[field])) continue;
    if (!(field in original)) original[field] = before[field] ?? null;
    else if (isSame(field, after[field], original[field])) delete original[field];
  }
  // A number is reset with its series, even if that left it as it was.
  if (previous && 'series' in previous && !('series' in original)) {
    for (const field of SERIES_FIELDS) {
      if (isSame(field, after[field], original[field])) delete original[field];
    }
  }
  return Object.keys(original).length ? { ...metadata, original } : metadata;
};

/** Newly read metadata with the edits kept, and what they replace updated. */
export const keepMetadataEdits = (edited: BookMetadata, source: BookMetadata): BookMetadata => {
  if (!edited.original) return source;
  const fields = Object.keys(edited.original) as (keyof BookMetadata)[];
  if (fields.includes('series')) {
    fields.push(...SERIES_FIELDS.filter((field) => !isSame(field, edited[field], source[field])));
  }
  const original = Object.fromEntries(fields.map((field) => [field, source[field] ?? null]));
  const edits = Object.fromEntries(fields.map((field) => [field, edited[field]]));
  return { ...source, ...edits, original };
};
