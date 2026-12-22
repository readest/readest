const INITIALS = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';
const VOWELS = 'ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ';
const FINALS = ' ㄱㄲㄳㄴㄵㄶㄷㄹㄺㄻㄼㄽㄾㄿㅀㅁㅂㅄㅅㅆㅇㅈㅊㅋㅌㅍㅎ';
/** Letters typed as two. */
const PAIRS: Record<string, string> = {
  ㅗㅏ: 'ㅘ',
  ㅗㅐ: 'ㅙ',
  ㅗㅣ: 'ㅚ',
  ㅜㅓ: 'ㅝ',
  ㅜㅔ: 'ㅞ',
  ㅜㅣ: 'ㅟ',
  ㅡㅣ: 'ㅢ',
  ㄱㅅ: 'ㄳ',
  ㄴㅈ: 'ㄵ',
  ㄴㅎ: 'ㄶ',
  ㄹㄱ: 'ㄺ',
  ㄹㅁ: 'ㄻ',
  ㄹㅂ: 'ㄼ',
  ㄹㅅ: 'ㄽ',
  ㄹㅌ: 'ㄾ',
  ㄹㅍ: 'ㄿ',
  ㄹㅎ: 'ㅀ',
  ㅂㅅ: 'ㅄ',
};
const either = (letters: string) =>
  [...Object.keys(PAIRS).filter((pair) => letters.includes(PAIRS[pair]!)), `[${letters}]`].join(
    '|',
  );
// A consonant before a vowel starts the next syllable.
const SYLLABLE = `([${INITIALS}])(${either(VOWELS)})((?:${either(FINALS.trim())})(?![${VOWELS}]))?`;
const UNIT = new RegExp(`${SYLLABLE}|.`, 'g');

/** Splits Korean letters, in the order typed, into those of each syllable. */
export const splitHangul = (letters: string): string[] => letters.match(UNIT) ?? [];

/** Joins Korean letters, in the order typed, into syllables: `ㅎㅏㄴㄱㅡㄹ` → `한글`. */
export const composeHangul = (letters: string) =>
  letters.replace(UNIT, (unit, initial?: string, vowel?: string, final = ' ') => {
    if (!initial || !vowel) return unit;
    const at = (list: string, letter: string) => list.indexOf(PAIRS[letter] ?? letter);
    return String.fromCharCode(
      0xac00 + (at(INITIALS, initial) * 21 + at(VOWELS, vowel)) * 28 + at(FINALS, final),
    );
  });
