import { levenshteinDistance } from '@/utils/levenshtein';

const MAX_WORDS = 8;

/**
 * The headwords spelled most like `word`, closest first: "disperse" and
 * "dispersion" for "dispersive". At most a third of the word may differ.
 */
export const closestWords = (word: string, headwords: string[]): string[] => {
  const fold = (text: string) => text.normalize('NFC').toLowerCase();
  const wanted = fold(word);
  const maxDistance = Math.max(1, Math.floor(wanted.length / 3));
  const found = new Map<string, { headword: string; distance: number }>();
  for (const headword of headwords) {
    const key = fold(headword);
    if (found.has(key) || Math.abs(key.length - wanted.length) > maxDistance) continue;
    const distance = levenshteinDistance(wanted, key);
    if (distance > 0 && distance <= maxDistance) found.set(key, { headword, distance });
  }
  return [...found.values()]
    .sort((a, b) => a.distance - b.distance || a.headword.length - b.headword.length)
    .slice(0, MAX_WORDS)
    .map(({ headword }) => headword);
};
