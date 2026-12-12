import { invoke } from '@tauri-apps/api/core';
import type { AppService } from '@/types/system';
import type { Book } from '@/types/book';
import { getContributorNames, getLocalBookFilename } from '@/utils/book';
import { normalizeFilePathForIndex } from './bookService';
import { joinScannedPath } from '@/utils/path';
import { isStoragePermissionError, requestStoragePermission } from '@/utils/permission';
import { useSettingsStore } from '@/store/settingsStore';
import {
  calibreLanguage,
  canonicalDate,
  getRememberedCalibreIdentity,
  shortLanguage,
  supportsCalibreFolder,
  withCalibreWriteConsent,
} from './calibreLocal';
import {
  diffStageLocalCalibre,
  resolveCalibreChanges,
  withCalibreMetadataLock,
} from './calibreStagedChanges';

export function activeCalibreAddFolder(app: AppService) {
  const { calibreLibraryEnabled, calibreLibraryFolder, autoImportFolders } =
    useSettingsStore.getState().settings;
  return supportsCalibreFolder(app) &&
    calibreLibraryEnabled &&
    calibreLibraryFolder &&
    autoImportFolders?.includes(calibreLibraryFolder)
    ? calibreLibraryFolder
    : undefined;
}

export async function addReadestBookToCalibre(
  app: AppService,
  directory: string,
  book: Book,
  confirm: () => Promise<boolean>,
): Promise<Book> {
  const format = book.format;
  const normalize = (path: string) => normalizeFilePathForIndex(path, app.osPlatform);
  if (
    book.calibreUuid ||
    (format !== 'EPUB' && format !== 'PDF') ||
    (book.filePath &&
      normalize(book.filePath).startsWith(normalize(directory).replace(/\/$/, '') + '/')) ||
    activeCalibreAddFolder(app) !== directory
  )
    return book;
  const expectedLibraryId = getRememberedCalibreIdentity(directory);
  if (!expectedLibraryId || !(await confirm())) return book;

  return withCalibreMetadataLock(async () => {
    if (
      activeCalibreAddFolder(app) !== directory ||
      getRememberedCalibreIdentity(directory) !== expectedLibraryId
    )
      return book;
    const managedPath = getLocalBookFilename(book);
    const managed = await app.exists(managedPath, 'Books');
    const sourcePath = managed ? await app.resolveFilePath(managedPath, 'Books') : book.filePath;
    if (!sourcePath) throw new Error('The imported book file is not available');
    let temp: string | undefined;
    const uuid = crypto.randomUUID();
    let staged: string[] = [];
    try {
      if (sourcePath.startsWith('content://')) {
        temp = `calibre-import-${uuid}.${format.toLowerCase()}`;
        await app.copyFile(sourcePath, 'None', temp, 'Temp');
      }
      const path = temp ? await app.resolveFilePath(temp, 'Temp') : sourcePath;
      staged = diffStageLocalCalibre([
        {
          directory,
          uuid,
          source: 'local',
          field: 'append',
          localBefore: path,
          calibreBefore: null,
          value: book.title,
        },
      ]);
      const authors = getContributorNames(book.metadata?.author ?? book.author);
      const write = () =>
        invoke<{
          uuid: string;
          path: string;
          title: string;
          authors: string[];
          tags: string[];
          publisher: string | null;
          description: string | null;
          isbn: string | null;
          published: string | null;
          language: string | null;
          series: string | null;
          series_index: number | null;
        }>('add_calibre_book', {
          catalogPath: joinScannedPath(directory, 'metadata.db'),
          sourcePath: path,
          expectedLibraryId,
          book: {
            title: book.title,
            authors,
            tags: book.tags ?? [],
            format,
            uuid,
            publisher: book.metadata?.publisher,
            description: book.metadata?.description,
            isbn: book.metadata?.isbn,
            published: canonicalDate(book.metadata?.published),
            language: calibreLanguage(book.metadata?.language),
            series: book.metadata?.series,
            series_index: book.metadata?.seriesIndex,
          },
        });
      const add = () =>
        withCalibreWriteConsent(directory, write, () => activeCalibreAddFolder(app) === directory);
      let added;
      try {
        added = await add();
      } catch (error) {
        if (
          !app.isAndroidApp ||
          !isStoragePermissionError(error) ||
          !(await requestStoragePermission())
        )
          throw error;
        if (activeCalibreAddFolder(app) !== directory) throw error;
        added = await add();
      }
      resolveCalibreChanges(staged);
      const author = added.authors.join(' & ');
      return {
        ...book,
        title: added.title,
        author,
        filePath: joinScannedPath(directory, added.path),
        calibreUuid: added.uuid,
        tags: added.tags,
        metadata: {
          ...book.metadata,
          title: added.title,
          author,
          publisher: added.publisher ?? undefined,
          description: added.description ?? undefined,
          isbn: added.isbn ?? undefined,
          published: added.published ?? undefined,
          series: added.series ?? undefined,
          seriesIndex: added.series ? (added.series_index ?? undefined) : undefined,
          language: added.language ? shortLanguage(added.language) : '',
        },
        calibreMetadataBaseline: JSON.stringify([
          added.title,
          author,
          [...added.tags].sort(),
          added.series,
          added.series ? added.series_index : null,
          {
            publisher: added.publisher,
            description: added.description,
            isbn: added.isbn,
            published: added.published,
            language: added.language,
          },
        ]),
      };
    } catch (error) {
      resolveCalibreChanges(staged, true);
      throw error;
    } finally {
      if (temp) await app.deleteFile(temp, 'Temp').catch(() => undefined);
    }
  }, true);
}
