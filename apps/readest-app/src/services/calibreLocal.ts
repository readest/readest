import { invoke } from '@tauri-apps/api/core';
import { message } from '@tauri-apps/plugin-dialog';
import { iso6392 } from 'iso-639-2';
import type { Book } from '@/types/book';
import type { AppService } from '@/types/system';
import { applyBookTagDelta, type BookTagEdits } from '@/app/library/utils/libraryUtils';
import { getFilename, joinScannedPath } from '@/utils/path';
import { fullMD5 } from '@/utils/md5';
import { CalibreCorruptMetadata, prepareCalibreEpub } from './calibreEpub';
import { confirmedCalibreRemovals } from './calibreIncomingDelete';
import { eventDispatcher } from '@/utils/event';
import { diffSnapshots, type DiffInterceptor } from '@/utils/diffSnapshots';
import { isStoragePermissionError, requestStoragePermission } from '@/utils/permission';
import {
  discardCalibreChanges,
  resolveCalibreChanges,
  diffStageLocalCalibre,
  withCalibreMetadataLock,
} from './calibreStagedChanges';

export type CalibreEntry = [uuid: string, path: string, format: string];
const extraFields = [
  'publisher',
  'description',
  'isbn',
  'published',
  'series',
  'seriesIndex',
  'language',
] as const;
type ExtraField = (typeof extraFields)[number];
type ExtraFields = Partial<Record<ExtraField, string | null>>;
export const shortLanguage = (code: string) =>
  iso6392.find((lang) => lang.iso6392T === code || lang.iso6392B === code)?.iso6391 || code;
const primaryLanguage = (code: string | string[] | undefined) =>
  Array.isArray(code) ? code[0] : code;
export const calibreLanguage = (code: string | string[] | undefined) => {
  const base = primaryLanguage(code)?.trim().toLowerCase().split('-')[0];
  const lang = iso6392.find(
    (lang) => base && (lang.iso6391 === base || lang.iso6392T === base || lang.iso6392B === base),
  );
  return lang ? lang.iso6392T || lang.iso6392B : null;
};
export const canonicalDate = (value: string | undefined) => {
  const date = value?.trim().split('T')[0];
  return !date
    ? null
    : date.length === 4
      ? date + '-01-01'
      : date.length === 7
        ? date + '-01'
        : date;
};
const applyExtra = (values: ExtraFields) =>
  Object.fromEntries(
    Object.entries(values).map(([field, value]) => [
      field,
      value == null
        ? undefined
        : field === 'seriesIndex'
          ? Number(value)
          : field === 'language'
            ? shortLanguage(value)
            : value,
    ]),
  );
const readExtra = (book: Book): ExtraFields => {
  const metadata = book.metadata;
  return {
    publisher: metadata?.publisher || null,
    description: metadata?.description || null,
    isbn: metadata?.isbn || null,
    published: canonicalDate(metadata?.published),
    series: metadata?.series || null,
    seriesIndex:
      metadata?.series && Number.isFinite(metadata.seriesIndex)
        ? String(metadata.seriesIndex)
        : null,
    language: calibreLanguage(metadata?.language),
  };
};
type CalibreRow = ExtraFields & {
  uuid: string;
  path: string;
  name: string;
  format: string;
  title: string;
  authors: string | null;
  tags: string | null;
  series: string | null;
  series_index: number;
  size: number;
};

// Keep the plugin's preferred format order, subject to the dialog's filters.
const formats = [
  'epub',
  'pdf',
  'azw3',
  'mobi',
  'azw',
  'fb2',
  'fbz',
  'cbz',
  'txt',
  'md',
  'html',
  'htm',
];

export type CalibreDiffOperation = [
  side: 'local' | 'calibre',
  action: 'append' | 'delete' | 'change' | 'unknown_',
  path: string,
];

export const supportsCalibreFolder = (app: Pick<AppService, 'appPlatform' | 'isIOSApp'>) =>
  app.appPlatform === 'tauri' && !app.isIOSApp;

