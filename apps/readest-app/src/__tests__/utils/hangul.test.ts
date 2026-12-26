// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { composeHangul, splitHangul } from '@/utils/hangul';

describe('composeHangul', () => {
  it.each([
    ['ㅎ', 'ㅎ'],
    ['ㅎㅏ', '하'],
    ['ㅎㅏㄴ', '한'],
    ['ㅎㅏㄴㄱㅡㄹ', '한글'],
    // a final consonant moves on to the next syllable when a vowel follows
    ['ㅎㅏㄴㅏ', '하나'],
    ['ㄷㅏㄹㄱ', '닭'],
    ['ㄷㅏㄹㄱㅣ', '달기'],
    ['ㄱㅏㅂㅅㅇㅣ', '값이'],
    ['ㅇㅣㅆㄷㅏ', '있다'],
    // ㄸ ends no syllable
    ['ㅇㅏㄸㅏ', '아따'],
    ['ㅇㅗㅏㄴ', '완'],
    ['ㅇㅢㅈㅏ', '의자'],
    ['ㅇㅡㅣㅈㅏ', '의자'],
    ['ㅋㅋㅋ', 'ㅋㅋㅋ'],
    ['ㅠㅠ', 'ㅠㅠ'],
  ])('%s → %s', (letters, text) => {
    expect(composeHangul(letters)).toBe(text);
  });

  it('makes the first and the last syllable of Unicode', () => {
    expect(composeHangul('ㄱㅏ')).toBe('\uac00');
    expect(composeHangul('ㅎㅣㅎ')).toBe('\ud7a3');
  });
});

it('splits letters by the syllable they are typed for', () => {
  expect(splitHangul('ㅎㅏㄴㄱㅡㄹ')).toEqual(['ㅎㅏㄴ', 'ㄱㅡㄹ']);
  expect(splitHangul('ㅎㅏㄴㅏ')).toEqual(['ㅎㅏ', 'ㄴㅏ']);
  expect(splitHangul('')).toEqual([]);
});
