import { md5 } from 'js-md5';
import { type BookDataListings, pushBookData } from '@/services/sync/bookData/engine';
import type { BookDataDestination } from '@/services/sync/bookData/types';
import { SYNC_BOOK_SPEAKERS_DIR } from '@/services/sync/file/layout';
import type { AppService } from '@/types/system';
import {
  type AnswerTimes,
  type BookSpeakers,
  loadSpeakers,
  type SectionSpeakers,
  updateSpeakers,
} from './speakerStore';

// Who speaks in a book syncs with Book Data, a file for each part of
// SECTIONS_PER_FILE sections: `<part>-<time>-<md5>.json`, all a device knew of
// them at that time. No file is ever replaced, so each names the ones whose
// answers it includes, and a new device reads only the latest.
const SECTIONS_PER_FILE = 32;
const FILE = /^(\d+)-(\d+)-[0-9a-f]{32}\.json$/;

/** Who says each quote of a paragraph and when that was found or picked; null where nobody was. */
type Answers = Record<string, ([id: string, time: number] | null)[]>;
type Sections = Record<number, { found: Answers; picked: Answers }>;
interface Part {
  sections: Sections;
  synced: string[];
}

const answersOf = (speakers: SectionSpeakers = {}, times: AnswerTimes = {}): Answers =>
  Object.fromEntries(
    Object.keys(speakers)
      .sort()
      .map((paragraph) => [
        paragraph,
        Array.from(speakers[paragraph]!, (id, at) =>
          id == null ? null : [id, times[paragraph]?.[at] ?? 0],
        ),
      ]),
  );

/** What is known, as the sections of each file by its name: the same for two devices that know the same. */
const filesOf = (speakers: BookSpeakers): Map<string, Sections> => {
  const { picked = {}, pickedAt = {}, foundAt = {}, synced: _synced, ...found } = speakers;
  const parts = new Map<number, Sections>();
  for (const section of new Set([...Object.keys(found), ...Object.keys(picked)].map(Number))) {
    const part = Math.floor(section / SECTIONS_PER_FILE);
    if (!parts.has(part)) parts.set(part, {});
    parts.get(part)![section] = {
      found: answersOf(found[section], foundAt[section]),
      picked: answersOf(picked[section], pickedAt[section]),
    };
  }
  return new Map(
    [...parts].map(([part, sections]) => {
      const answers = Object.values(sections).flatMap(({ found, picked }) =>
        [found, picked].flatMap((each) => Object.values(each).flat()),
      );
      const latest = answers.reduce((time, answer) => Math.max(time, answer?.[1] ?? 0), 0);
      return [`${part}-${latest}-${md5(JSON.stringify(sections))}.json`, sections];
    }),
  );
};

const areAnswers = (answers: Answers) =>
  Object.values(answers).every((paragraph) =>
    paragraph.every(
      (answer) =>
        answer === null ||
        (Array.isArray(answer) && typeof answer[0] === 'string' && typeof answer[1] === 'number'),
    ),
  );

/** From the first place that can give it. */
const readPart = async (
  destinations: BookDataDestination[],
  bookHash: string,
  file: string,
): Promise<Part | null> => {
  for (const dest of destinations) {
    try {
      const body = await dest.read(bookHash, SYNC_BOOK_SPEAKERS_DIR, file);
      const part = JSON.parse(new TextDecoder().decode(body!)) as Part;
      const isWhole = Object.values(part.sections).every(
        ({ found, picked }) => areAnswers(found) && areAnswers(picked),
      );
      if (isWhole && part.synced.every((each) => typeof each === 'string')) return part;
    } catch {
      // Not there, or not whole.
    }
  }
  return null;
};

/** Adds another device's answers: somebody over nobody, then the later one, and the same one on both if neither is. */
const merge = (speakers: SectionSpeakers, times: AnswerTimes, answers: Answers) => {
  for (const [paragraph, theirs] of Object.entries(answers)) {
    const ids = (speakers[paragraph] ??= []);
    const at = (times[paragraph] ??= []);
    theirs.forEach((answer, quote) => {
      const mine = (ids[quote] ??= null);
      if (!answer) return;
      const [id, time] = answer;
      const mineAt = at[quote] ?? 0;
      if (mine === null || time > mineAt || (time === mineAt && id > mine)) {
        ids[quote] = id;
        at[quote] = time;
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
    const remote = new Map<string, BookDataDestination[]>();
    for (const dest of destinations) {
      try {
        const files = await dest.list(bookHash, SYNC_BOOK_SPEAKERS_DIR);
        listings.set(dest.id, files);
        for (const file of files ?? []) {
          if (!synced.has(file)) remote.set(file, [...(remote.get(file) ?? []), dest]);
        }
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
      for (const [key, { found, picked }] of Object.entries(sections)) {
        const section = Number(key);
        merge((speakers[section] ??= {}), ((speakers.foundAt ??= {})[section] ??= {}), found);
        merge(
          ((speakers.picked ??= {})[section] ??= {}),
          ((speakers.pickedAt ??= {})[section] ??= {}),
          picked,
        );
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
// One round after another, so two don't upload the same file at once. A request
// that never ends holds the next one up only this long.
const ROUND_LIMIT_MS = 60_000;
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
  // Its minute counts from when it starts, so only a stuck one is overtaken.
  round = round.then(() =>
    Promise.race([next, new Promise((resolve) => setTimeout(resolve, ROUND_LIMIT_MS))]),
  );
  return next;
};