export function diffCheckCalibreToReadest(
  local: CalibreEntry[],
  calibre: CalibreEntry[],
  unresolvedPaths: string[] = [],
  intercept?: DiffInterceptor<CalibreEntry>,
) {
  // Implement aswell as Files, below metadata to Readest
  const key = ([uuid, , format]: CalibreEntry) => `${uuid}:${format}`;
  const valid = ([uuid, path, format]: CalibreEntry) => !!(uuid && path && format);
  const unresolved = new Set(unresolvedPaths);
  const operations: CalibreDiffOperation[] = [...unresolved].map((path) => [
    'calibre',
    'unknown_',
    path,
  ]);
  for (const [side, entries] of [
    ['local', local],
    ['calibre', calibre],
  ] as const) {
    for (const entry of entries) {
      if (!valid(entry)) operations.push([side, 'unknown_', entry[1]]);
    }
  }
  // An incomplete snapshot cannot establish that a book was deleted.
  const knownEntries = calibre.filter((entry) => valid(entry) && !unresolved.has(entry[1]));
  const diff = diffSnapshots(
    local.filter(valid),
    knownEntries,
    key,
    (a, b) => a[1] === b[1],
    intercept,
  );
  const append = diff.added;
  const del = operations.length ? [] : diff.removed;
  for (const entry of append) operations.push(['local', 'append', entry[1]]);
  for (const entry of del) operations.push(['local', 'delete', entry[1]]);
  for (const entry of diff.changed) operations.push(['local', 'change', entry[1]]);
  return { append, del, operations };
}

export const diffCheckCalibreLocal = diffCheckCalibreToReadest;

export const calibreEntry = (row: CalibreRow, directory: string): CalibreEntry => [
  row.uuid.toLowerCase(),
  joinScannedPath(directory, `${row.path}/${row.name}.${row.format.toLowerCase()}`),
  ['htm', 'mhtml', 'mht'].includes(row.format.toLowerCase()) ? 'HTML' : row.format.toUpperCase(),
];

type CalibreReader = Pick<
  AppService,
  | 'appPlatform'
  | 'isIOSApp'
  | 'exists'
  | 'stats'
  | 'readFile'
  | 'writeFile'
  | 'resolveFilePath'
  | 'deleteFile'
>;

const calibreIdentityKey = (folder: string) =>
  `readest.calibre.libraryId:${folder.replace(/\\/g, '/').replace(/\/+$/, '')}`;
export const getRememberedCalibreIdentity = (folder: string) =>
  localStorage.getItem(calibreIdentityKey(folder));

export class CalibreLibraryChanged extends Error {
  constructor() {
    super('A different Calibre library is now at this path. Unlink and re-link it to continue.');
  }
}
export function rememberCalibreIdentity(folder: string, id: string) {
  const key = calibreIdentityKey(folder);
  const known = localStorage.getItem(key);
  if (known && known !== id) throw new CalibreLibraryChanged();
  if (!known) localStorage.setItem(key, id);
}
export function forgetCalibreIdentity(folder: string) {
  localStorage.removeItem(calibreIdentityKey(folder));
}

