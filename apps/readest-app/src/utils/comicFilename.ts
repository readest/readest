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

/** Whether a comic's file name says it is a whole volume or one chapter of it. */
export const comicReleaseKind = (filename: string) => {
  if (CHAPTER.test(filename) || /第\d+話/.test(filename)) return 'chapter';
  if (VOLUME.test(filename) || /第\d+巻/.test(filename)) return 'volume';
  return undefined;
};

/** The series, volume and number in a comic's file name, such as `Berserk v02 c012a (2004)`. */
export const parseComicFilename = (filename: string): Collection | undefined => {
  const stem = stripDuplicateMarker(filename)
    .replace(/\.[^.]+$/, '')
    .replace(TAGS, '');
  const volume = stem.match(VOLUME) ?? stem.match(/第(\d+)巻/);
  const chapter = stem.match(CHAPTER) ?? stem.match(/第(\d+)話/) ?? stem.match(PLAIN);
  const number = chapter ?? volume;
  if (!number) return;
  const name = stem
    .slice(0, Math.min(number.index!, volume?.index ?? Infinity))
    .replace(/[\s_,:.-]+$/, '')
    .trim();
  if (!name) return;
  return { name, position: number[1], ...(volume && { volume: volume[1] }) };
};
