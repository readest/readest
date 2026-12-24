import type { Book } from '@/types/book';
import type { BookMetadata, OPDSBookMetadata } from '@/libs/document';
import type { OPDSPublication, OPDSSeries, OPDSSubject } from '@/types/opds';
import { SYMBOL } from '@/types/opds';
import { getOPDSDescriptionHtml } from '@/app/opds/utils/opdsContent';
import { formatContributorName } from '@/app/opds/utils/opdsUtils';
import {
  formatAuthors,
  formatTitle,
  getPrimaryLanguage,
  getStableMetadataHash,
  parseSeriesPosition,
  type LanguageMap,
} from '@/utils/book';
import { getSourceMetadata, keepMetadataEdits } from '@/utils/metadataEdits';
import { isValidLang } from '@/utils/lang';
import { getLocale } from '@/utils/misc';
import { normalizeMetadataIsbn } from '@/utils/isbn';

export function getOPDSLocalizedText(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const texts = Object.entries(value).filter(
    (entry): entry is [string, string] =>
      typeof entry[1] === 'string' && entry[1].trim().length > 0,
  );
  const language = typeof window === 'undefined' ? '' : getLocale().toLowerCase();
  const base = language.split('-')[0];
  return (
    texts.find(([tag]) => tag.toLowerCase() === language)?.[1] ??
    texts.find(([tag]) => tag.toLowerCase().split('-')[0] === base)?.[1] ??
    texts[0]?.[1]
  );
}

// Atom parses persons to {name, links}; OPDS 2.0 JSON is cast unparsed, so
// authors/publishers there may be plain strings, a single object, or a name
// given as a language map.
type PersonLike = string | { name?: string | LanguageMap } | undefined;

export const personNames = (value: PersonLike | PersonLike[] | undefined): string[] => {
  const values = Array.isArray(value) ? value : [value];
  return values
    .map((v) => (getOPDSLocalizedText(typeof v === 'string' ? v : v?.name) ?? '').trim())
    .filter(Boolean);
};

// Browse and import use the first series named by the catalog.
export const getOPDSSeries = (value?: OPDSSeries | OPDSSeries[]) => {
  const series = Array.isArray(value) ? value[0] : value;
  if (!series) return;
  const [name] = personNames(series);
  if (!name) return;
  const index = typeof series === 'object' ? parseSeriesPosition(series.position) : undefined;
  return { name, index };
};

const subjectNames = (value: string | OPDSSubject | Array<string | OPDSSubject> | undefined) => {
  if (!value) return [];
  const values = Array.isArray(value) ? value : [value];
  return values
    .map((s) => (typeof s === 'string' ? s : getOPDSLocalizedText(s?.name) || s?.code || '').trim())
    .filter(Boolean);
};

/**
 * The BookMetadata fields an OPDS entry advertises for itself. Catalogs that
 * let users curate metadata (Calibre-Web Automated and friends) publish the
 * curated record in the feed while the EPUB/PDF file still carries the
 * original, so these are the values the library should show (issue #5270).
 * Only fields the feed actually provides are emitted — blanks and empty lists
 * are "not provided", never overrides.
 */