export async function acquireCalibreObject(
  app: CalibreReader,
  directory: string,
  extensions: string[],
  minSizeBytes: number,
) {
  if (!supportsCalibreFolder(app)) {
    throw new Error('Local Calibre folders are not supported on this platform');
  }
  const path = joinScannedPath(directory, 'metadata.db');
  const busy = async () =>
    (await app.exists(`${path}-wal`, 'None')) || (await app.exists(`${path}-journal`, 'None'));
  if (await busy()) throw new Error('Calibre is writing its catalog');
  const before = await app.stats(path, 'None');
  const data = await app.readFile(path, 'None', 'binary');
  const after = await app.stats(path, 'None');
  if (
    typeof data === 'string' ||
    before.size !== after.size ||
    before.mtime?.getTime() !== after.mtime?.getTime() ||
    (await busy())
  ) {
    throw new Error('Could not read a stable Calibre catalog');
  }

  // Turso can create WAL files on open/close. Give it a temporary copy only.
  const snapshot = `calibre-${crypto.randomUUID()}.db`;
  try {
    await app.writeFile(snapshot, 'Temp', data);
    const { NativeDatabaseService } = await import('./database/nativeDatabaseService');
    const db = await NativeDatabaseService.open(
      `sqlite:${await app.resolveFilePath(snapshot, 'Temp')}`,
    );
    let rows: CalibreRow[];
    let libraryId: string;
    let bookUuids: Set<string> | undefined;
    try {
      const ids = await db.select<{ uuid: string }>('SELECT uuid FROM library_id LIMIT 2');
      if (ids.length !== 1 || !ids[0]?.uuid) throw new Error('Missing Calibre library identity');
      libraryId = ids[0].uuid;
      // Use all books, including books without formats or whose formats were filtered out.
      // An invalid or ambiguous UUID disables removals for this particular snapshot.
      const allBooks = await db.select<{ uuid: string | null }>('SELECT uuid FROM books');
      const uuids = allBooks.map(({ uuid }) => uuid?.toLowerCase().trim() ?? '');
      if (uuids.every(Boolean) && new Set(uuids).size === uuids.length) {
        bookUuids = new Set(uuids);
      }
      rows = await db.select<CalibreRow>(`
        SELECT b.uuid, b.path, b.title, b.series_index,
               (SELECT group_concat(name, ' & ') FROM (
                 SELECT a.name FROM authors a JOIN books_authors_link l ON l.author = a.id
                 WHERE l.book = b.id ORDER BY l.id
               )) AS authors,
               d.name, d.format, d.uncompressed_size AS size,
               (SELECT p.name FROM publishers p JOIN books_publishers_link l ON l.publisher = p.id WHERE l.book = b.id) AS publisher,
               (SELECT text FROM comments WHERE book = b.id) AS description,
               CASE WHEN substr(b.pubdate, 1, 4) <= '0101' THEN NULL ELSE substr(b.pubdate, 1, 10) END AS published,
               (SELECT l.lang_code FROM languages l JOIN books_languages_link bl ON l.id = bl.lang_code
                 WHERE bl.book = b.id ORDER BY bl.item_order, bl.id LIMIT 1) AS language,
               (SELECT val FROM identifiers WHERE book = b.id AND type = 'isbn') AS isbn,
               (SELECT group_concat(t.name, char(31)) FROM tags t
                JOIN books_tags_link l ON l.tag = t.id WHERE l.book = b.id) AS tags,
               (SELECT s.name FROM series s JOIN books_series_link l ON l.series = s.id
                WHERE l.book = b.id LIMIT 1) AS series
        FROM books b JOIN data d ON d.book = b.id
      `);
    } finally {
      await db.close();
    }

    const selected = new Map<string, CalibreRow>();
    for (const row of rows.sort(
      (a, b) => formats.indexOf(a.format.toLowerCase()) - formats.indexOf(b.format.toLowerCase()),
    )) {
      const ext = row.format.toLowerCase();
      if (!formats.includes(ext) || !extensions.includes(ext) || row.size < minSizeBytes) continue;
      if (
        !row.uuid ||
        !row.path ||
        !row.name ||
        /[\\:\x00]/.test(row.path) ||
        row.path
          .split('/')
          .some((part) => !part || part === '.' || part === '..' || part === '.caltrash') ||
        /[/\\:\x00]/.test(row.name)
      )
        continue;
      if (!selected.has(row.uuid)) selected.set(row.uuid, row);
    }
    const knownLibrary = localStorage.getItem(calibreIdentityKey(directory)) === libraryId;
    rememberCalibreIdentity(directory, libraryId);
    return { rows: [...selected.values()], knownBookUuids: knownLibrary ? bookUuids : undefined };
  } finally {
    await Promise.all(
      ['', '-wal', '-shm'].map((suffix) =>
        app.deleteFile(snapshot + suffix, 'Temp').catch(() => {}),
      ),
    );
  }
}

