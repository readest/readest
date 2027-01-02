import { isServerSyncedBook } from '@/services/serverBooks';
import { Book, BooksGroup, ReadingStatus } from '@/types/book';
import {
  CalibreGroupByType,
  LibraryGroupByType,
  LibrarySecondarySortByType,
  LibrarySortByType,
  LibrarySortCriterion,
} from '@/types/settings';
import {
  compareComicChapters,
  formatAuthors,
  formatDescription,
  formatLanguage,
  formatPublisher,
  formatTitle,
  getBookPageCount,
  getContributorNames,
  isCurrentlyReadingBook,
  isLastNameFirst,
  seriesLabel,
} from '@/utils/book';
import { matchesFieldedQuery, parseFieldedQuery, regexMatcher } from './fieldedQuery';
import { calibreFieldKind, getBookshelfField, textList } from '@/services/bookshelves/fields';
import { code6392to6391, normalizedLangCode } from '@/utils/lang';
import { md5Fingerprint } from '@/utils/md5';
import type { TranslationFunc } from '@/hooks/useTranslation';
import { getUserLang, stubTranslation as _ } from '@/utils/misc';
import { SHOW_UNREAD_STATUS_BADGE, SIZE_PER_LOC, SIZE_PER_TIME_UNIT } from '@/services/constants';
import { isFeedBook } from '@/services/rss/feedBookUrl';
import { isAbsOfflineCapable, isAudiobook } from '@/utils/audiobook';
import { releaseOf } from '@/utils/series';
import type { CalibreCustomColumn } from '@/libs/document';

// Only these pick which view is shown; sort, view and search update it in place.
const NAVIGATION_PARAMS = ['group', 'shelf', 'groupBy'];
/** Keys for a library URL's query string. `?group=` is All on its way to a bare URL. */
export const bookshelfStreamKeys = (search: string) => {
  const params = new URLSearchParams(search);
  if (!params.get('group')) params.delete('group');
  const navigation = new URLSearchParams();
  for (const name of NAVIGATION_PARAMS) {
    const value = params.get(name);
    if (value) navigation.set(name, value);
  }
  return { scrollKey: params.toString(), navigationKey: navigation.toString() };
};

// How far a touch may drift during a hold on a cover and still select it.
// The browser cancels the pointer once it starts a pan, so this only takes
// effect where the platform's touch slop is larger than the 10 px tap limit:
// desktop Chromium starts a pan past 15 px, while Android starts one at about
// 8 px (its 8dp touch slop), so Android phones keep today's behavior.
export const LIBRARY_TOUCH_LONG_PRESS_MOVE_THRESHOLD = 16;

/** Valid sort types for the library */
const VALID_SORT_TYPES: LibrarySortByType[] = Object.values(LibrarySortByType);

/** Valid group by types for the library */
const VALID_GROUP_BY_TYPES: LibraryGroupByType[] = Object.values(LibraryGroupByType);

/**
 * Group labels for `groupBy=status`. These are i18n *keys*, not display text:
 * `stubTranslation` only registers them for extraction, and the rendering
 * component applies the real `_()` (see docs/i18n.md). Keys match the ones the
 * status UI already ships, so every locale translates these for free.
 *
 * Typed as a total `Record<ReadingStatus, string>` on purpose: a fifth reading
 * status can't be added without also giving it a label here.
 */
const READING_STATUS_LABELS: Record<ReadingStatus, string> = {
  unread: _('Unread'),
  reading: _('Reading'),
  finished: _('Finished'),
  abandoned: _('On hold'),
};

/**
 * Safely cast a query parameter to LibrarySortByType with fallback.
 * Returns the value if valid, otherwise returns the fallback.
 */
export const ensureLibrarySortByType = (
  value: string | null | undefined,
  fallback: LibrarySortByType,
): LibrarySortByType => {
  if (value && VALID_SORT_TYPES.includes(value as LibrarySortByType)) {
    return value as LibrarySortByType;
  }
  return fallback;
};

/**
 * Safely cast a query parameter to LibrarySecondarySortByType with fallback.
 * Accepts any valid primary sort type plus the literal 'none'.
 */
export const ensureLibrarySecondarySortByType = (
  value: string | null | undefined,
  fallback: LibrarySecondarySortByType,
): LibrarySecondarySortByType => {
  if (value === 'none') return 'none';
  if (value && VALID_SORT_TYPES.includes(value as LibrarySortByType)) {
    return value as LibrarySortByType;
  }
  return fallback;
};

/**
 * Resolve the *effective* primary sort key, applying smart defaults derived
 * from the current `groupBy`. The stored `librarySortBy` is left unchanged;
 * this only substitutes a sensible implicit default when the user is still on
 * auto, so grouping by Series lands an alphabetical-by-series-name listing
 * without any extra clicks.
 *
 * - !isAuto                              -> use stored as-is
 * - groupBy=Series and isAuto            -> Series
 * - everything else                      -> stored
 */
export const resolveEffectivePrimarySort = (
  stored: LibrarySortByType,
  groupBy: LibraryGroupByType,
  isAuto: boolean,
): LibrarySortByType => {
  if (!isAuto) return stored;
  if (groupBy === LibraryGroupByType.Series) return LibrarySortByType.Series;
  return stored;
};

/**
 * Resolve the *effective* secondary sort key, applying smart defaults derived
 * from the current `groupBy`. The stored secondary stays whatever the user
 * picked; this only substitutes 'none' with a sensible implicit default so
 * users get useful behavior out of the box (e.g. drilling into an Author
 * group lands a series-ordered list without any extra clicks).
 *
 * - explicit secondary (any non-'none')  -> use as-is
 * - groupBy=Author and stored='none'     -> Series
 * - everything else                      -> 'none'
 *
 * groupBy=Series doesn't default to anything because `createWithinGroupSorter`
 * already orders by `seriesIndex` for series groups.
 */
export const resolveEffectiveSecondarySort = (
  secondary: LibrarySecondarySortByType,
  groupBy: LibraryGroupByType,
): LibrarySecondarySortByType => {
  if (secondary !== 'none') return secondary;
  if (groupBy === LibraryGroupByType.Author) return LibrarySortByType.Series;
  return 'none';
};

export const isCalibreGroupBy = (groupBy: string): groupBy is CalibreGroupByType =>
  groupBy.startsWith('calibre:') && groupBy.length > 'calibre:'.length;

/**
 * Safely cast a query parameter to LibraryGroupByType with fallback.
 * Returns the value if valid, otherwise returns the fallback.
 */
export const ensureLibraryGroupByType = (
  value: string | null | undefined,
  fallback: LibraryGroupByType,
): LibraryGroupByType => {
  if (
    value &&
    (VALID_GROUP_BY_TYPES.includes(value as LibraryGroupByType) || isCalibreGroupBy(value))
  ) {
    return value as LibraryGroupByType;
  }
  return fallback;
};

/**
 * Find a group by ID from a list of bookshelf items.
 * Works for both manual groups and series/author groups.
 */
export const findGroupById = (
  items: (Book | BooksGroup)[],
  groupId: string,
): BooksGroup | undefined => {
  return items.find((item): item is BooksGroup => 'books' in item && item.id === groupId);
};

/**
 * Get the display name for a group, useful for breadcrumbs.
 */
export const getGroupDisplayName = (
  items: (Book | BooksGroup)[],
  groupId: string,
): string | undefined => {
  const group = findGroupById(items, groupId);
  return group?.displayName || group?.name;
};

/**
 * Expand a list of selection ids (book hashes or group ids from the rendered
 * bookshelf) into the unique book hashes those ids represent.
 *
 * Group ids resolve to every (non-soft-deleted) book in the group's visible
 * rollup — `generateBookshelfItems` already folds nested-folder books into
 * their top-level group, so the rendered `BooksGroup.books` is the source of
 * truth. Standalone book hashes (and any unknown ids) pass through unchanged,
 * letting callers like the bookshelf delete flow collect the right set up
 * front instead of re-deriving it later.
 */
