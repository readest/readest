import type { AppService } from '@/types/system';

/** By paragraphKey, the id of the character who says each of its quotes; null where nobody can tell. */
export type SectionSpeakers = Record<string, (string | null)[]>;
/** By section: what the AI found and, apart from it, what the reader picked ('' for the reading voice). */
export type BookSpeakers = Record<number, SectionSpeakers> & {
  picked?: Record<number, SectionSpeakers>;
  /** When each was picked, and when a section was last searched: the later one counts on every device. */
  pickedAt?: Record<number, Record<string, number[]>>;
  foundAt?: Record<number, number>;
  /** The synced files whose answers are in here (speakerSync.ts). */
  synced?: string[];
};
/** What is known of a section, beyond the names in its text. */
export type KnownSpeakers = { found?: SectionSpeakers; picked?: SectionSpeakers };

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

/** What is known of one section. */
export const loadSectionSpeakers = async (
  appService: AppService,
  bookHash: string,
  section: number,
): Promise<KnownSpeakers> => {
  const speakers = await loadSpeakers(appService, bookHash);
  return { found: speakers[section], picked: speakers.picked?.[section] };
};

// One at a time: the reader can pick someone while a search adds what it finds,
// and two windows can have the book open. Older WebViews have no locks: there,
// in this window.
let writing: Promise<unknown> = Promise.resolve();
const inTurn = (bookHash: string, write: () => Promise<void>): Promise<void> => {
  if (globalThis.navigator?.locks) {
    return navigator.locks.request(`readest-speakers-${bookHash}`, write);
  }
  const written = writing.then(write);
  writing = written.catch(() => {});
  return written;
};

/** `change` returns false when there is nothing to save. */
export const updateSpeakers = (
  appService: AppService,
  bookHash: string,
  change: (speakers: BookSpeakers) => boolean | void,
): Promise<void> =>
  inTurn(bookHash, async () => {
    // From the file, or not at all: another window may have added to it.
    const speakers = await read(appService, bookHash);
    if (change(speakers) === false) return;
    await appService.writeFile(pathOf(bookHash), 'Books', JSON.stringify(speakers), {
      atomic: true,
    });
    books.set(bookHash, Promise.resolve(speakers));
  });

export const addSpeakers = (
  appService: AppService,
  bookHash: string,
  section: number,
  found: SectionSpeakers,
) =>
  updateSpeakers(appService, bookHash, (speakers) => {
    speakers[section] = { ...speakers[section], ...found };
    (speakers.foundAt ??= {})[section] = Date.now();
  });

export const setPick = (
  speakers: BookSpeakers,
  section: number,
  paragraph: string,
  quote: number,
  speaker: string,
  time: number,
) => {
  (((speakers.picked ??= {})[section] ??= {})[paragraph] ??= [])[quote] = speaker;
  (((speakers.pickedAt ??= {})[section] ??= {})[paragraph] ??= [])[quote] = time;
};

/** Keeps who the reader says these quotes of a paragraph are by, over names and the AI: '' for the reading voice. */
export const pickSpeaker = (
  appService: AppService,
  bookHash: string,
  section: number,
  paragraph: string,
  quotes: number[],
  speaker: string,
) =>
  updateSpeakers(appService, bookHash, (speakers) => {
    const now = Date.now();
    for (const at of quotes) setPick(speakers, section, paragraph, at, speaker, now);
  });