export const CalibreDirToLocal = acquireCalibreObject;

// The initial import already read the file. Only a later baseline change needs another parse.
export function shouldRefreshCalibreBookFile(
  book: Book,
  updated: Book,
  previousFileRevision?: string,
  currentFileRevision?: string,
) {
  return (
    !!book.calibreMetadataBaseline &&
    (book.calibreMetadataBaseline !== updated.calibreMetadataBaseline ||
      currentFileRevision !== previousFileRevision)
  );
}

export async function withCalibreWriteConsent<T>(
  directory: string,
  write: () => Promise<T>,
  isStillLinked: () => boolean,
): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (error !== 'CALIBRE_LIBRARY_NOT_AUTHORIZED') throw error;
  }
  if (
    !isStillLinked() ||
    !(await invoke<boolean>('authorize_calibre_library', { directory })) ||
    !isStillLinked()
  ) {
    throw new CalibreSaveCancelled();
  }
  return write();
}

export const revokeCalibreWriteConsent = () => invoke<void>('revoke_calibre_library');

export function calibreMeta_CalibreToReadest(
  book: Book,
  row: CalibreRow,
  [uuid, filePath]: CalibreEntry,
  normalize: (path: string) => string,
): Book | null {
  const tags = row.tags?.split('\u001f') ?? [];
  const author = row.authors || book.author;
  const series = row.series ?? undefined;
  const seriesIndex = series ? row.series_index : undefined;
  const fingerprint = (
    title: string,
    author: string,
    tags: string[],
    series?: string,
    index?: number,
  ) => JSON.stringify([title, author, [...tags].sort(), series, index]);
  const current = fingerprint(
    book.title,
    book.author,
    book.tags ?? [],
    book.metadata?.series,
    book.metadata?.seriesIndex,
  );
  const extra = Object.fromEntries(
    extraFields
      .filter((field) => field !== 'series' && field !== 'seriesIndex' && field in row)
      .map((field) => [field, row[field] ?? null]),
  ) as ExtraFields;
  const core = fingerprint(row.title, author, tags, series, seriesIndex);
  const old = JSON.parse(book.calibreMetadataBaseline || 'null');
  const baseline = Object.keys(extra).length ? JSON.stringify([...JSON.parse(core), extra]) : core;

  const samePath =
    book.calibreUuid === uuid && normalize(book.filePath ?? '') === normalize(filePath);

  if (samePath && book.calibreMetadataBaseline === baseline) return null;
  // A local override blocks only the affected field, not unrelated Calibre edits.
  const currentFields = JSON.parse(current) as unknown[];
  const overridden = (field: number) =>
    Array.isArray(old) && JSON.stringify(currentFields[field]) !== JSON.stringify(old[field]);
  const nextTitle = overridden(0) ? book.title : row.title;
  const nextAuthor = overridden(1) ? book.author : author;
  return {
    ...book,
    filePath,
    calibreUuid: uuid,
    calibreMetadataBaseline: baseline,
    title: nextTitle,
    author: nextAuthor,
    tags: overridden(2) ? book.tags : tags,
    metadata: {
      ...book.metadata,
      ...applyExtra(extra),
      title: nextTitle,
      author: nextAuthor,
      language:
        'language' in extra
          ? extra.language
            ? shortLanguage(extra.language)
            : ''
          : (book.metadata?.language ?? ''),
      series: overridden(3) ? book.metadata?.series : series,
      seriesIndex: overridden(4) ? book.metadata?.seriesIndex : seriesIndex,
    },
  };
}

type ReadestDiffField = readonly [field: 'tags' | 'metadata', value: string | undefined];

export function diffCheckReadestToCalibre(
  original: Book,
  updated: Book,
  intercept?: DiffInterceptor<ReadestDiffField>,
) {
  // Integrate Readest library, then changes to within document Files, then stage for push
  const fields = (book: Book): ReadestDiffField[] => [
    ['tags', JSON.stringify([...new Set(book.tags ?? [])].sort())],
    ['metadata', JSON.stringify(book.metadata)],
  ];
  const diff = diffSnapshots(
    fields(original),
    fields(updated),
    ([field]) => field,
    (a, b) => a[1] === b[1],
    intercept,
  );
  const changed = new Set(diff.changed.map(([field]) => field));
  return { tags: changed.has('tags'), metadata: changed.has('metadata') };
}