export const expandBookshelfSelection = (ids: string[], items: (Book | BooksGroup)[]): string[] => {
  const hashes = new Set<string>();
  for (const id of ids) {
    const group = findGroupById(items, id);
    if (group) {
      for (const book of group.books) {
        if (!book.deletedAt) hashes.add(book.hash);
      }
    } else {
      hashes.add(id);
    }
  }
  return [...hashes];
};

/**
 * The manual group a selection stands for, if any. Selecting a group tile
 * selects its books (nested folders included), never the group's id, so the
 * group is the rendered folder tile whose books are exactly the selection.
 * Folder tiles are keyed by `md5Fingerprint(name)`; series/author/tag tiles
 * namespace their keys, so they never match.
 */
export const findSelectedManualGroup = (
  ids: string[],
  items: (Book | BooksGroup)[],
): BooksGroup | undefined => {
  const selected = new Set(ids);
  return items.find((item): item is BooksGroup => {
    if (!('books' in item) || item.id !== md5Fingerprint(item.name)) return false;
    const books = item.books.filter((book) => !book.deletedAt);
    return (
      books.length === selected.size &&
      books.every(
        (book) =>
          selected.has(book.hash) &&
          (book.groupName === item.name || !!book.groupName?.startsWith(`${item.name}/`)),
      )
    );
  });
};

/**
 * The books a bulk Download should actually fetch (#5244): the selection
 * expanded through {@link expandBookshelfSelection}, narrowed to the books that
 * live in the cloud but not on this device. The predicate matches the per-book
 * "Download Book" affordance — a feed book has no file to fetch (#5307), and a
 * book that was never uploaded or is already local has nothing to pull down.
 */
export const selectDownloadableBooks = (
  ids: string[],
  items: (Book | BooksGroup)[],
  books: Book[],
): Book[] => {
  const hashes = new Set(expandBookshelfSelection(ids, items));
  return books.filter(
    (book) =>
      hashes.has(book.hash) &&
      !book.deletedAt &&
      !isFeedBook(book) &&
      !!book.uploadedAt &&
      !book.downloadedAt,
  );
};

/**
 * The Audiobookshelf audiobooks a bulk Download should keep on the device
 * (#6256): the expanded selection narrowed to the books the per-book
 * "Download for Offline" action applies to and that aren't offline yet.
 */
export const selectAbsOfflineBooks = (
  ids: string[],
  items: (Book | BooksGroup)[],
  books: Book[],
): Book[] => {
  const hashes = new Set(expandBookshelfSelection(ids, items));
  return books.filter(
    (book) =>
      hashes.has(book.hash) &&
      !book.deletedAt &&
      isAbsOfflineCapable(book) &&
      !book.absDownloadedAt,
  );
};

/**
 * Whether a bulk "Remove from Device Only" may drop this book's local file
 * (#7318): only when the book stays somewhere else — the cloud, or the
 * Audiobookshelf server for an offline ABS download — so the library keeps a
 * copy to download again.
 */
export const canRemoveFromDeviceOnly = (book: Book): boolean =>
  (!!book.downloadedAt && (!!book.uploadedAt || isServerSyncedBook(book))) ||
  !!book.absDownloadedAt;

// Calibre custom column names and values, flattened for searching (#4811).
const getCalibreColumnsText = (item: Book) =>
  item.metadata?.calibreColumns
    ?.map(({ name, value }) => `${name} ${Array.isArray(value) ? value.join(' ') : value}`)
    .join(' ') ?? '';

const normalizeValues = (values: string[]): string[] => [
  ...new Set(values.map((value) => value.trim()).filter(Boolean)),
];

export const getBookSubjects = (book: Book): string[] => {
  return getContributorNames(book.metadata?.subject);
};

export const getBookTags = (book: Book): string[] => normalizeValues(book.tags ?? []);

// Short text values name groups; long comments, numbers, dates and yes/no don't.
const isGroupableCalibreColumn = ({ datatype, value }: CalibreCustomColumn) =>
  datatype !== 'comments' && ['text', 'collection'].includes(calibreFieldKind(datatype, value));

const getCalibreGroupValues = (book: Book, groupBy: CalibreGroupByType): string[] => {
  const label = groupBy.slice('calibre:'.length);
  const column = book.metadata?.calibreColumns?.find((c) => c.label === label);
  return column && isGroupableCalibreColumn(column) ? normalizeValues(textList(column.value)) : [];
};

/** The library's Calibre columns that books can be grouped by, sorted by name (#8706). */
export const getCalibreGroupColumns = (
  books: Book[],
): { value: CalibreGroupByType; label: string }[] => {
  const columns = new Map<CalibreGroupByType, string>();
  for (const book of books) {
    if (book.deletedAt) continue;
    for (const column of book.metadata?.calibreColumns ?? [])
      if (isGroupableCalibreColumn(column)) columns.set(`calibre:${column.label}`, column.name);
  }
  return [...columns]
    .map(([value, label]) => ({ value, label }))
    .sort((a, b) => a.label.localeCompare(b.label));
};

export const getLibraryTags = (books: Book[]): string[] =>
  normalizeValues(books.filter((book) => !book.deletedAt).flatMap(getBookTags)).sort((a, b) =>
    a.localeCompare(b),
  );

type TagSelectionState = 'all' | 'some' | 'none';

