import { md5 } from 'js-md5';
import { type BookDataListings, pushBookData } from '@/services/sync/bookData/engine';
import type { BookDataDestination } from '@/services/sync/bookData/types';
import { SYNC_BOOK_SPEAKERS_DIR } from '@/services/sync/file/layout';
import type { AppService } from '@/types/system';
import {
  type BookSpeakers,
  loadSpeakers,
  type SectionSpeakers,
  setPick,
  updateSpeakers,
} from './speakerStore';

// Who speaks in a book syncs with Book Data, a file for each part of
// SECTIONS_PER_FILE sections: `<part>-<time>-<md5>.json`, all a device knew of
// them at that time. No file is ever replaced, so each names the ones whose
// answers it includes, and a new device reads only the latest.
const SECTIONS_PER_FILE = 32;
const FILE = /^(\d+)-(\d+)-[0-9a-f]{32}\.json$/;

interface SectionAnswers {
  found?: SectionSpeakers;
  foundAt?: number;
  picked?: SectionSpeakers;
  pickedAt?: Record<string, number[]>;
}
interface Part {
  sections: Record<number, SectionAnswers>;
  synced: string[];
}

const sorted = <T>(byParagraph?: Record<string, T>) =>
  byParagraph &&
  Object.fromEntries(Object.entries(byParagraph).sort(([a], [b]) => (a < b ? -1 : 1)));

/** What is known, as the sections of each file by its name: the same for two devices that know the same. */
const filesOf = (speakers: BookSpeakers) => {
  const { picked = {}, pickedAt = {}, foundAt = {}, synced: _synced, ...found } = speakers;
  const parts = new Map<number, Part['sections']>();
  for (const section of new Set([...Object.keys(found), ...Object.keys(picked)].map(Number))) {
    const part = Math.floor(section / SECTIONS_PER_FILE);
    if (!parts.has(part)) parts.set(part, {});
    parts.get(part)![section] = {
      found: sorted(speakers[section]),
      foundAt: foundAt[section],
      picked: sorted(picked[section]),
      pickedAt: sorted(pickedAt[section]),
    };
  }
  return new Map(
    [...parts].map(([part, sections]) => {
      const times = Object.values(sections).flatMap(({ foundAt, pickedAt }) => [
        foundAt ?? 0,
        ...Object.values(pickedAt ?? {}).flat(),
      ]);
      const name = `${part}-${Math.max(...times)}-${md5(JSON.stringify(sections))}.json`;
      return [name, sections] as const;
    }),
  );
};

const areAnswers = (byParagraph: unknown) =>
  byParagraph === undefined ||
  (typeof byParagraph === 'object' &&
    byParagraph !== null &&
    Object.values(byParagraph).every(Array.isArray));

const readPart = async (
  dest: BookDataDestination,
  bookHash: string,
  file: string,
): Promise<Part | null> => {
  try {
    const body = await dest.read(bookHash, SYNC_BOOK_SPEAKERS_DIR, file);
    const part = JSON.parse(new TextDecoder().decode(body!)) as Part;
    const isWhole =
      Array.isArray(part.synced) &&
      Object.values(part.sections).every(({ found, picked, pickedAt }) =>
        [found, picked, pickedAt].every(areAnswers),
      );
    return isWhole ? part : null;
  } catch {
    return null;
  }
};

/** Adds what another device knew of a section: somebody over nobody, and the later answer or pick over the earlier. */
const merge = (speakers: BookSpeakers, section: number, theirs: SectionAnswers) => {
  const { found = {}, foundAt = 0, picked = {}, pickedAt } = theirs;
  const isLater = foundAt > (speakers.foundAt?.[section] ?? 0);
  if (isLater) (speakers.foundAt ??= {})[section] = foundAt;
  for (const [paragraph, ids] of Object.entries(found)) {
    const mine = ((speakers[section] ??= {})[paragraph] ??= []);
    ids.forEach((id, at) => {
      mine[at] = id && (isLater || !mine[at]) ? id : (mine[at] ?? null);
    });
  }
  for (const [paragraph, ids] of Object.entries(picked)) {
    ids.forEach((id, at) => {
      const time = pickedAt?.[paragraph]?.[at] ?? 0;
      const mine = speakers.picked?.[section]?.[paragraph]?.[at] ?? null;
      const mineAt = speakers.pickedAt?.[section]?.[paragraph]?.[at] ?? 0;
      if (id !== null && (mine === null || time > mineAt)) {
        setPick(speakers, section, paragraph, at, id, time);
      }
    });
  }
};