export const getOPDSBookMetadata = (publication: {
  metadata?: OPDSPublication['metadata'];
}): OPDSBookMetadata => {
  const meta = publication.metadata;
  if (!meta) return {};
  const result: OPDSBookMetadata = {};

  const title = getOPDSLocalizedText(meta.title)?.trim();
  if (title) result.title = title;
  const subtitle = getOPDSLocalizedText(meta.subtitle)?.trim();
  if (subtitle) result.subtitle = subtitle;

  // Same commas the feed view restores for Calibre's pipe-escaped names (#5183).
  const authors = personNames(meta.author).map(formatContributorName);
  if (authors.length) result.author = authors.length === 1 ? authors[0] : authors;

  const publishers = personNames(meta.publisher);
  if (publishers.length) result.publisher = publishers.join(', ');

  const published = meta.published?.trim();
  if (published) result.published = published;

  const language = Array.isArray(meta.language)
    ? meta.language.map((lang) => lang.trim()).filter(Boolean)
    : meta.language?.trim();
  if (language?.length) result.language = language;

  const identifier = meta.identifier?.trim();
  if (identifier) result.identifier = identifier;

  const subjects = subjectNames(meta.subject);
  if (subjects.length) result.subject = subjects;

  const series = getOPDSSeries(meta.belongsTo?.series);
  if (series) {
    result.series = series.name;
    if (series.index !== undefined) result.seriesIndex = series.index;
  }

  // Same precedence as PublicationView: the typed Atom <content>/<summary>
  // first, then the OPDS 2.0 plain description; sanitized because BookDetailView
  // renders the description as HTML.
  const content = meta[SYMBOL.CONTENT] || meta.content;
  const description = getOPDSDescriptionHtml(content ?? meta.description);
  if (description) result.description = description;

  return result;
};

/**
 * Merge an OPDS entry's metadata over a file's: per field, the feed wins and
 * the file fills the rest (custom columns, an ISBN the feed does not repeat).
 * The result carries the feed's values in `opds`, so Refresh Metadata can
 * merge them again over a newly read file.
 */
export const mergeOPDSMetadata = (
  fileMetadata: BookMetadata | undefined,
  opds: OPDSBookMetadata,
): BookMetadata => {
  const metadata = { ...fileMetadata, ...opds, opds } as BookMetadata;
  const stableHash = fileMetadata && getStableMetadataHash(fileMetadata);
  if (stableHash) metadata.stableHash = stableHash;
  // The file's index, total and comic volume belong to its own series.
  if (opds.series && opds.series !== fileMetadata?.series) {
    metadata.seriesIndex = opds.seriesIndex;
    metadata.seriesTotal = undefined;
    metadata.belongsTo = { ...metadata.belongsTo, series: undefined };
  }
  // A language we can't read (`und`, a name) gives way to one the file declares.
  const [language] = [opds.language].flat();
  const [fileLanguage] = [fileMetadata?.language].flat();
  if (!isValidLang(language) && isValidLang(fileLanguage)) {
    metadata.language = fileMetadata!.language;
  }
  normalizeMetadataIsbn(metadata);
  return metadata;
};

/**
 * Apply the metadata an OPDS entry advertises to an imported book. Edits the
 * import kept from an older version of the book stay on top.
 * Denormalized fields (title, author, primaryLanguage) are re-derived only
 * when the feed provided their source, so "Download Again" cannot reset a
 * user-edited title with a feed that says nothing about it. Bumps the metadata
 * sync clock like a manual edit — metadata travels in the book row itself, so
 * unlike coverUpdatedAt there is no upload-first hazard. Never touches
 * sourceTitle (locates the cloud file) or metaHash (dedupe stays file-derived).
 *
 * Mutates in place like applyOPDSCover: both call sites run before the
 * library is saved, and the library page is not mounted during OPDS
 * downloads.
 */
export const applyOPDSMetadata = (book: Book, opdsMetadata: OPDSBookMetadata): void => {
  if (!Object.keys(opdsMetadata).length) return;
  const { metadata: current } = book;
  const merged = mergeOPDSMetadata(current && getSourceMetadata(current), opdsMetadata);
  const metadata = current ? keepMetadataEdits(current, merged) : merged;
  book.metadata = metadata;
  if (opdsMetadata.language) {
    book.primaryLanguage = getPrimaryLanguage(metadata.language);
  }
  if (opdsMetadata.title) {
    book.title = formatTitle(metadata.title);
  }
  if (opdsMetadata.author) {
    book.author = formatAuthors(metadata.author, book.primaryLanguage);
  }
  const now = Date.now();
  book.updatedAt = now;
  book.metadataUpdatedAt = now;
};