export function linkedCalibreUuid(directory: string, book: Book) {
  const normalize = (path: string) => {
    const key = path.replace(/\\/g, '/').replace(/\/+$/, '');
    return /^[a-z]:\//i.test(key) ? key.toLowerCase() : key;
  };
  return book.filePath && normalize(book.filePath).startsWith(normalize(directory) + '/')
    ? book.calibreUuid
    : undefined;
}

/** Capture Readest-only metadata edits without altering any ebook or catalog bytes. */
export function ReadestMetadataToStage(directory: string, before: Book, after: Book) {
  const uuid = linkedCalibreUuid(directory, before);
  if (!uuid) return;
  const localFields = (book: Book) =>
    Object.fromEntries(
      Object.entries(book.metadata ?? {}).filter(
        ([field]) =>
          !(extraFields as readonly string[]).includes(field) && !field.startsWith('coverImage'),
      ),
    );
  const localBefore = JSON.stringify(localFields(before));
  const value = JSON.stringify(localFields(after));
  if (localBefore === value) return;
  diffStageLocalCalibre([
    {
      directory,
      uuid,
      source: 'local',
      field: 'metadata',
      localBefore,
      calibreBefore: before.calibreMetadataBaseline ?? null,
      value,
    },
  ]);
}

/** Record only the affected book. This does not grant permission to move/delete its source. */
export function diffStageCalibreFileAction(
  directory: string,
  book: Book,
  operation: 'folder' | 'copy' | 'delete' | 'move',
  next: string | null,
) {
  const uuid = linkedCalibreUuid(directory, book);
  if (!uuid || !book.filePath) return;
  const before = operation === 'folder' ? (book.groupName ?? book.groupId ?? null) : book.filePath;
  const previous = [{ id: uuid, value: before }];
  const current =
    operation === 'delete'
      ? []
      : operation === 'copy'
        ? [...previous, { id: `${uuid}:copy`, value: next }]
        : [{ id: uuid, value: next }];
  const { added, changed, removed } = diffSnapshots(
    previous,
    current,
    (item) => item.id,
    (a, b) => a.value === b.value,
  );
  if (!(added.length || changed.length || removed.length)) return;
  return diffStageLocalCalibre([
    {
      directory,
      uuid,
      source: 'local',
      field: operation,
      localBefore: before,
      calibreBefore: book.filePath,
      value: next,
    },
  ]);
}

// Resume a partial Readest deletion only with proof from the same catalog and trash.
export async function wasLinkedCalibreBookTrashed(
  app: AppService,
  directory: string,
  book: Book,
  normalize: (path: string) => string,
) {
  if (!linkedCalibreUuid(directory, book) || !book.filePath) return false;
  // Let the usual native path handle permission errors and Android consent.
  if (await app.exists(book.filePath, 'None').catch(() => true)) return false;
  const { knownBookUuids } = await acquireCalibreObject(app, directory, [], 0);
  const { removed } = await confirmedCalibreRemovals(
    app,
    directory,
    [book],
    knownBookUuids,
    new Set(),
    normalize,
  );
  return removed.has(book);
}