/**
 * Takes in what other devices found and the reader picked on them, if `pull`,
 * then sends `destinations` what they lack. Whether something came in.
 */
export const syncSpeakers = async (
  appService: AppService,
  bookHash: string,
  destinations: readonly BookDataDestination[],
  listings: BookDataListings,
  pull: boolean,
): Promise<boolean> => {
  const synced = new Set((await loadSpeakers(appService, bookHash)).synced);
  const taken: Part[] = [];
  if (pull) {
    const remote = new Map<string, BookDataDestination>();
    for (const dest of destinations) {
      try {
        const files = await dest.list(bookHash, SYNC_BOOK_SPEAKERS_DIR);
        listings.set(dest.id, files);
        for (const file of files ?? []) if (!synced.has(file)) remote.set(file, dest);
      } catch (err) {
        console.warn(`Speakers listing on ${dest.id} failed`, err);
      }
    }
    const byPart = new Map<string, { file: string; time: number }[]>();
    for (const file of remote.keys()) {
      const [, part, time] = FILE.exec(file) ?? [];
      if (part) byPart.set(part, [...(byPart.get(part) ?? []), { file, time: Number(time) }]);
    }
    await Promise.all(
      [...byPart.values()].map(async (files) => {
        for (const { file } of files.sort((a, b) => b.time - a.time)) {
          // Another one just read may include it.
          const part = synced.has(file) ? null : await readPart(remote.get(file)!, bookHash, file);
          if (!part) continue;
          for (const each of [file, ...part.synced]) synced.add(each);
          taken.push(part);
        }
      }),
    );
  }

  const files = new Map<string, string>();
  await updateSpeakers(appService, bookHash, (speakers) => {
    for (const { sections } of taken) {
      for (const [section, answers] of Object.entries(sections)) {
        merge(speakers, Number(section), answers);
      }
    }
    const known = filesOf(speakers);
    const all = new Set([...(speakers.synced ?? []), ...synced, ...known.keys()]);
    for (const [file, sections] of known) {
      const part = file.slice(0, file.indexOf('-') + 1);
      const others = [...all].filter((each) => each !== file && each.startsWith(part));
      files.set(file, JSON.stringify({ sections, synced: others } satisfies Part));
    }
    if (all.size === (speakers.synced?.length ?? 0)) return false;
    speakers.synced = [...all];
    return true;
  });
  await pushBookData(
    {
      id: SYNC_BOOK_SPEAKERS_DIR,
      listLocal: async () => [...files.keys()],
      filesOf: (file) => [file],
      contentTypeOf: () => 'application/json',
      readLocal: async (file) => new TextEncoder().encode(files.get(file)).buffer as ArrayBuffer,
      // Taken in above, the latest first.
      unitOf: () => null,
      hasLocal: async (file) => files.has(file),
      importUnit: async () => false,
    },
    bookHash,
    [...destinations],
    listings,
  );
  return taken.length > 0;
};

// What each destination holds of a book, from the last pull on.
const listingsOf = new Map<string, BookDataListings>();
// One round after another, so two never upload the same file at once.
let round: Promise<unknown> = Promise.resolve();

/** Syncs who speaks in a book with every place its Book Data goes. Whether something came in. */
export const syncBookSpeakers = (
  appService: AppService,
  bookHash: string,
  pull: boolean,
): Promise<boolean> => {
  const next = round.then(async () => {
    try {
      // Lazy: the sync modules stay out of Read Aloud's module graph.
      const { getBookDataDestinations } = await import('@/services/sync/bookData/destinationsFor');
      const destinations = await getBookDataDestinations(appService, bookHash);
      if (!destinations.length) return false;
      if (!listingsOf.has(bookHash)) listingsOf.set(bookHash, new Map());
      return await syncSpeakers(
        appService,
        bookHash,
        destinations,
        listingsOf.get(bookHash)!,
        pull,
      );
    } catch (err) {
      console.warn('Speakers sync failed', err);
      return false;
    }
  });
  round = next;
  return next;
};
