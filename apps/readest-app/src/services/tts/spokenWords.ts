import type { TTSWordBoundary } from '@/libs/edgeTTS';
import { speechLangCode } from '@/utils/lang';

// Some engines time the words as the voice said them ("nineteen", "eighty",
// "four"), while word highlighting looks for the book's own spelling ("1984").

export interface SpokenWord {
  text: string;
  // Seconds from the start of the audio.
  start: number;
  end: number;
}

interface TextWord {
  start: number;
  end: number;
  text: string;
}

const TICKS_PER_SECOND = 10_000_000;

const normalize = (word: string) =>
  word
    .normalize('NFKC')
    .toLowerCase()
    .replace(/’/g, "'")
    .replace(/[^\p{L}\p{M}\p{N}']/gu, '');

// The longest run of pairs [text word, spoken word] that are the same word, in order.
const matchWords = (textWords: string[], spoken: string[]): [number, number][] => {
  const longest = Array.from({ length: textWords.length + 1 }, () =>
    new Array<number>(spoken.length + 1).fill(0),
  );
  for (let i = textWords.length - 1; i >= 0; i--) {
    for (let j = spoken.length - 1; j >= 0; j--) {
      longest[i]![j] =
        textWords[i] === spoken[j]
          ? longest[i + 1]![j + 1]! + 1
          : Math.max(longest[i + 1]![j]!, longest[i]![j + 1]!);
    }
  }
  const pairs: [number, number][] = [];
  for (let i = 0, j = 0; i < textWords.length && j < spoken.length; ) {
    if (textWords[i] === spoken[j]) pairs.push([i++, j++]);
    else if (longest[i + 1]![j]! >= longest[i]![j + 1]!) i++;
    else j++;
  }
  return pairs;
};

export const alignSpokenWords = (
  text: string,
  lang: string,
  spoken: SpokenWord[],
): TTSWordBoundary[] => {
  const textWords: TextWord[] = [
    ...new Intl.Segmenter(lang, { granularity: 'word' }).segment(text),
  ].flatMap(({ segment, index, isWordLike }) =>
    isWordLike ? [{ text: segment, start: index, end: index + segment.length }] : [],
  );
  const boundaries: TTSWordBoundary[] = [];
  // These text words were read as these spoken ones (ends exclusive).
  const add = (from: number, to: number, spokenFrom: number, spokenTo: number) => {
    if (from >= to || spokenFrom >= spokenTo) return;
    const { start } = spoken[spokenFrom]!;
    const { end } = spoken[spokenTo - 1]!;
    boundaries.push({
      text: text.slice(textWords[from]!.start, textWords[to - 1]!.end),
      offset: Math.round(start * TICKS_PER_SECOND),
      duration: Math.round((end - start) * TICKS_PER_SECOND),
    });
  };

  if (speechLangCode(lang) === 'zh') {
    // Chinese is spoken as pinyin, one syllable per character. What isn't
    // Chinese (2026, OK) shares the other syllables by its length.
    const isChinese = (word: TextWord) => /^\p{Script=Han}+$/u.test(word.text);
    const sizes = textWords.map((word) => [...word.text].length);
    const total = (chinese: boolean) =>
      sizes.reduce((sum, size, i) => (isChinese(textWords[i]!) === chinese ? sum + size : sum), 0);
    const others = total(false);
    const left = spoken.length - total(true);
    if (left < 0 || (left > 0 && others === 0)) return [];
    let at = 0;
    let othersRead = 0;
    textWords.forEach((word, i) => {
      const from = at;
      if (isChinese(word)) {
        at += sizes[i]!;
      } else {
        const before = Math.round((left * othersRead) / others);
        othersRead += sizes[i]!;
        at += Math.round((left * othersRead) / others) - before;
      }
      add(i, i + 1, from, at);
    });
    return boundaries;
  }

  const pairs = matchWords(
    textWords.map((word) => normalize(word.text)),
    spoken.map((word) => normalize(word.text)),
  );
  let [i, j] = [0, 0];
  for (const [nextI, nextJ] of [...pairs, [textWords.length, spoken.length] as const]) {
    // Between two words that match, the rest was read some other way: word for
    // word when there are as many (Dr. = Doctor), else as a whole.
    if (nextI - i === nextJ - j) for (; i < nextI; i++, j++) add(i, i + 1, j, j + 1);
    else add(i, nextI, j, nextJ);
    if (nextI < textWords.length) add(nextI, nextI + 1, nextJ, nextJ + 1);
    [i, j] = [nextI + 1, nextJ + 1];
  }
  return boundaries;
};
