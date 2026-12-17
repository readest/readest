// Shared by the mentions and the names underlined in the page (#8015).

// A name between other letters is another word; CJK has no spaces to tell.
const CJK = /[぀-ヿ㐀-鿿가-힯]/;
const WORD = /[\p{L}\p{N}]/u;

const toPattern = (name: string) =>
  name
    .trim()
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    // A line of the source may break the name.
    .replace(/\s+/g, '\\s+');

/**
 * The names, the longest first. CJK names come before the others: where both
 * match, the CJK one is the longer. The others share one check that no
 * letter follows: one per name made a pattern of thousands of names take
 * over a second to build (#8486).
 */
export const namePattern = (names: readonly string[]) => {
  const sorted = names.filter((name) => name.trim()).sort((a, b) => b.length - a.length);
  const alternatives = sorted.filter((name) => CJK.test(name)).map(toPattern);
  const others = sorted.filter((name) => !CJK.test(name)).map(toPattern);
  if (others.length) alternatives.push(`(?:${others.join('|')})(?![\\p{L}\\p{N}])`);
  return new RegExp(alternatives.join('|'), 'gu');
};

/** Whether a match starts a word. Older WebKit has no lookbehind to do it in the pattern. */
export const startsWord = (text: string, { 0: match, index }: RegExpExecArray) =>
  CJK.test(match) || !WORD.test(text[index - 1] ?? '');
