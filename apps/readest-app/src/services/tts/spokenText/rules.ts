// What the rules of every language are made of.

// The pattern captures what precedes a span to replace, then the span. The
// function says what to speak for the span, given the text after it and the
// whole source, or null to leave it.
export type Rule = [RegExp, (span: string, rest: string, source: string) => string | null];

// The start of a word. A captured character, as WebKit's older versions can't
// parse a lookbehind.
export const BEFORE = '(^|[^\\p{L}\\p{N}.-])';

export const capitalizeLike = (word: string, source: string) =>
  /^\p{Lu}/u.test(source) ? word[0]!.toUpperCase() + word.slice(1) : word;

const abbreviationKey = (word: string) => word.replace(/\.\s/g, '.').replace(/\s/g, ' ');

// A rule that spells out the abbreviations of `words` where the pattern `next`
// follows. They match as listed or capitalised, never in capitals (Romanian DNA
// is not "doamna"), with or without a space after a dot inside them.
export const abbreviations = (words: Record<string, string>, next: string): Rule => {
  const spoken = new Map(
    Object.entries(words).map(([word, text]) => [abbreviationKey(word), text]),
  );
  const patterns = [...spoken.keys()]
    .sort((a, b) => b.length - a.length)
    .map((word) => {
      const rest = word
        .slice(1)
        .replace(/[\\.]/g, '\\$&')
        .replace(/\.(?=.)/g, '.\\s?')
        .replace(/ /g, '\\s');
      return `[${word[0]}${word[0]!.toUpperCase()}]${rest}`;
    });
  return [
    new RegExp(`${BEFORE}(${patterns.join('|')})${next}`, 'gu'),
    (span) => {
      const key = abbreviationKey(span);
      return capitalizeLike(
        spoken.get(key) ?? spoken.get(key[0]!.toLowerCase() + key.slice(1))!,
        span,
      );
    },
  ];
};
