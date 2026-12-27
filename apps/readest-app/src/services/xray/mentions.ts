import type { BookDoc } from '@/libs/document';
import { extractSentence } from '@/services/vocabulary/entry';
import { XCFI } from '@/utils/xcfi';
import { loadSection, readsStory } from './bookText';
import { namePattern, startsWord } from './names';
import { QUOTED } from './types';

/** Around a mention, enough to hold its sentence. */
const CONTEXT_CHARS = 400;
/** Text to count mentions in: half a novel. */
const COUNTED_CHARS = 300_000;

// The text of the sections of the book being read: their documents are only
// needed again for the mentions shown.
let cached: { bookDoc: BookDoc; texts: Map<number, string> } | null = null;

export interface XRayMention {
  /** Its sentence. */
  text: string;
  section: number;
  /** Where it is in the section's text. */
  offset: number;
}

export interface XRayMentions {
  count: number;
  /** The first, and the latest ones. */
  mentions: XRayMention[];
}

// A sentence in quotation marks ends at its terminator, inside the closing one.
const QUOTE_END = /^[^.!?。！？…]*([.!?。！？]+)([”’"'»«“」』]+)/;

const sentenceOf = (text: string, at: number, word: string) => {
  const after = text.slice(at + word.length, at + word.length + CONTEXT_CHARS);
  const sentence = extractSentence(text.slice(Math.max(0, at - CONTEXT_CHARS), at), word, after)
    // A sentence end leaves the closing quote of the sentence before; a straight
    // quote or a » is that only when no word follows it at once.
    .replace(/^(?:[”’)\]\s]|["'»](?=[\s”’)\]]|$))+/, '');
  const [, end, closing] = QUOTE_END.exec(after) ?? [];
  return QUOTED.test(sentence) && end && sentence.endsWith(end) ? sentence + closing : sentence;
};

/** Where the book mentions any of `names`, up to the page at `location`, or in all of it. */
export const findMentions = async (
  bookDoc: BookDoc,
  location: string | undefined,
  names: readonly string[],
  limit: number,
): Promise<XRayMentions> => {
  const pattern = namePattern(names);
  if (pattern.source === '(?:)') return { count: 0, mentions: [] };
  if (cached?.bookDoc !== bookDoc) cached = { bookDoc, texts: new Map() };
  const { texts } = cached;
  const last = bookDoc.sections.length - 1;
  const current = location ? Math.min(XCFI.extractSpineIndex(location), last) : last;
  // The first mention, then a window that slides to the latest ones.
  const found: { section: number; offset: number; word: string }[] = [];
  let count = 0;
  const isStory = await readsStory(bookDoc);
  for (let section = 0; section <= current; section++) {
    if (!isStory(section)) continue;
    let text = texts.get(section);
    const page = location && section === current ? location : undefined;
    if (text === undefined || page) {
      const loaded = await loadSection(bookDoc, section);
      texts.set(section, loaded.text);
      text = page ? loaded.text.slice(0, loaded.offsetOf(page)) : loaded.text;
    }
    for (const match of text.matchAll(pattern)) {
      if (!startsWord(text, match)) continue;
      count++;
      if (found.length === limit) found.splice(1, 1);
      found.push({ section, offset: match.index, word: match[0] });
    }
  }
  return {
    count,
    mentions: found.map(({ section, offset, word }) => ({
      text: sentenceOf(texts.get(section)!, offset, word),
      section,
      offset,
    })),
  };
};

/**
 * How often each of `people`, by any of their names, is mentioned in the
 * chapter at `location` and those after it, then in those before it, until
 * enough is read to tell who matters there.
 */
export const countMentions = async (
  bookDoc: BookDoc,
  location: string,
  people: readonly (readonly string[])[],
): Promise<number[]> => {
  const patterns = people.map(namePattern);
  const counts = people.map(() => 0);
  const isStory = await readsStory(bookDoc);
  const all = [...bookDoc.sections.keys()].filter(isStory);
  const current = XCFI.extractSpineIndex(location);
  const before = all.filter((section) => section < current).reverse();
  let left = COUNTED_CHARS;
  for (const section of [...all.filter((each) => each >= current), ...before]) {
    // With one character more, to see whether a name ends there.
    const text = (await loadSection(bookDoc, section)).text.slice(0, left + 1);
    patterns.forEach((pattern, i) => {
      for (const match of text.matchAll(pattern)) {
        if (match.index + match[0].length > left) break;
        if (startsWord(text, match)) counts[i]!++;
      }
    });
    left -= text.length;
    if (left <= 0) break;
  }
  return counts;
};

/** The CFI of a mention. */
export const cfiOfMention = async (bookDoc: BookDoc, { section, offset }: XRayMention) =>
  (await loadSection(bookDoc, section)).cfiAt(offset);
