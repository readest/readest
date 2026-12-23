import type { Collection } from './book';
import { stripDuplicateMarker } from './path';

const VOLUME = /(?:^|[\s_.-]+)(?:v(?:\.\s*)?|vol(?:ume)?[\s._]*)(\d+(?:\.\d+)?[a-z]?)(?![a-z\d])/i;
const CHAPTER =
  /(?:^|[\s_.-]+)(?:c(?:\.\s*)?|ch(?:apter)?[\s._]*|#)(\d+(?:\.\d+)?[a-z]?)(?![a-z\d])/i;
// A plain number counts from three digits on, zeros included: `Catch-22` is a
// title. So are the years: `Blade Runner 2049`.
const PLAIN = /[\s_-]+((?:0\d{1,3}|\d{3}|(?!19|20)\d{4})(?:\.\d+)?[a-z]?)$/i;
// `[Group]` in front, `(2018) (Digital)` behind.
const TAGS = /^(?:\s*\[[^\]]*\])+|(?:[\s_]*(?:\([^)]*\)|\[[^\]]*\]))+$/g;

/** The numbers in a comic's file name, and the name without what surrounds it. */
const readNumbers = (filename: string) => {
  const stem = stripDuplicateMarker(filename)
    .replace(/\.[^.]+$/, '')
    .replace(TAGS, '');
  const marked = stem.match(CHAPTER) ?? stem.match(/第(\d+)話/);
  return {
    stem,
    volume: stem.match(VOLUME) ?? stem.match(/第(\d+)巻/),
    chapter: marked ?? stem.match(PLAIN),
    markedChapter: marked?.[1],
  };
};

/** A bare number orders the shelf but might refer to a whole volume. */
export const markedComicChapter = (filename: string) => readNumbers(filename).markedChapter;

/** Whether a comic's file name says it is a whole volume or one chapter of it. */
export const comicReleaseKind = (filename: string) => {
  const { volume, chapter } = readNumbers(filename);
  return chapter ? 'chapter' : volume ? 'volume' : undefined;
};

/** The series, volume and number in a comic's file name, such as `Berserk v02 c012a (2004)`. */
export const parseComicFilename = (filename: string): Collection | undefined => {
  const { stem, volume, chapter } = readNumbers(filename);
  const number = chapter ?? volume;
  if (!number) return;
  const name = stem
    .slice(0, Math.min(number.index!, volume?.index ?? Infinity))
    .replace(/[\s_,:.-]+$/, '')
    .trim();
  if (!name) return;
  return { name, position: number[1], ...(volume && { volume: volume[1] }) };
};
