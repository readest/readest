import type { BookConfig } from '@/types/book';

// Only a folder explicitly reconnected during this import has a page map.
export const folderPages = new WeakMap<File, number[]>();

export function moveComicBookmarks(config: Partial<BookConfig>, pages: number[], count: number) {
  const relocate = (cfi: string) =>
    cfi.replace(/^epubcfi\(\/6\/(\d+)/, (base, id) => {
      const page = pages[Number(id) / 2 - 1];
      return page === undefined ? base : 'epubcfi(/6/' + (page + 1) * 2;
    });
  if (config.location) config.location = relocate(config.location);
  if (config.progress) {
    const page = pages[config.progress[0] - 1];
    if (page !== undefined) config.progress = [page + 1, count];
  }
  for (const note of config.booknotes ?? []) {
    if (note.cfi) note.cfi = relocate(note.cfi);
    if (note.page) note.page = (pages[note.page - 1] ?? note.page - 1) + 1;
  }
}