// Called only after an action explicitly asks to move the source to Calibre trash.
export async function deleteLinkedCalibreBook(
  app: Pick<AppService, 'isAndroidApp'>,
  directory: string,
  book: Book,
  confirm: () => Promise<boolean>,
  isStillLinked: () => boolean,
): Promise<boolean> {
  const uuid = linkedCalibreUuid(directory, book);
  if (!uuid || !book.filePath || !isStillLinked()) return false;
  const expectedLibraryId = localStorage.getItem(calibreIdentityKey(directory));
  if (!expectedLibraryId) throw new Error('Refresh the linked Calibre library before deleting.');
  const args = {
    catalogPath: joinScannedPath(directory, 'metadata.db'),
    bookPath: book.filePath,
    expectedLibraryId,
    uuid,
  };
  return withCalibreMetadataLock(async () => {
    const prepare = () =>
      withCalibreWriteConsent(
        directory,
        () => invoke<string>('delete_calibre_book', args),
        isStillLinked,
      );
    let expected: string;
    try {
      expected = await prepare();
    } catch (error) {
      if (
        !app.isAndroidApp ||
        !isStoragePermissionError(error) ||
        !(await requestStoragePermission())
      )
        throw error;
      expected = await prepare();
    }
    if (!expected || !(await confirm()) || !isStillLinked()) return false;
    const ids = diffStageCalibreFileAction(directory, book, 'delete', null) ?? [];
    try {
      await invoke<null>('delete_calibre_book', { ...args, expected });
      resolveCalibreChanges(ids);
      return true;
    } catch (error) {
      // Retain a diagnostic, but never replay destructive intent automatically.
      resolveCalibreChanges(ids, true);
      throw error;
    }
  }, true);
}

export async function moveLinkedCalibreBook(
  directory: string,
  book: Book,
  destinationParent: string,
  isStillLinked: () => boolean,
): Promise<string | undefined> {
  const uuid = linkedCalibreUuid(directory, book);
  const expectedLibraryId = localStorage.getItem(calibreIdentityKey(directory));
  if (!uuid || !book.filePath || !expectedLibraryId || !isStillLinked()) return;
  const args = {
    catalogPath: joinScannedPath(directory, 'metadata.db'),
    bookPath: book.filePath,
    expectedLibraryId,
    uuid,
    destinationParent,
  };
  return withCalibreMetadataLock(async () => {
    const expected = await withCalibreWriteConsent(
      directory,
      () => invoke<string>('move_calibre_book', args),
      isStillLinked,
    );
    if (!expected || !isStillLinked()) return;
    const ids = diffStageCalibreFileAction(directory, book, 'move', destinationParent) ?? [];
    try {
      const file = await invoke<string>('move_calibre_book', { ...args, expected });
      resolveCalibreChanges(ids);
      return joinScannedPath(directory, file);
    } catch (error) {
      resolveCalibreChanges(ids, true);
      throw error;
    }
  }, true);
}
const warningButtons = { yes: 'Trust Local', no: 'Trust Calibre', cancel: 'Cancel' };
export const invokeWarningmsg = () =>
  message(
    'There seems to be a sync conflict. Do you want to:\n\nRestarting the app after local changes is recommended.',
    { title: 'Calibre sync conflict', kind: 'warning', buttons: warningButtons },
  );

