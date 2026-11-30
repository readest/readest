// Shared by the mentions and the names underlined in the page (#8015).

// A name between other letters is another word; CJK has no spaces to tell.
const CJK = /[぀-ヿ㐀-鿿가-힯]/;
const WORD = /[\p{L}\p{N}]/u;

export const namePattern = (names: readonly string[]) =>
  new RegExp(
    names
      .filter((name) => name.trim())
      .sort((a, b) => b.length - a.length)
      .map((name) => {
        const escaped = name
          .trim()
          .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
          // A line of the source may break the name.
          .replace(/\s+/g, '\\s+');
        return CJK.test(name) ? escaped : `${escaped}(?![\\p{L}\\p{N}])`;
      })
      .join('|'),
    'gu',
  );

/** Whether a match starts a word. Older WebKit has no lookbehind to do it in the pattern. */
export const startsWord = (text: string, { 0: match, index }: RegExpExecArray) =>
  CJK.test(match) || !WORD.test(text[index - 1] ?? '');
