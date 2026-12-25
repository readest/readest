import type { AppService } from '@/types/system';

/** By paragraphKey, the id of the character who says each of its quotes; null where nobody can tell. */
export type SectionSpeakers = Record<string, (string | null)[]>;
type BookSpeakers = Record<number, SectionSpeakers>;

// Beside the config with the characters, and kept and removed with it.
const pathOf = (bookHash: string) => `${bookHash}/speakers.json`;
const books = new Map<string, Promise<BookSpeakers>>();

const read = async (appService: AppService, bookHash: string): Promise<BookSpeakers> => {
  const path = pathOf(bookHash);
  if (!(await appService.exists(path, 'Books'))) return {};
  const text = (await appService.readFile(path, 'Books', 'text')) as string;
  try {
    return JSON.parse(text);
  } catch {
    // Cut off by a crash.
    return {};
  }
};

export const loadSpeakers = (appService: AppService, bookHash: string): Promise<BookSpeakers> => {
  let speakers = books.get(bookHash);
  if (!speakers) {
    speakers = read(appService, bookHash).catch((err) => {
      console.warn('[TTS] could not read the speakers of', bookHash, err);
      books.delete(bookHash);
      return {};
    });
    books.set(bookHash, speakers);
  }
  return speakers;
};

export const addSpeakers = async (
  appService: AppService,
  bookHash: string,
  section: number,
  found: SectionSpeakers,
) => {
  // From the file, or not at all: another window may have added to it.
  const speakers = await read(appService, bookHash);
  speakers[section] = { ...speakers[section], ...found };
  await appService.writeFile(pathOf(bookHash), 'Books', JSON.stringify(speakers));
  books.set(bookHash, Promise.resolve(speakers));
};
