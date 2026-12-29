// @vitest-environment node
import { describe, it, expect } from 'vitest';

import {
  getWatchedFolderGroupName,
  renameWatchedFolderGroups,
} from '@/services/watchedFolderGroups';
import type { SystemSettings } from '@/types/settings';

/**
 * Issue #9547: a book added to a watched folder went into a group named after
 * its subfolder even after that group was renamed, so the old group came back.
 * These tests replay renames, then ask where a new file in the folder goes.
 */
type WatchedSettings = Pick<SystemSettings, 'autoImportFolders' | 'autoImportFolderGroups'>;

const BOOKS = 'C:\\Users\\me\\Books';

const afterRenames = (folders: string[], ...renames: [from: string, to: string][]) => {
  const settings: WatchedSettings = { autoImportFolders: folders };
  for (const [from, to] of renames)
    settings.autoImportFolderGroups =
      renameWatchedFolderGroups(settings, from, to) ?? settings.autoImportFolderGroups;
  return settings;
};

const groupOf = (settings: WatchedSettings, path: string, folder = BOOKS) =>
  getWatchedFolderGroupName(path, folder, settings.autoImportFolderGroups);

describe('auto-import: groups renamed in the library', () => {
  it('puts a new book in the renamed group of its subfolder', () => {
    const settings = afterRenames([BOOKS], ['Books/SciFi', 'Books/Science Fiction']);

    expect(groupOf(settings, `${BOOKS}\\SciFi\\new.epub`)).toBe('Books/Science Fiction');
    expect(groupOf(settings, `${BOOKS}\\SciFi\\Dune\\new.epub`)).toBe('Books/Science Fiction/Dune');
  });

  it('leaves the other subfolders with their own names', () => {
    const settings = afterRenames([BOOKS], ['Books/SciFi', 'Books/Science Fiction']);

    expect(groupOf(settings, `${BOOKS}\\Poetry\\new.epub`)).toBe('Books/Poetry');
    expect(groupOf(settings, `${BOOKS}\\SciFi Classics\\new.epub`)).toBe('Books/SciFi Classics');
    expect(groupOf(settings, `${BOOKS}\\new.epub`)).toBe('Books');
  });

  it("nests a new subfolder under the folder's own renamed group", () => {
    const settings = afterRenames([BOOKS], ['Books', 'Library']);

    expect(groupOf(settings, `${BOOKS}\\new.epub`)).toBe('Library');
    expect(groupOf(settings, `${BOOKS}\\Horror\\new.epub`)).toBe('Library/Horror');
  });

  it('follows a group through several renames, in either order', () => {
    const parentFirst = afterRenames([BOOKS], ['Books', 'Library'], ['Library/SciFi', 'Space']);
    const childFirst = afterRenames([BOOKS], ['Books/SciFi', 'Books/Space'], ['Books', 'Library']);

    expect(groupOf(parentFirst, `${BOOKS}\\SciFi\\new.epub`)).toBe('Space');
    expect(groupOf(parentFirst, `${BOOKS}\\Poetry\\new.epub`)).toBe('Library/Poetry');
    expect(groupOf(childFirst, `${BOOKS}\\SciFi\\new.epub`)).toBe('Library/Space');
    expect(groupOf(childFirst, `${BOOKS}\\Poetry\\new.epub`)).toBe('Library/Poetry');
  });

  it('returns to the subfolder name when the group is renamed back', () => {
    const settings = afterRenames([BOOKS], ['Books/SciFi', 'Space'], ['Space', 'Books/SciFi']);

    expect(groupOf(settings, `${BOOKS}\\SciFi\\new.epub`)).toBe('Books/SciFi');
  });

  it('follows two subfolders whose groups were given the same name', () => {
    const settings = afterRenames(
      [BOOKS],
      ['Books/SF', 'Books/SciFi'],
      ['Books/SciFi', 'Books/Space'],
    );

    expect(groupOf(settings, `${BOOKS}\\SF\\new.epub`)).toBe('Books/Space');
    expect(groupOf(settings, `${BOOKS}\\SciFi\\new.epub`)).toBe('Books/Space');
  });

  it("doesn't send a subfolder after a group that only took its old name", () => {
    // SciFi became Space; the group later renamed to Fantasy is another one.
    const settings = afterRenames(
      [BOOKS],
      ['Books/SciFi', 'Books/Space'],
      ['Books/SciFi', 'Books/Fantasy'],
    );

    expect(groupOf(settings, `${BOOKS}\\SciFi\\new.epub`)).toBe('Books/Space');
  });

  it('records nothing for a group no watched folder fills', () => {
    const settings: WatchedSettings = { autoImportFolders: [BOOKS] };

    expect(renameWatchedFolderGroups(settings, 'Favorites', 'Best')).toBeUndefined();
    expect(renameWatchedFolderGroups(settings, 'Bookshop', 'Shop')).toBeUndefined();
    expect(renameWatchedFolderGroups({}, 'Books', 'Library')).toBeUndefined();
  });

  it('keeps each watched folder to its own renames', () => {
    const comics = '/media/Comics';
    const settings = afterRenames([BOOKS, comics], ['Comics/Manga', 'Manga']);

    expect(settings.autoImportFolderGroups).toEqual({ [comics]: { 'Comics/Manga': 'Manga' } });
    expect(groupOf(settings, `${comics}/Manga/new.cbz`, comics)).toBe('Manga');
    expect(groupOf(settings, `${BOOKS}\\Manga\\new.epub`)).toBe('Books/Manga');
  });

  it('follows a group named like a built-in object property', () => {
    const settings = afterRenames([BOOKS], ['Books', '__proto__'], ['__proto__', 'Library']);
    const proto = '/media/__proto__';

    expect(groupOf(settings, `${BOOKS}\\new.epub`)).toBe('Library');
    expect(
      groupOf(afterRenames([proto], ['__proto__', 'Library']), `${proto}/new.epub`, proto),
    ).toBe('Library');
  });

  it('follows a rename in a watched drive, whose subfolders are top-level groups', () => {
    const drive = 'E:\\';
    const settings = afterRenames([drive], ['SciFi', 'Space']);

    expect(groupOf(settings, 'E:\\SciFi\\new.epub', drive)).toBe('Space');
    expect(groupOf(settings, 'E:\\Poetry\\new.epub', drive)).toBe('Poetry');
  });
});