export const getTagSelectionStates = (
  books: Book[],
  tags: string[],
): Record<string, TagSelectionState> => {
  const counts = new Map<string, number>();
  for (const book of books) {
    for (const tag of getBookTags(book)) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  return Object.fromEntries(
    tags.map((tag) => {
      const count = counts.get(tag);
      return [tag, !count ? 'none' : count === books.length ? 'all' : 'some'];
    }),
  );
};

// Applied to the selected books only, never to the rest of the library.
export interface BookTagEdits {
  add: string[];
  remove: string[];
}

// Returns a new array where only the books whose tags actually change are new
// objects. Tags merge with the metadata group on its own clock, so a changed
// book stamps metadataUpdatedAt like a metadata edit does, leaving updatedAt
// (the Date Read sort key) alone (#6414).
export const applyBookTagEdits = (
  books: Book[],
  selectedHashes: string[],
  edits: BookTagEdits,
  now = Date.now(),
): Book[] =>
  books.map((book) => {
    if (book.deletedAt || !selectedHashes.includes(book.hash)) return book;
    const current = book.tags ?? [];
    const kept = current.filter((tag) => !edits.remove.includes(tag.trim()));
    const added = edits.add.filter((tag) => !kept.some((k) => k.trim() === tag));
    if (kept.length === current.length && added.length === 0) return book;
    return { ...book, tags: [...kept, ...added], metadataUpdatedAt: now };
  });

const getBookValuesText = (book: Book): string =>
  book.tags?.length || book.metadata?.subject
    ? [...getBookTags(book), ...getBookSubjects(book)].join(' ')
    : '';

const present = (...values: (string | undefined | null)[]): string[] =>
  values.filter((value): value is string => !!value);

const getCalibreColumnValues = (book: Book, label: string): string[] =>
  (book.metadata?.calibreColumns ?? [])
    .filter((column) => column.label.toLowerCase() === label)
    .flatMap(({ value }) => (Array.isArray(value) ? value : [String(value)]));

const readShelfField = (book: Book, id: string): string[] =>
  textList(getBookshelfField(id)?.read(book)).filter(Boolean);

const getBookLanguages = (book: Book): string[] => {
  const codes = readShelfField(book, 'language');
  // "en-US" and "eng" are named by their base language, as "en" is.
  const names = codes.map((code) => {
    const base = normalizedLangCode(code);
    return formatLanguage(code6392to6391(base) || base);
  });
  return [...codes, ...names];
};

const getBookIdentifiers = (book: Book): string[] => {
  const metadata = book.metadata;
  const alternates = [metadata?.altIdentifier ?? []]
    .flat()
    .map((id) => (typeof id === 'string' ? id : id.value));
  return present(metadata?.identifier, metadata?.isbn, ...alternates);
};

/** The fields a bare word next to fielded terms reads, besides calibre columns. */
const BARE_WORD_FIELDS = [
  'title',
  'author',
  'tags',
  'series',
  'publisher',
  'language',
  'format',
  'description',
  'group',
  'identifier',
];

/**
 * The values a fielded search term reads (#7370). A field reads the bookshelf
 * field of the same id (src/services/bookshelves/fields.ts), so search and
 * bookshelf rules agree on what a book's series or group is. The cases below
 * add what search needs on top. `null` is a bare word next to fields, and
 * `#label` is a calibre column.
 */
const getBookFieldValues = (book: Book, field: string | null): string[] => {
  const metadata = book.metadata;
  switch (field) {
    case null:
      return [
        ...BARE_WORD_FIELDS.flatMap((name) => getBookFieldValues(book, name)),
        getCalibreColumnsText(book),
      ];
    case 'author':
      // Each contributor too, so author:="j. r. r. tolkien" matches a co-author.
      return [
        ...new Set([...readShelfField(book, 'author'), ...getContributorNames(metadata?.author)]),
      ].filter(Boolean);
    case 'tags':
      // Calibre writes its tags as EPUB subjects, so tag: reads both.
      return [...readShelfField(book, 'tags'), ...readShelfField(book, 'subjects')];
    case 'publisher':
      // The bookshelf field drops a publisher stored as a language map.
      return present(metadata?.publisher && formatPublisher(metadata.publisher));
    case 'language':
      return getBookLanguages(book);
    case 'description':
      return readShelfField(book, 'description').map((text) => formatDescription(text));
    case 'identifier':
      return getBookIdentifiers(book);
    default:
      return field.startsWith('#')
        ? getCalibreColumnValues(book, field.slice(1))
        : readShelfField(book, field);
  }
};

/**
 * Library search. A query naming a field (`author:herbert and tags:scifi`)
 * runs as a calibre-like fielded search (#7370); any other query keeps the
 * plain search below.
 */
export const createBookFilter = (queryTerm: string | null) => {
  if (!queryTerm) return () => true;
  const fielded = parseFieldedQuery(queryTerm);
  if (fielded) {
    return (item: Book) =>
      !item.deletedAt && matchesFieldedQuery(fielded, (field) => getBookFieldValues(item, field));
  }
  const matches = regexMatcher(queryTerm);
  return (item: Book) =>
    !item.deletedAt &&
    (matches(formatTitle(item.title)) ||
      matches(formatAuthors(item.author)) ||
      matches(item.format) ||
      (item.groupName && matches(item.groupName)) ||
      (item.metadata?.description && matches(item.metadata.description)) ||
      matches(getBookValuesText(item)) ||
      matches(getCalibreColumnsText(item)));
};

/**
 * Fraction of the book that has been read, in [0, 1]. `progress` is a 1-based
 * `[current, total]` page pair; books that have never been opened have no
 * progress and read 0 (they sort to the unread end).
 */
const getBookReadRatio = (book: Book): number => {
  const [current, total] = book.progress ?? [];
  if (!current || !total || total <= 0) return 0;
  return current / total;
};

/** Percent read, or `null` when there's no progress to show. A total of 1
 * (e.g. a fixed-layout book with one page) reads as finished (100%). */
export const getProgressPercentage = (book: Book): number | null => {
  if (!book.progress || !book.progress[1]) return null;
  if (book.progress[1] === 1) return 100;
  const percentage = Math.round((book.progress[0] / book.progress[1]) * 100);
  return Math.max(0, Math.min(100, percentage));
};

/**
 * Whether ReadingProgress shows anything for a book: a page count, the
 * Finished or On hold badge, the Unread badge when it is on, or a progress
 * percentage. Follows the same branches as ReadingProgress.
 */
export const showsReadingProgress = (book: Book, pageCount?: number): boolean => {
  if (pageCount) return true;
  if (book.readingStatus === 'finished' || book.readingStatus === 'abandoned') return true;
  if (book.readingStatus === 'unread') return SHOW_UNREAD_STATUS_BADGE;
  const percentage = getProgressPercentage(book);
  return percentage !== null && !Number.isNaN(percentage);
};

export const getTimeRemainingMinutes = (
  book: Book,
  medianPageDurationSecs?: number,
): number | undefined => {
  // An audiobook already knows how long it is: `progress` is [seconds,
  // seconds] against `duration`, with no pages and no reading pace involved.
  // Running it through the page estimate turned 7h of listening into 446h and
  // floated every audiobook to the top of a time-remaining sort (#6224).
  if (isAudiobook(book)) {
    const total = book.duration ?? 0;
    const secondsLeft = total - (book.progress?.[0] ?? 0);
    if (!(secondsLeft > 0)) return undefined;
    return Math.max(1, Math.round(secondsLeft / 60));
  }
  const pagesLeft = book.progress ? book.progress[1] - book.progress[0] : undefined;
  if (!pagesLeft) return undefined;
  return convertPagesToTimeRemainingMinutes(pagesLeft, medianPageDurationSecs);
};

export const convertPagesToTimeRemainingMinutes = (
  pagesLeft: number,
  medianPageDurationSecs?: number,
): number => {
  // Prefer the reader's own pace; fall back to the coarse global estimate.
  const minutesPerPage = medianPageDurationSecs
    ? medianPageDurationSecs / 60
    : SIZE_PER_LOC / SIZE_PER_TIME_UNIT;
  return Math.max(1, Math.round(pagesLeft * minutesPerPage));
};

/**
 * Minutes a book still needs, or `undefined` when its tile shows no time at all.
 * Finished, on-hold and unread books render a status badge instead of a time (see
 * `ReadingProgress`), even when they still have pages left — so they have no time
 * to sort by. Sorting and the label must agree on this, hence the shared helper.
 */
export const getDisplayedTimeRemaining = (
  book: Book,
  medianPageDurationSecs?: number,
): number | undefined => {
  const { readingStatus } = book;
  if (readingStatus === 'finished' || readingStatus === 'abandoned' || readingStatus === 'unread') {
    return undefined;
  }
  return getTimeRemainingMinutes(book, medianPageDurationSecs);
};

// A tenth of an hour is still meaningful below 10h (1.6h); above it, a tenth
// stops mattering once there are dozens of hours left.
const roundedHours = (totalMinutes: number): number => {
  const hours = totalMinutes / 60;
  return hours < 10 ? Math.round(hours * 10) / 10 : Math.round(hours);
};

/** The library tile's short form: "45m left" under an hour, "1.6h left" / "11h left" above it. */
export const formatTimeLeft = (totalMinutes: number, _: TranslationFunc): string =>
  totalMinutes < 60
    ? _('{{minutes}}m left', { minutes: totalMinutes })
    : _('{{hours}}h left', { hours: roundedHours(totalMinutes) });

/**
 * Remaining minutes for a shelf item, or `undefined` when its tile can show no
 * time at all — that includes every group, since a group tile renders no progress.
 */
const getShelfItemTimeRemaining = (item: Book | BooksGroup): number | undefined =>
  'books' in item ? undefined : getDisplayedTimeRemaining(item);

/**
 * Wrap a comparator that has *already* had the sort direction applied, so items
 * with no remaining time always land after the ones that have it — ascending and
 * descending alike. "No time" is a bucket, not a value: it must sit outside the
 * sort-order multiplier, otherwise descending would float those items to the top.
 */
export const withTimeRemainingLast =
  <T extends Book | BooksGroup>(
    sortBy: LibrarySortByType,
    compare: (a: T, b: T) => number,
    tieBreakWhenBothUnavailable = false,
  ) =>
  (a: T, b: T): number => {
    if (sortBy !== LibrarySortByType.TimeRemaining) return compare(a, b);
    const aTime = getShelfItemTimeRemaining(a);
    const bTime = getShelfItemTimeRemaining(b);
    if (aTime === undefined && bTime === undefined) {
      return tieBreakWhenBothUnavailable ? compare(a, b) : 0;
    }
    if (aTime === undefined) return 1;
    if (bTime === undefined) return -1;
    return compare(a, b);
  };

// localeCompare builds a new collator on every call when it gets an options object
// (~20x slower in V8) or, in WebKit, a locale, so sorts reuse one per locale.
const textCollators = new Map<string, Intl.Collator>();
const numericCollators = new Map<string, Intl.Collator>();
const compareText = (a: string, b: string, uiLanguage: string, numeric = false): number => {
  const locale = uiLanguage || navigator.language;
  const collators = numeric ? numericCollators : textCollators;
  let collator = collators.get(locale);
  if (!collator) {
    collator = new Intl.Collator(locale, numeric ? { numeric } : undefined);
    collators.set(locale, collator);
  }
  return collator.compare(a, b);
};
const compareTitles = (a: string, b: string, uiLanguage: string): number =>
  compareText(a, b, uiLanguage, true);

const stripLeadingArticle = (title: string): string =>
  title.replace(/^\s*(?:a|an|the)\s+(?=\S)/i, '');

const getTitleSortValue = (book: Book): string => stripLeadingArticle(formatTitle(book.title));

// An undated book sorts as the oldest, against books and groups alike.
const UNDATED_PUBLISHED = '0001-01-01';

const compareBookByKey = (
  a: Book,
  b: Book,
  sortBy: string,
  uiLanguage: string,
  pageDurations?: Readonly<Record<string, number>>,
): number => {
  switch (sortBy) {
    case LibrarySortByType.Title: {
      const aTitle = getTitleSortValue(a);
      const bTitle = getTitleSortValue(b);
      return compareTitles(aTitle, bTitle, uiLanguage);
    }
    case LibrarySortByType.Author:
      return compareText(getAuthorSortValue(a), getAuthorSortValue(b), uiLanguage);
    case LibrarySortByType.Updated:
      return new Date(a.updatedAt).getTime() - new Date(b.updatedAt).getTime();
    case LibrarySortByType.Created:
      return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
    case LibrarySortByType.Format:
      return compareText(a.format, b.format, uiLanguage);
    case LibrarySortByType.Progress:
      return getBookReadRatio(a) - getBookReadRatio(b);
    case LibrarySortByType.Pages:
      return (getBookPageCount(a) ?? 0) - (getBookPageCount(b) ?? 0);
    case LibrarySortByType.Series: {
      // Group by series name first so books of the same series stay consecutive,
      // then order within a series by index. Comparing index alone would interleave
      // series (all #1s, then all #2s) when this key is used as a secondary sort.
      const aSeries = a.metadata?.series || '';
      const bSeries = b.metadata?.series || '';
      const bySeries = compareText(aSeries, bSeries, uiLanguage);
      if (bySeries !== 0) return bySeries;
      if (aSeries && (a.format === 'CBZ' || b.format === 'CBZ')) {
        return compareComicChapters(a, b, 0);
      }
      return (a.metadata?.seriesIndex || 0) - (b.metadata?.seriesIndex || 0);
    }
    case LibrarySortByType.Published: {
      const aPublished = a.metadata?.published || UNDATED_PUBLISHED;
      const bPublished = b.metadata?.published || UNDATED_PUBLISHED;

      // Try to parse dates - handle various date formats
      const aDate = new Date(aPublished).getTime();
      const bDate = new Date(bPublished).getTime();

      // If dates are invalid (NaN), fall back to string comparison
      if (isNaN(aDate) && isNaN(bDate)) {
        return compareText(aPublished, bPublished, uiLanguage);
      }
      if (isNaN(aDate)) return 1;
      if (isNaN(bDate)) return -1;

      return aDate - bDate;
    }
    case LibrarySortByType.TimeRemaining: {
      const aTime = getDisplayedTimeRemaining(a, pageDurations?.[a.hash]);
      const bTime = getDisplayedTimeRemaining(b, pageDurations?.[b.hash]);
      // Never subtract two Infinities here: NaN makes the comparator inconsistent
      // and Array.sort then scatters the no-time books through the shelf.
      if (aTime === undefined && bTime === undefined) return 0;
      if (aTime === undefined) return 1;
      if (bTime === undefined) return -1;
      return aTime - bTime;
    }
    default:
      return new Date(a.updatedAt).getTime() - new Date(b.updatedAt).getTime();
  }
};

/** `compareBookByKey` in the given direction. A book with no time remaining stays
 * after the timed ones either way, as `withTimeRemainingLast` keeps it at rank 1. */
const compareBookByCriterion = (
  a: Book,
  b: Book,
  by: string,
  ascending: boolean,
  uiLanguage: string,
  pageDurations?: Readonly<Record<string, number>>,
): number => {
  const cmp = compareBookByKey(a, b, by, uiLanguage, pageDurations);
  if (by === LibrarySortByType.TimeRemaining) {
    const aMissing = getDisplayedTimeRemaining(a, pageDurations?.[a.hash]) === undefined;
    const bMissing = getDisplayedTimeRemaining(b, pageDurations?.[b.hash]) === undefined;
    if (aMissing !== bMissing) return cmp;
  }
  return cmp * (ascending ? 1 : -1);
};

/**
 * @param secondarySortBy - Optional tiebreaker key applied when the primary
 *   comparison returns 0. Pass `'none'` (or omit) to disable. A Series secondary
 *   orders by series name then index; ties on both fall through to the primary tie.
 * @param sortAscending - Direction of the primary key (default ascending).
 * @param secondaryAscending - Direction of the secondary key (default ascending).
 *   Independent of the primary direction (issue #5119), so callers must NOT apply
 *   their own direction multiplier on top of this comparator.
 */
export const createBookSorter =
  (
    sortBy: string,
    uiLanguage: string,
    secondarySortBy: LibrarySecondarySortByType = 'none',
    sortAscending: boolean = true,
    secondaryAscending: boolean = true,
    pageDurations?: Readonly<Record<string, number>>,
    sortOrder?: LibrarySortCriterion[],
  ) =>
  (a: Book, b: Book): number => {
    if (sortOrder && sortOrder.length > 0) {
      for (const criterion of sortOrder) {
        const cmp = compareBookByCriterion(
          a,
          b,
          criterion.by,
          criterion.ascending,
          uiLanguage,
          pageDurations,
        );
        if (cmp !== 0) return cmp;
      }
      return 0;
    }
    const primary = compareBookByCriterion(a, b, sortBy, sortAscending, uiLanguage, pageDurations);
    if (primary !== 0) return primary;
    if (secondarySortBy === 'none') return 0;
    return compareBookByCriterion(
      a,
      b,
      secondarySortBy,
      secondaryAscending,
      uiLanguage,
      pageDurations,
    );
  };

/**
 * Pick the books for the recently-read shelf: most-recently-read first, capped
 * at `count`. Only currently-reading books qualify (see `isCurrentlyReadingBook`):
 * finished, abandoned and freshly-imported books are left off. Recency uses
 * `updatedAt` (the library's "Updated" sort key) so the row matches the app's
 * existing sort convention. NB: `updatedAt` is last-modified (also bumped by
 * status/metadata edits and sync), not strictly last-read. Independent of the
 * main shelf's sort/grouping — always a flat, recency slice.
 */
export const selectRecentShelfBooks = (books: Book[], count: number): Book[] => {
  const byRecency = createBookSorter(LibrarySortByType.Updated, '');
  return books
    .filter(isCurrentlyReadingBook)
    .sort((a, b) => -byRecency(a, b))
    .slice(0, count);
};

/**
 * Build a `groupName -> max(book.updatedAt)` map for all groups touched by
 * the given books. Each book bumps both its direct group and every ancestor
 * group along its path (e.g. a book in "Literature/Fiction" also bumps
 * "Literature"), so parent groups don't sink just because their direct
 * members are stale.
 */
export const buildGroupNameUpdatedAt = (books: Book[]): Map<string, number> => {
  const map = new Map<string, number>();
  for (const book of books) {
    if (!book.groupName || !book.updatedAt) continue;
    let path: string | undefined = book.groupName;
    while (path) {
      const prev = map.get(path) ?? 0;
      if (book.updatedAt > prev) map.set(path, book.updatedAt);
      const slash = path.lastIndexOf('/');
      path = slash === -1 ? undefined : path.slice(0, slash);
    }
  }
  return map;
};

export const getBreadcrumbs = (currentPath: string) => {
  if (!currentPath) return [];
  const segments = currentPath.split('/');
  return segments.map((segment, index) => ({
    name: segment,
    path: segments.slice(0, index + 1).join('/'),
  }));
};

/**
 * Parse a combined author string into individual author names.
 * Handles common separators like ", ", " & ", " and ", but keeps a name
 * written last name first ("Hale, Tessa") whole in a book of that language.
 * `onePerson` says each part names one person (see isLastNameFirst).
 */
export const parseAuthors = (
  authorString: string,
  bookLang?: string | string[],
  onePerson = false,
): string[] => {
  if (!authorString || !authorString.trim()) {
    return [];
  }

  const authors = authorString
    .split(/\s*(?:&|\band\b)\s*/i)
    .flatMap((part) => (isLastNameFirst(part, bookLang, onePerson) ? [part] : part.split(',')))
    .map((author) => author.trim())
    .filter((author) => author.length > 0);

  return authors;
};

/**
 * A book's authors. The stored author joins separate creators in the book's
 * language ("A und B", "A y B"), and parsing that join can't tell a
 * conjunction from a name ("José Ortega y Gasset"), so read the creators
 * while the stored author is still their join, not a user's edit.
 *
 * Each of several creators, an EPUB's dc:creator (or the OPDS author that
 * replaced it) and a MOBI creator record names one person, so its comma is
 * part of the name ("Le Guin, Ursula Kroeber", #8237). A PDF's Author, a
 * comic's Writer or an Audiobookshelf author is free text that may list several.
 */
export const getBookAuthors = (book: Book): string[] => {
  const creators = book.metadata?.author;
  if (!creators || formatAuthors(creators, book.primaryLanguage) !== book.author) {
    return parseAuthors(book.author, book.primaryLanguage);
  }
  const onePerson =
    (Array.isArray(creators) && creators.length > 1) ||
    ['EPUB', 'MOBI', 'AZW', 'AZW3'].includes(book.format);
  return getContributorNames(creators).flatMap((name) =>
    parseAuthors(name, book.primaryLanguage, onePerson),
  );
};

// A sort compares each book many times, and a book can be edited in place.
const authorSortValues = new WeakMap<Book, { inputs: unknown[]; uiLang: string; value: string }>();

/** A book sorts under its first author, last name first: "Pratchett, Terry" (#8585). */
const getAuthorSortValue = (book: Book): string => {
  const { author, metadata, primaryLanguage, format } = book;
  const inputs = [author, metadata?.author, primaryLanguage, format];
  const cached = authorSortValues.get(book);
  if (
    cached?.inputs.every((input, i) => input === inputs[i]) &&
    (!cached.uiLang || cached.uiLang === getUserLang())
  ) {
    return cached.value;
  }
  const first = getBookAuthors(book)[0] ?? '';
  const lang = book.primaryLanguage || 'en';
  const value = isLastNameFirst(first, lang, true) ? first : formatAuthors(first, lang, true);
  // The UI language picks a creator's name when it has one per script.
  const translated = [metadata?.author]
    .flat()
    .some((creator) => typeof creator === 'object' && typeof creator?.name === 'object');
  authorSortValues.set(book, { inputs, uiLang: translated ? getUserLang() : '', value });
  return value;
};

/**
 * Create groups from books based on the groupBy setting.
 * Returns a mix of BooksGroup and ungrouped Book items.
 */
export const createBookGroups = (
  books: Book[],
  groupBy: LibraryGroupByType,
): (Book | BooksGroup)[] => {
  // Filter out deleted books
  const activeBooks = books.filter((book) => !book.deletedAt);

  if (groupBy === LibraryGroupByType.None) {
    return activeBooks;
  }

  if (groupBy === LibraryGroupByType.Series) {
    return createSeriesGroups(activeBooks);
  }

  if (groupBy === LibraryGroupByType.Author) {
    return createAuthorGroups(activeBooks);
  }

  if (groupBy === LibraryGroupByType.Tag) {
    return createValueGroups(activeBooks, 'tag', getBookTags);
  }

  if (groupBy === LibraryGroupByType.Subject) {
    return createValueGroups(activeBooks, 'subject', getBookSubjects);
  }
  if (groupBy === LibraryGroupByType.Status) {
    return createValueGroups(
      activeBooks,
      'status',
      // `readingStatus` is an optional annotation, not a lifecycle field:
      // nothing stamps it at import, and opening a book *clears* 'unread' back
      // to `undefined`. Grouping on it alone therefore partitions badly — on a
      // real 750-book library it dropped 414 never-opened books out of the
      // shelf entirely and left "Unread" holding the 1 book that had been
      // manually re-marked. So derive both ends instead: 'reading' from the
      // predicate the recently-read shelf and home-screen widget already share
      // (#1010 asks for exactly that shelf), and 'unread' as the resting state
      // for a book with no status and no progress. Every book lands in exactly
      // one bucket and nothing is left ungrouped.
      (book) =>
        isCurrentlyReadingBook(book)
          ? ['reading' satisfies ReadingStatus]
          : [book.readingStatus ?? ('unread' satisfies ReadingStatus)],
      (status) => READING_STATUS_LABELS[status as ReadingStatus] ?? status,
    );
  }

  if (isCalibreGroupBy(groupBy)) {
    return createValueGroups(activeBooks, groupBy, (book) => getCalibreGroupValues(book, groupBy));
  }

  // 'group' mode is handled separately by generateBookshelfItems
  return activeBooks;
};

/**
 * Group books by series metadata.
 * Books without series appear as individual items.
 */
const createSeriesGroups = (books: Book[]): (Book | BooksGroup)[] => {
  const seriesMap = new Map<string, Book[]>();
  const ungroupedBooks: Book[] = [];

  for (const book of books) {
    const seriesName = book.metadata?.series?.trim();

    if (seriesName) {
      const existing = seriesMap.get(seriesName);
      if (existing) {
        existing.push(book);
      } else {
        seriesMap.set(seriesName, [book]);
      }
    } else {
      ungroupedBooks.push(book);
    }
  }

  const groups: BooksGroup[] = Array.from(seriesMap.entries()).map(([seriesName, seriesBooks]) => ({
    id: md5Fingerprint(`series:${seriesName}`),
    name: seriesName,
    displayName: seriesName,
    books: seriesBooks,
    updatedAt: Math.max(...seriesBooks.map((b) => b.updatedAt)),
  }));

  return [...groups, ...ungroupedBooks];
};

/**
 * Group books by author.
 * Books with multiple authors appear in ALL matching author groups.
 * Books without author appear as individual items.
 */
const createAuthorGroups = (books: Book[]): (Book | BooksGroup)[] => {
  const authorMap = new Map<string, Book[]>();
  const ungroupedBooks: Book[] = [];

  for (const book of books) {
    const authorString = book.author?.trim();

    if (!authorString) {
      ungroupedBooks.push(book);
      continue;
    }

    const authors = getBookAuthors(book);

    if (authors.length === 0) {
      ungroupedBooks.push(book);
      continue;
    }

    // Add book to each author's group
    for (const author of authors) {
      const existing = authorMap.get(author);
      if (existing) {
        existing.push(book);
      } else {
        authorMap.set(author, [book]);
      }
    }
  }

  const groups: BooksGroup[] = Array.from(authorMap.entries()).map(([authorName, authorBooks]) => ({
    id: md5Fingerprint(`author:${authorName}`),
    name: authorName,
    displayName: authorName,
    books: authorBooks,
    updatedAt: Math.max(...authorBooks.map((b) => b.updatedAt)),
  }));

  return [...groups, ...ungroupedBooks];
};

const createValueGroups = (
  books: Book[],
  namespace: 'tag' | 'subject' | 'status' | CalibreGroupByType,
  getValues: (book: Book) => string[],
  /**
   * Maps an internal value to a translation *key*. Supply this only for
   * namespaces whose values are enums we own; the resulting groups are flagged
   * `localized` so the UI translates them. Omit it for user-authored values
   * (tags, subjects) so a tag literally named "Unread" renders verbatim.
   */
  getDisplayKey?: (value: string) => string,
): (Book | BooksGroup)[] => {
  const valueMap = new Map<string, Book[]>();
  const ungroupedBooks: Book[] = [];
  for (const book of books) {
    const values = getValues(book);
    if (!values.length) {
      ungroupedBooks.push(book);
      continue;
    }
    for (const value of values) {
      const existing = valueMap.get(value);
      if (existing) existing.push(book);
      else valueMap.set(value, [book]);
    }
  }

  const groups = Array.from(valueMap, ([name, groupBooks]): BooksGroup => {
    const group: BooksGroup = {
      id: md5Fingerprint(`${namespace}:${name}`),
      name,
      displayName: getDisplayKey ? getDisplayKey(name) : name,
      books: groupBooks,
      updatedAt: Math.max(...groupBooks.map(({ updatedAt }) => updatedAt)),
    };
    if (getDisplayKey) group.localized = true;
    return group;
  });
  return [...groups, ...ungroupedBooks];
};

export const resolveCurrentShelfBooks = (
  books: Book[],
  groupBy: LibraryGroupByType,
  groupId = '',
  manualGroupName?: string,
): Book[] => {
  const activeBooks = books.filter((book) => !book.deletedAt);
  if (!groupId) return activeBooks;
  if (groupBy === LibraryGroupByType.None) return [];
  if (groupBy === LibraryGroupByType.Group) {
    if (!manualGroupName) return [];
    const descendantPrefix = `${manualGroupName}/`;
    return activeBooks.filter(
      ({ groupName }) => groupName === manualGroupName || groupName?.startsWith(descendantPrefix),
    );
  }
  return findGroupById(createBookGroups(activeBooks, groupBy), groupId)?.books ?? [];
};

/**
 * Create a sorter for books within a group.
 * For series groups: sort by seriesIndex first (always ascending), then by global sort for items without index.
 * For other groupings: when a secondary key is supplied, sort by secondary key first (in its own
 *   direction), with the primary global sort as tiebreaker. Without secondary, follow global sort setting.
 *   A saved `sortOrder` is followed in rank order instead: it always has a rank 2, so leading
 *   with it would make whatever sits second the in-group order (#7786).
 * @param sortAscending - When true (default), sort direction is ascending. Series index is always
 *   ascending regardless of this flag; the flag affects the fallback / primary tiebreaker only.
 * @param secondarySortBy - When non-'none' and no `sortOrder` is given, acts as the *primary*
 *   within-group ordering for non-series groupings (matches the user's mental model: "group by
 *   author, then sort by series" should land series order inside each author, #4307).
 * @param secondaryAscending - Direction of the secondary key, independent of `sortAscending`
 *   (issue #5119).
 */
export const createWithinGroupSorter = (
  groupBy: LibraryGroupByType,
  sortBy: LibrarySortByType,
  uiLanguage: string,
  sortAscending: boolean = true,
  secondarySortBy: LibrarySecondarySortByType = 'none',
  secondaryAscending: boolean = true,
  pageDurations?: Readonly<Record<string, number>>,
  sortOrder?: LibrarySortCriterion[],
) => {
  const hasSortOrder = Boolean(sortOrder && sortOrder.length > 0);
  const fallbackCompare = createBookSorter(
    sortBy,
    uiLanguage,
    'none',
    sortAscending,
    secondaryAscending,
    pageDurations,
    hasSortOrder ? sortOrder : undefined,
  );

  return (a: Book, b: Book): number => {
    if (groupBy === LibraryGroupByType.Series) {
      if (a.format === 'CBZ' || b.format === 'CBZ')
        return compareComicChapters(a, b) || fallbackCompare(a, b);
      const aIndex = a.metadata?.seriesIndex;
      const bIndex = b.metadata?.seriesIndex;

      // Both have series index - always sort ascending by index
      if (aIndex != null && bIndex != null) {
        return aIndex - bIndex;
      }

      // Only one has series index - the one with index comes first
      if (aIndex != null) return -1;
      if (bIndex != null) return 1;

      // Neither has series index - fall back to global sort with direction
      return fallbackCompare(a, b);
    }

    // For author and other non-series groupings: when a secondary key is provided,
    // use it as the within-group primary order with the global key as tiebreaker.
    if (secondarySortBy !== 'none' && !hasSortOrder) {
      const bySecondary = compareBookByCriterion(
        a,
        b,
        secondarySortBy,
        secondaryAscending,
        uiLanguage,
        pageDurations,
      );
      if (bySecondary !== 0) return bySecondary;
    }

    return fallbackCompare(a, b);
  };
};

/**
 * Get the sort value from a book for comparison with groups.
 */
export const getBookSortValue = (book: Book, sortBy: LibrarySortByType): number | string => {
  switch (sortBy) {
    case LibrarySortByType.Title:
      return getTitleSortValue(book);

    case LibrarySortByType.Author:
      return getAuthorSortValue(book);

    case LibrarySortByType.Updated:
      return book.updatedAt;

    case LibrarySortByType.Created:
      return book.createdAt;

    case LibrarySortByType.Format:
      return book.format;

    case LibrarySortByType.Progress:
      return getBookReadRatio(book);

    case LibrarySortByType.Pages:
      return getBookPageCount(book) ?? 0;

    case LibrarySortByType.Published: {
      const publishedTime = new Date(book.metadata?.published || UNDATED_PUBLISHED).getTime();
      return isNaN(publishedTime) ? 0 : publishedTime;
    }

    case LibrarySortByType.TimeRemaining:
      // Return Infinity if a book does not have time remaining (ie. if the book is unread or finished) so it is sorted after books with time remaining
      return getTimeRemainingMinutes(book) ?? Infinity;

    default:
      return book.updatedAt;
  }
};

/**
 * Get the aggregate sort value from a group for sorting groups.
 */
export const getGroupSortValue = (
  group: BooksGroup,
  sortBy: LibrarySortByType,
  groupBy?: LibraryGroupByType,
): number | string => {
  const books = group.books;
  // A subgroup's name is its full path ("Languages/Chinese"); it sorts among
  // the parent group's books by its own name, as it is shown (#7062).
  const shownName = groupBy === LibraryGroupByType.Group ? group.displayName : group.name;
  // Under Title, "The Expanse" sorts under E, as a book with that title would (#7786).
  const name = sortBy === LibrarySortByType.Title ? stripLeadingArticle(shownName) : shownName;

  if (books.length === 0) {
    return sortBy === LibrarySortByType.Title ||
      sortBy === LibrarySortByType.Series ||
      sortBy === LibrarySortByType.Author ||
      sortBy === LibrarySortByType.Format
      ? name
      : 0;
  }

  switch (sortBy) {
    case LibrarySortByType.Title:
    case LibrarySortByType.Series:
    case LibrarySortByType.Format:
      return name;

    case LibrarySortByType.Author: {
      if (groupBy === LibraryGroupByType.Author) {
        // Author group: format the group name (single author) with last-name-first
        return isLastNameFirst(group.name, 'en', true)
          ? group.name
          : formatAuthors(group.name, 'en', true);
      }
      if (groupBy === LibraryGroupByType.Series) {
        // Series group: use the first book's author for sorting
        return getAuthorSortValue(books[0]!);
      }
      // Custom/other groups: fall back to group name
      return name;
    }

    case LibrarySortByType.Updated:
      // Return the most recent updatedAt
      return Math.max(...books.map((b) => b.updatedAt));

    case LibrarySortByType.Created:
      // Return the most recent createdAt
      return Math.max(...books.map((b) => b.createdAt));

    case LibrarySortByType.Progress:
      // Return the most-progressed book's read ratio
      return Math.max(...books.map((b) => getBookReadRatio(b)));

    case LibrarySortByType.Pages:
      // Return the group's total page count
      return books.reduce((sum, b) => sum + (getBookPageCount(b) ?? 0), 0);

    case LibrarySortByType.Published: {
      // Return the most recent published date
      const publishedDates = books
        .map((b) => b.metadata?.published)
        .filter((d): d is string => !!d)
        .map((d) => new Date(d).getTime())
        .filter((t) => !isNaN(t));

      return publishedDates.length > 0
        ? Math.max(...publishedDates)
        : new Date(UNDATED_PUBLISHED).getTime();
    }

    case LibrarySortByType.TimeRemaining:
      // Return book with least amount of time remaining
      return Math.min(...books.map((b) => getTimeRemainingMinutes(b) ?? Infinity));

    default:
      return Math.max(...books.map((b) => b.updatedAt));
  }
};

/**
 * Compare two sort values (string or number) for sorting.
 */
export const compareSortValues = (
  aValue: number | string,
  bValue: number | string,
  uiLanguage: string,
  sortBy?: LibrarySortByType,
): number => {
  // String comparison for text-based sorts
  if (typeof aValue === 'string' && typeof bValue === 'string') {
    return sortBy === LibrarySortByType.Title
      ? compareTitles(aValue, bValue, uiLanguage)
      : compareText(aValue, bValue, uiLanguage);
  }

  // Numeric comparison for date-based sorts
  if (typeof aValue === 'number' && typeof bValue === 'number') {
    if (aValue === bValue || (!Number.isFinite(aValue) && !Number.isFinite(bValue))) return 0;
    return aValue - bValue;
  }

  return 0;
};

/** Compare groups with each other and with books outside a group. */
export const createGroupSorter = (
  sortBy: LibrarySortByType,
  uiLanguage: string,
  groupBy?: LibraryGroupByType,
  ascending = true,
  pageDurations?: Readonly<Record<string, number>>,
  order?: LibrarySortCriterion[],
) => {
  // A group may be compared many times. Its books can change between sorts.
  const values = new Map<BooksGroup, Partial<Record<LibrarySortByType, string | number>>>();
  const timeLeft = (book: Book) =>
    getDisplayedTimeRemaining(book, pageDurations?.[book.hash]) ?? Infinity;
  const value = (item: Book | BooksGroup, by: LibrarySortByType) => {
    if (!('books' in item)) {
      if (order?.length && by === LibrarySortByType.TimeRemaining) return timeLeft(item);
      if (order?.length && by === LibrarySortByType.Series) return item.metadata?.series || '';
      return getBookSortValue(item, by);
    }
    let cached = values.get(item);
    if (!cached) {
      cached = {};
      values.set(item, cached);
    }
    return (cached[by] ??=
      order?.length && by === LibrarySortByType.TimeRemaining
        ? Math.min(...item.books.map(timeLeft))
        : getGroupSortValue(item, by, groupBy));
  };

  return (a: Book | BooksGroup, b: Book | BooksGroup): number => {
    if (!order?.length) {
      const cmp = compareSortValues(value(a, sortBy), value(b, sortBy), uiLanguage, sortBy);
      return ascending ? cmp : -cmp;
    }
    for (const criterion of order) {
      const aValue = value(a, criterion.by);
      const bValue = value(b, criterion.by);
      let cmp = compareSortValues(aValue, bValue, uiLanguage, criterion.by);
      // Place the group before its own series. A title tiebreaker here can make the order cyclic.
      if (cmp === 0 && criterion.by === LibrarySortByType.Series) {
        cmp = Number('books' in b) - Number('books' in a);
      }
      if (cmp === 0 || Number.isNaN(cmp)) continue;
      // Books without a displayed time stay last in both directions.
      const missingTime =
        criterion.by === LibrarySortByType.TimeRemaining &&
        Number.isFinite(aValue) !== Number.isFinite(bValue);
      return missingTime || criterion.ascending ? cmp : -cmp;
    }
    return 0;
  };
};

export type BookContextMenuItemId =
  | 'select'
  | 'group'
  | 'markFinished'
  | 'markUnread'
  | 'markAbandoned'
  | 'clearStatus'
  | 'showDetails'
  | 'showInFinder'
  | 'searchGoodreads'
  | 'download'
  | 'upload'
  | 'share'
  | 'sendNearby'
  | 'offlineDownload'
  | 'offlineRemove'
  | 'delete';

/**
 * Build a new Book with an explicit reading status. Stamps both `updatedAt`
 * (so the library sync picks it up) and `readingStatusUpdatedAt` (so the
 * field-level merge resolves status independently of progress). Use this for
 * every deliberate status edit so the timestamp is never forgotten.
 */
export const withReadingStatus = (book: Book, status: ReadingStatus | undefined): Book => {
  const now = Date.now();
  return { ...book, readingStatus: status, readingStatusUpdatedAt: now, updatedAt: now };
};

/**
 * The books of a series from its first number up to `book`, when one before
 * `book` isn't finished yet.
 */
export const unfinishedSeriesUpTo = (book: Book, library: Book[]): Book[] => {
  const numbered = releaseOf(book, library).filter((other) => seriesLabel(other) !== undefined);
  const books = numbered.slice(0, numbered.indexOf(book) + 1);
  return books.slice(0, -1).some((other) => other.readingStatus !== 'finished') ? books : [];
};

type ReadingStatusFields = Pick<Book, 'readingStatus' | 'readingStatusUpdatedAt'>;

/**
 * Field-level last-writer-wins for reading status: return whichever side's
 * status was set more recently (ties → `a`). Missing timestamp = epoch 0.
 * The book row's `updatedAt` is dominated by page-turn progress, so status
 * must be resolved by its own timestamp or progress would clobber it.
 */
export const pickFresherReadingStatus = (
  a: ReadingStatusFields,
  b: ReadingStatusFields,
): ReadingStatusFields => {
  const at = (x: ReadingStatusFields) => x.readingStatusUpdatedAt ?? 0;
  const winner = at(a) >= at(b) ? a : b;
  return {
    readingStatus: winner.readingStatus,
    readingStatusUpdatedAt: winner.readingStatusUpdatedAt,
  };
};

const copyKey = ({ metaHash, format }: Book) => metaHash && `${metaHash}:${format}`;

/**
 * Give a book the newest status another copy of it was pulled with. A catalog such as
 * calibre's repacks a book on every download, so each device can have a file, and a row, of
 * its own (#10256).
 *
 * Only "finished" and "abandoned" cross, and only when set since this copy was added: an
 * updated file of a finished book starts over as unread (#6871), which is no news about the
 * others. Page counts that differ are two editions.
 */
export const makeCopyStatusMerge = (pulled: Book[]): ((book: Book) => Book) => {
  const copies = new Map<string, Book[]>();
  for (const copy of pulled) {
    const key = copyKey(copy);
    const isDone = copy.readingStatus === 'finished' || copy.readingStatus === 'abandoned';
    if (key && isDone && !copy.deletedAt) copies.set(key, [...(copies.get(key) ?? []), copy]);
  }
  return (book) => {
    let merged = book;
    if (book.deletedAt) return book;
    for (const copy of copies.get(copyKey(book) || '') ?? []) {
      const setAt = copy.readingStatusUpdatedAt ?? 0;
      const isOtherEdition =
        !!copy.pageCount && !!book.pageCount && copy.pageCount !== book.pageCount;
      if (copy.hash === book.hash || isOtherEdition || setAt <= book.createdAt) continue;
      const status = pickFresherReadingStatus(merged, copy);
      if (status.readingStatusUpdatedAt === merged.readingStatusUpdatedAt) continue;
      merged = { ...merged, ...status, syncedAt: null };
    }
    return merged;
  };
};

type CoverFields = Pick<Book, 'coverHash' | 'coverUpdatedAt'>;
type CoverSyncFields = Pick<
  Book,
  'coverHash' | 'coverUpdatedAt' | 'coverDownloadedAt' | 'deletedAt' | 'uploadedAt' | 'url'
>;

const coverMs = (t?: number | null) => t ?? 0;

/**
 * Decide whether a peer should (re)download a book's cover from the cloud
 * (issue #4544). True when the synced book is in the cloud AND either:
 *  - this device has never fetched the cover (first download), or
 *  - a newer cover edit exists (synced `coverUpdatedAt` strictly newer) whose
 *    content hash differs from the local one.
 *
 * Gating on `coverUpdatedAt` (not just the hash) prevents two failure modes:
 *  - churn: once a device adopts the synced `coverUpdatedAt` after downloading,
 *    the comparison stops firing on every subsequent sync;
 *  - the unpushed-local-edit race: a device that just edited its cover (newer
 *    local `coverUpdatedAt`) is not made to overwrite it with the stale cloud
 *    copy before its own push lands.
 */
export const needsCoverRefresh = (local: CoverSyncFields, synced: CoverSyncFields): boolean => {
  if (synced.deletedAt) return false;
  if (!synced.uploadedAt) {
    // A feed can have a custom cover in storage without a book file (#9096).
    if (!isFeedBook(synced) || !synced.coverHash) return false;
    if (coverMs(local.coverUpdatedAt) > coverMs(synced.coverUpdatedAt)) return false;
  }
  if (!local.coverDownloadedAt) return true; // first download
  if (!synced.coverHash) return false; // nothing to compare (legacy book)
  if (coverMs(synced.coverUpdatedAt) <= coverMs(local.coverUpdatedAt)) return false;
  return synced.coverHash !== local.coverHash;
};

/**
 * Field-level last-writer-wins for the cover, by `coverUpdatedAt` (ties →
 * `local`, which already holds the file). Mirrors {@link pickFresherReadingStatus}:
 * the row's `updatedAt` is dominated by page-turn progress, so the cover must be
 * resolved by its own timestamp or progress would clobber a cover edit.
 */
export const pickFresherCover = (local: CoverFields, synced: CoverFields): CoverFields =>
  coverMs(synced.coverUpdatedAt) > coverMs(local.coverUpdatedAt)
    ? { coverHash: synced.coverHash, coverUpdatedAt: synced.coverUpdatedAt }
    : { coverHash: local.coverHash, coverUpdatedAt: local.coverUpdatedAt };

type MetadataFields = Pick<Book, 'title' | 'author' | 'tags' | 'metadata' | 'metadataUpdatedAt'>;

/**
 * Field-level last-writer-wins for the metadata group (title, author, tags,
 * metadata), by `metadataUpdatedAt` (issue #5438). Mirrors
 * {@link pickFresherReadingStatus} / {@link pickFresherCover}: the row's
 * `updatedAt` is dominated by page-turn progress, so a metadata edit must be
 * resolved by its own timestamp or reading the book on another device would
 * clobber it. Returns null when neither side's stamp is strictly fresher —
 * notably the unstamped legacy case — so the caller keeps the row-level
 * winner's fields (legacy behavior) instead of grafting.
 */
export const pickFresherMetadata = (
  local: MetadataFields,
  synced: MetadataFields,
): MetadataFields | null => {
  const localMs = local.metadataUpdatedAt ?? 0;
  const syncedMs = synced.metadataUpdatedAt ?? 0;
  if (localMs === syncedMs) return null;
  const winner = localMs > syncedMs ? local : synced;
  return {
    title: winner.title,
    author: winner.author,
    tags: winner.tags,
    metadata: winner.metadata,
    metadataUpdatedAt: winner.metadataUpdatedAt,
  };
};

/**
 * Resolve the ordered list of context-menu item ids for a book from its state.
 *
 * The native menu MUST be built from this list in a single `Menu.new({ items })`
 * call. Appending items one at a time with un-awaited `Menu.append()` promises
 * races on the Tauri IPC boundary, so the items land in a non-deterministic
 * order and the menu appears to shuffle on every open (issue #4389).
 */
export const getBookContextMenuItemIds = (
  book: Book,
  opts?: { localSend?: boolean; absOffline?: boolean },
): BookContextMenuItemId[] => {
  const ids: BookContextMenuItemId[] = ['select', 'group'];
  ids.push(book.readingStatus === 'finished' ? 'markUnread' : 'markFinished');
  if (book.readingStatus !== 'abandoned') ids.push('markAbandoned');
  // "Clear Status" is offered only when the book has an explicit status set.
  if (
    book.readingStatus === 'finished' ||
    book.readingStatus === 'unread' ||
    book.readingStatus === 'abandoned'
  ) {
    ids.push('clearStatus');
  }
  ids.push('showDetails', 'showInFinder', 'searchGoodreads');
  // A feed book has no file to move: every transfer action would fail, and the
  // share dialog uploads before it can hand out a link (issue #5307).
  if (!isFeedBook(book)) {
    if (book.uploadedAt && !book.downloadedAt) ids.push('download');
    // A book server's book stays out of cloud storage: the server holds the file.
    // So does an imported M4B, until syncing audio is decided (#8770).
    if (!book.uploadedAt && book.downloadedAt && !isServerSyncedBook(book) && !isAudiobook(book)) {
      ids.push('upload');
    }
    // Share is offered for any local-or-uploaded book; the dialog uploads first
    // if the book hasn't been pushed yet.
    if ((book.downloadedAt || book.uploadedAt) && !isAudiobook(book)) ids.push('share');
    // LocalSend needs the file on this device; cloud-only books are excluded.
    if (opts?.localSend && (book.downloadedAt || book.filePath)) ids.push('sendNearby');
  }
  // Keep an Audiobookshelf book's media on the device (#6256); needs a native
  // filesystem, so the caller enables it on Tauri only.
  if (opts?.absOffline && isAbsOfflineCapable(book)) {
    ids.push(book.absDownloadedAt ? 'offlineRemove' : 'offlineDownload');
  }
  ids.push('delete');
  return ids;
};

/** The group every book shares, or undefined when they don't share one. */
export const getCommonGroupName = (books: Book[]): string | undefined => {
  const name = books[0]?.groupName;
  return name && books.every((book) => book.groupName === name) ? name : undefined;
};
