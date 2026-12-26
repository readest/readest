// @vitest-environment node
import { describe, expect, test } from 'vitest';
import {
  buildRemotePayload,
  parseRemotePayload,
  parseRemoteLibraryIndex,
  stripDeviceLocalFields,
} from '@/services/sync/file/wire';
import type { Book, BookConfig } from '@/types/book';

const book = {
  hash: 'h1',
  metaHash: 'm1',
  format: 'EPUB',
  title: 'T',
  author: 'A',
  createdAt: 1,
  updatedAt: 1,
} as Book;

// Cast through unknown so a device-local field (viewSettings) can be present
// on the source config without fighting the BookConfig type — the point of
// the test is that it never reaches the wire.
const config = {
  updatedAt: 42,
  progress: [3, 10],
  location: 'loc',
  xpointer: 'xp',
  booknotes: [],
  viewSettings: { fontSize: 14 },
} as unknown as BookConfig;

describe('wire envelope (frozen)', () => {
  test('buildRemotePayload trims to reading state + stable header', () => {
    const p = buildRemotePayload(book, config, 'dev-1');
    expect(p.schemaVersion).toBe(1);
    expect(p.writerVersion).toBe('readest-webdav-1');
    expect(p.writerDeviceId).toBe('dev-1');
    expect(p.bookHash).toBe('h1');
    expect(p.metaHash).toBe('m1');
    expect(p.config).toEqual({ progress: [3, 10], location: 'loc', xpointer: 'xp', updatedAt: 42 });
    // Device-local fields never travel.
    expect('viewSettings' in p.config).toBe(false);
  });

  test('preserves a reserved Notebook record through the frozen wire envelope', () => {
    const notebookConfig: BookConfig = {
      ...config,
      booknotes: [
        {
          id: 'notebook',
          type: 'notebook',
          cfi: 'epubcfi(/6/2)',
          note: '# Notes',
          createdAt: 10,
          updatedAt: 20,
        },
      ],
    };

    const parsed = parseRemotePayload(
      JSON.stringify(buildRemotePayload(book, notebookConfig, 'dev-1')),
    );

    expect(parsed?.booknotes).toEqual(notebookConfig.booknotes);
  });

  // Issue #5716. The count stands in for the book's own page list, so it is
  // book data rather than a screen preference. It rides its own envelope key
  // instead of `config.viewSettings` so the generic scalar spread in
  // mergeBookConfig can never replace a peer's whole viewSettings object.
  test('buildRemotePayload carries the reference page count outside config', () => {
    const withCount = {
      ...config,
      viewSettings: { fontSize: 14, referencePageCount: 350 },
    } as unknown as BookConfig;
    const p = buildRemotePayload(book, withCount, 'dev-1');
    expect(p.referencePageCount).toBe(350);
    // Still never leaks the rest of viewSettings.
    expect('viewSettings' in p.config).toBe(false);
  });

  test('buildRemotePayload omits the count when the user never set one', () => {
    const p = buildRemotePayload(book, config, 'dev-1');
    expect(p.referencePageCount).toBeUndefined();
  });

  // Issue #8245: a book's own custom CSS travels with its clock, as literal
  // values, outside config so the scalar spread never replaces viewSettings.
  test('buildRemotePayload carries the book stylesheets and their clock outside config', () => {
    const withCSS = {
      ...config,
      viewSettings: {
        fontSize: 14,
        userStylesheet: 'img { display: none; }',
        userUIStylesheet: '',
        userStylesheetsUpdatedAt: 200,
      },
    } as unknown as BookConfig;
    const p = buildRemotePayload(book, withCSS, 'dev-1');
    expect(p.userStylesheets).toEqual({
      userStylesheet: 'img { display: none; }',
      userUIStylesheet: '',
      userStylesheetsUpdatedAt: 200,
    });
    expect('viewSettings' in p.config).toBe(false);
    expect(parseRemotePayload(JSON.stringify(p))?.userStylesheets).toEqual(p.userStylesheets);
  });

  test('buildRemotePayload omits the stylesheets of a book whose CSS was never applied', () => {
    const p = buildRemotePayload(book, config, 'dev-1');
    expect(p.userStylesheets).toBeUndefined();
  });

  test('buildRemotePayload carries the book’s Read Aloud characters outside config', () => {
    const ttsRoles = {
      enabled: true,
      characters: [{ id: 't', name: 'Tom', aliases: [], voices: { en: 'guy' } }],
      updatedAt: 200,
    };
    const withRoles = { ...config, viewSettings: { fontSize: 14, ttsRoles } };
    const p = buildRemotePayload(book, withRoles as unknown as BookConfig, 'dev-1');
    expect(parseRemotePayload(JSON.stringify(p))?.ttsRoles).toEqual(ttsRoles);
    expect('viewSettings' in p.config).toBe(false);
    expect(buildRemotePayload(book, config, 'dev-1')).not.toHaveProperty('ttsRoles');
  });

  test('buildRemotePayload carries the synced read-aloud packs outside config', () => {
    const withPacks = { ...config, ttsPacks: { webdav: ['3-a.mp3'] } } as BookConfig;
    const p = buildRemotePayload(book, withPacks, 'dev-1');
    expect(p.ttsPacks).toEqual({ webdav: ['3-a.mp3'] });
    // Outside config: the scalar spread in mergeBookConfig must never replace it.
    expect('ttsPacks' in p.config).toBe(false);
    expect(parseRemotePayload(JSON.stringify(p))?.ttsPacks).toEqual({ webdav: ['3-a.mp3'] });
  });

  test('parseRemotePayload rejects null / non-JSON / wrong schema', () => {
    expect(parseRemotePayload(null)).toBeNull();
    expect(parseRemotePayload('not json')).toBeNull();
    expect(parseRemotePayload(JSON.stringify({ schemaVersion: 2 }))).toBeNull();
    const ok = parseRemotePayload(JSON.stringify(buildRemotePayload(book, config, 'd')));
    expect(ok?.bookHash).toBe('h1');
  });

  test('parseRemoteLibraryIndex rejects null / malformed / wrong schema', () => {
    expect(parseRemoteLibraryIndex(null)).toBeNull();
    expect(parseRemoteLibraryIndex('{')).toBeNull();
    expect(parseRemoteLibraryIndex(JSON.stringify({ schemaVersion: 9, books: [] }))).toBeNull();
    const ok = parseRemoteLibraryIndex(
      JSON.stringify({ schemaVersion: 1, books: [book], updatedAt: 5 }),
    );
    expect(ok?.books).toHaveLength(1);
    expect(ok?.updatedAt).toBe(5);
  });

  test('parseRemoteLibraryIndex preserves the optional uploadedHashes record (#4856)', () => {
    const parsed = parseRemoteLibraryIndex(
      JSON.stringify({ schemaVersion: 1, books: [book], updatedAt: 5, uploadedHashes: ['h1'] }),
    );
    expect(parsed?.uploadedHashes).toEqual(['h1']);
    // Legacy index without the field parses fine (treated as empty by the engine).
    const legacy = parseRemoteLibraryIndex(
      JSON.stringify({ schemaVersion: 1, books: [book], updatedAt: 5 }),
    );
    expect(legacy?.uploadedHashes).toBeUndefined();
  });

  // An offline Audiobookshelf download lives on this device only (#6256).
  test('stripDeviceLocalFields drops the offline-download stamp', () => {
    const stripped = stripDeviceLocalFields({ ...book, format: 'ABS', absDownloadedAt: 7 });
    expect(stripped).not.toHaveProperty('absDownloadedAt');
  });
});
