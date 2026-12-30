// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { namePattern, startsWord } from '@/services/xray/names';

const find = (text: string, names: readonly string[]) =>
  [...text.matchAll(namePattern(names))]
    .filter((match) => startsWord(text, match))
    .map((match) => match[0]);

describe('namePattern', () => {
  it('matches whole names, the longest first, and a shorter one where a longer ends in a word', () => {
    expect(
      find('Alice saw the White Rabbit. The White Rabbits ran from Alicea.', [
        'Alice',
        'White',
        'White Rabbit',
      ]),
    ).toEqual(['Alice', 'White Rabbit', 'White']);
  });

  it('matches a name a line of the source breaks, and CJK names inside a run of CJK', () => {
    expect(find('the White\n  Rabbit 和白兔跑了', ['White Rabbit', '白兔'])).toEqual([
      'White\n  Rabbit',
      '白兔',
    ]);
  });

  it('prefers a longer CJK name over a shorter name it starts with', () => {
    expect(find('Tokyo東京 and Tokyo', ['Tokyo', 'Tokyo東京'])).toEqual(['Tokyo東京', 'Tokyo']);
  });

  it('escapes names and has no match for no names', () => {
    expect(find('Mr. (Smith) and Mr', ['Mr. (Smith)'])).toEqual(['Mr. (Smith)']);
    expect(namePattern([' ']).source).toBe('(?:)');
  });

  // #8486: an X-Ray of 1,200 entities gave the footnote popup a pattern of
  // thousands of names. With a Unicode letter class after each one, building
  // and running it froze the reader for over a second.
  it('builds and runs a pattern of thousands of names quickly', () => {
    const syllables = ['ka', 'ri', 'to', 'mel', 'an', 'dor', 'is', 've', 'lu', 'sha', 'con'];
    const time = (attempt: number) => {
      const names = Array.from({ length: 3000 }, (_, i) => {
        const word = [i % 11, (i >> 2) % 11, (i >> 4) % 11, (i >> 6) % 11]
          .map((at) => syllables[at])
          .join('');
        return i % 3 ? `${word}${i}` : `${word} ${syllables[(i + attempt) % 11]}${i}`;
      });
      const started = performance.now();
      expect(find(`Here ${names[5]} met ${names[1500]}.`, names)).toEqual([names[5], names[1500]]);
      return performance.now() - started;
    };
    // The fastest of three: on a busy machine any one can be held up. The names
    // differ, as a pattern built before is not built again.
    expect(Math.min(time(0), time(1), time(2))).toBeLessThan(500);
  });
});
