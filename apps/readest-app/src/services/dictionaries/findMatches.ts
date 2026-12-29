export const cmpAsciiCI = (a: string, b: string): number => {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  return x < y ? -1 : x > y ? 1 : 0;
};

/**
 * Where a word is in a sorted index: every position that matches it without
 * case, since a word can have several entries (homographs, "Polish" and
 * "polish"). In the order of the index, but the exact spelling comes first.
 *
 * `order`: how the index is sorted. Words that only take the same place in it,
 * such as "cafe" and "café", aren't matches.
 * `slack`: how many positions around the place of a missing word to try too,
 * for an index sorted by other rules than ours.
 */
export const findMatches = async (
  word: string,
  count: number,
  keyAt: (i: number) => string | Promise<string>,
  order = cmpAsciiCI,
  slack = 0,
): Promise<number[]> => {
  const compareAt = async (i: number) => order(word, await keyAt(i));
  let lo = 0;
  let hi = count - 1;
  let first = -1;
  while (first < 0 && lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const cmp = await compareAt(mid);
    if (cmp === 0) first = mid;
    else if (cmp > 0) lo = mid + 1;
    else hi = mid - 1;
  }
  for (let i = Math.max(0, lo - slack); first < 0 && i < Math.min(count, lo + slack + 1); i++) {
    if ((await compareAt(i)) === 0) first = i;
  }
  if (first < 0) return [];

  while (first > 0 && (await compareAt(first - 1)) === 0) first--;
  const exact: number[] = [];
  const others: number[] = [];
  for (let i = first; i < count && (await compareAt(i)) === 0; i++) {
    const key = await keyAt(i);
    if (cmpAsciiCI(word, key) === 0) (key === word ? exact : others).push(i);
  }
  return [...exact, ...others];
};

/**
 * The keys around where a word is, or would be, in an index sorted by `order`.
 * `span` is wide since phrases sit between related words: ECDICT has 400 keys
 * between "disperse" and "dispersive".
 */
export const keysAround = async (
  word: string,
  count: number,
  keyAt: (i: number) => string | Promise<string>,
  order = cmpAsciiCI,
): Promise<string[]> => {
  const span = 500;
  let lo = 0;
  let hi = count;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (order(await keyAt(mid), word) < 0) lo = mid + 1;
    else hi = mid;
  }
  const from = Math.max(0, lo - span);
  const to = Math.min(count, lo + span);
  return Promise.all(Array.from({ length: to - from }, (_, i) => keyAt(from + i)));
};

/** An article listed more than once under a word is shown once. */
export const uniqueArticles = <T>(entries: T[], placeOf: (entry: T) => string): T[] => {
  const places = entries.map(placeOf);
  return entries.filter((_, i) => places.indexOf(places[i]!) === i);
};