export async function pushReadestToCalibre(
  app: Pick<
    AppService,
    | 'appPlatform'
    | 'isIOSApp'
    | 'isAndroidApp'
    | 'openFile'
    | 'writeFile'
    | 'resolveFilePath'
    | 'deleteFile'
  >,
  directory: string,
  current: Book,
  updated: Book,
  editingBook: Book,
  tagEdits?: BookTagEdits,
  isStillLinked: () => boolean = () => true,
) {
  if (!supportsCalibreFolder(app)) return;
  const uuid = linkedCalibreUuid(directory, current);
  if (!uuid) return;
  const original = editingBook.calibreUuid === uuid ? editingBook : current;
  const diff = diffCheckReadestToCalibre(original, updated);
  const before = readExtra(original);
  const after = readExtra(updated);
  const changes = extraFields.filter((field) => before[field] !== after[field]);
  if (!diff.tags && !changes.length) {
    updated.tags = current.tags;
    return;
  }

  const expectedLibraryId = localStorage.getItem(calibreIdentityKey(directory));
  if (!expectedLibraryId) throw new Error('Refresh the linked Calibre library before writing.');
  const baseline: unknown = JSON.parse(current.calibreMetadataBaseline || 'null');
  const observed: unknown = JSON.parse(original.calibreMetadataBaseline || 'null');
  if (
    !Array.isArray(baseline) ||
    !Array.isArray(observed) ||
    !Array.isArray(observed[2]) ||
    !observed[2].every((tag) => typeof tag === 'string')
  ) {
    throw new Error('Refresh Metadata before editing the linked Calibre tags.');
  }

  const expected: ExtraFields = {};
  const desired: ExtraFields = {};
  for (const field of changes) {
    if (field === 'series' || field === 'seriesIndex') {
      const fieldValue = observed[field === 'series' ? 3 : 4];
      expected[field] = fieldValue == null ? null : String(fieldValue);
      desired[field] = after[field] ?? null;
      continue;
    }
    if (!observed[5] || !Object.hasOwn(observed[5], field)) {
      throw new Error('Refresh Metadata before editing the linked Calibre metadata.');
    }
    expected[field] = observed[5][field];
    desired[field] = after[field] ?? null;
  }
  const requestedTags = tagEdits ? applyBookTagDelta(observed[2], tagEdits) : (updated.tags ?? []);
  const epubFields = {
    ...(diff.tags && { subject: requestedTags }),
    ...(changes.includes('language') && {
      language: desired.language
        ? [primaryLanguage(updated.metadata?.language) ?? desired.language]
        : [],
    }),
    ...(changes.includes('published') && { date: desired.published ? [desired.published] : [] }),
    ...(changes.includes('series') && { series: desired.series ? [desired.series] : [] }),
    ...((changes.includes('seriesIndex') || changes.includes('series')) && {
      seriesIndex: after.series ? [after.seriesIndex ?? '1'] : [],
    }),
    ...(changes.includes('publisher') && {
      publisher: desired.publisher ? [desired.publisher] : [],
    }),
    ...(changes.includes('description') && {
      description: desired.description ? [desired.description] : [],
    }),
  };
  const bookPath =
    current.format === 'EPUB' && Object.keys(epubFields).length ? current.filePath : undefined;
  let epub:
    | { book_path: string; staged_path: string; expected_md5: string; subject?: string[] }
    | undefined;
  let tempName: string | undefined;
  const prepare = async (tags?: string[], expectedSource?: string) => {
    if (!bookPath) return;
    epub = undefined;
    const source = await app.openFile(bookPath, 'None');
    const expectedMd5 = await fullMD5(source);
    if (expectedSource && expectedMd5 !== expectedSource) {
      throw new Error('The original EPUB changed while Readest was editing it');
    }
    const copy = await prepareCalibreEpub(
      source,
      tags ? { ...epubFields, subject: tags } : epubFields,
    );
    if (!copy) return;
    tempName ??= `readest-calibre-${crypto.randomUUID()}.epub`;
    await app.writeFile(tempName, 'Temp', new File([copy], tempName));
    epub = {
      book_path: bookPath,
      staged_path: await app.resolveFilePath(tempName, 'Temp'),
      expected_md5: expectedMd5,
      ...(diff.tags && { subject: tags ?? requestedTags }),
    };
  };
  const staged = diffStageLocalCalibre([
    ...(diff.tags
      ? [
          {
            directory,
            uuid,
            source: 'local' as const,
            field: 'tags' as const,
            localBefore: current.tags ?? [],
            calibreBefore: observed[2],
            value: requestedTags,
          },
        ]
      : []),
    ...(changes.length
      ? [
          {
            directory,
            uuid,
            source: 'local' as const,
            field: 'catalogMetadata' as const,
            localBefore: JSON.stringify(before),
            calibreBefore: JSON.stringify(expected),
            value: JSON.stringify(desired),
          },
        ]
      : []),
  ]);
  type TagWrite = {
    status: 'applied' | 'conflict' | 'restage_epub';
    tags: string[];
    metadata?: ExtraFields;
  };
  const write = async (
    expectedTags: string[],
    tags: string[],
    beforeFields: ExtraFields = expected,
    afterFields: ExtraFields = desired,
    includeEpub = true,
  ): Promise<TagWrite> => {
    const attempt = () =>
      invoke<TagWrite>('write_calibre_tags', {
        catalogPath: joinScannedPath(directory, 'metadata.db'),
        expectedLibraryId,
        uuid,
        expectedTags,
        tags,
        ...(includeEpub && epub ? { epub } : {}),
        ...((changes.length || !diff.tags) && {
          metadata: { expected: beforeFields, desired: afterFields, preserve_tags: !diff.tags },
        }),
      });
    const authorizedAttempt = async () => {
      let result = await withCalibreWriteConsent(directory, attempt, isStillLinked);
      if (result.status === 'restage_epub') {
        await prepare(result.tags, epub?.expected_md5);
        result = await withCalibreWriteConsent(directory, attempt, isStillLinked);
        if (result.status === 'restage_epub')
          throw new Error('Calibre tags changed again. Try again.');
      }
      return result;
    };
    try {
      return await authorizedAttempt();
    } catch (error) {
      if (
        !app.isAndroidApp ||
        !isStoragePermissionError(error) ||
        !(await requestStoragePermission())
      ) {
        throw error;
      }
      return authorizedAttempt();
    }
  };

  let result: TagWrite;
  let keepConflict = false;
  try {
    try {
      await prepare();
    } catch (error) {
      if (error instanceof CalibreCorruptMetadata && bookPath) {
        const filename = getFilename(bookPath);
        void invoke('notify_calibre_corruption', { filename }).catch(() =>
          eventDispatcher.dispatch('toast', {
            type: 'error',
            message: `There is an error while doing Syncing. This file has corrupt metadata.:\nFile: ${filename}`,
          }),
        );
        throw new CalibreSaveCancelled();
      }
      if (
        !app.isAndroidApp ||
        !isStoragePermissionError(error) ||
        !(await requestStoragePermission())
      )
        throw error;
      await prepare();
    }
    result = await write(observed[2], diff.tags ? requestedTags : (current.tags ?? []));
    if (result.status === 'conflict') {
      resolveCalibreChanges(staged, true);
      const choice = await invokeWarningmsg();
      if (choice !== warningButtons.yes && choice !== warningButtons.no) {
        keepConflict = true;
        throw new CalibreSaveCancelled();
      }
      // Trust Calibre performs a compare-and-read (the same tags are requested).
      // If the catalog changes while the system dialog is open, neither choice
      // can silently overwrite that newer version.
      const keepLocal = choice === warningButtons.yes;
      const tags =
        keepLocal && diff.tags
          ? tagEdits
            ? applyBookTagDelta(result.tags, tagEdits)
            : (updated.tags ?? [])
          : result.tags;
      if (keepLocal && diff.tags && tagEdits) await prepare(tags);
      result = await write(
        result.tags,
        tags,
        result.metadata ?? expected,
        choice === warningButtons.yes ? desired : (result.metadata ?? expected),
        choice === warningButtons.yes,
      );
      if (result.status === 'conflict') {
        throw new Error('Calibre changed again while the conflict dialog was open. Try again.');
      }
    }
  } catch (error) {
    // Keep an explicitly cancelled conflict pending. Other failures can be retried fresh.
    if (!keepConflict) discardCalibreChanges(staged);
    throw error;
  } finally {
    if (tempName) await app.deleteFile(tempName, 'Temp').catch(() => undefined);
  }
  updated.tags = result.tags;
  baseline[2] = [...result.tags].sort();
  if (result.metadata && changes.length) {
    const { series, seriesIndex, ...extra } = result.metadata;
    if ('series' in result.metadata) baseline[3] = series;
    if ('seriesIndex' in result.metadata)
      baseline[4] = seriesIndex == null ? null : Number(seriesIndex);
    baseline[5] = { ...baseline[5], ...extra };
    const updatedExtra = applyExtra(result.metadata);
    updated.metadata = { ...updated.metadata!, ...updatedExtra };
  }
  updated.calibreMetadataBaseline = JSON.stringify(baseline);
  return staged;
}

export class CalibreSaveCancelled extends Error {}
