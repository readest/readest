import { describe, expect, test } from 'vitest';
import {
  isBadAlias,
  isGenericAddress,
  isRelationalPhrase,
  sanitizeAliases,
} from '@/services/tts/roleAliases';

// The alias check every surface shares: relation phrases such as "X's wife Y",
// a male character's female titles, pair names, and the generic vocatives that
// must never become character cards.

describe('isRelationalPhrase', () => {
  test('a phrase built on the name names somebody else', () => {
    expect(isRelationalPhrase('赵啸天', '赵啸天的妻子孙氏')).toBe(true);
    expect(isRelationalPhrase('赵啸天', '赵啸天夫妇')).toBe(true);
  });

  test('but 赵杨二人 is a pair, not a possessive', () => {
    expect(isRelationalPhrase('赵啸天', '赵杨二人')).toBe(false);
  });
});

describe('isBadAlias', () => {
  const guo = { name: '赵啸天', gender: 'male', aliases: [] as string[] };

  test('kinship phrases and pairs are not aliases', () => {
    expect(isBadAlias('赵啸天的妻子孙萍', guo)).toBe(true);
    expect(isBadAlias('赵啸天夫妇', guo)).toBe(true);
    expect(isBadAlias('孙萍的丈夫赵啸天', guo)).toBe(true);
  });

  test('generic vocatives are not aliases', () => {
    expect(isBadAlias('说话人', guo)).toBe(true);
    expect(isBadAlias('小人', guo)).toBe(true);
    expect(isBadAlias('那长官', guo)).toBe(true);
  });

  test('a male character does not take a female title', () => {
    expect(isBadAlias('赵夫人', guo)).toBe(true);
    expect(isBadAlias('赵啸天的妻子', guo)).toBe(true);
  });

  test('a female character does not take a male title', () => {
    const li = { name: '孙萍', gender: 'female', aliases: [] as string[] };
    expect(isBadAlias('孙萍的丈夫', li)).toBe(true);
    expect(isBadAlias('赵啸天先生', li)).toBe(true);
  });

  test('an unknown gender keeps the title', () => {
    // 王德贵先生 is an alias of a real (male) character; without a stored
    // gender the check must not guess.
    const unknown = { name: '王德贵', gender: '', aliases: [] as string[] };
    expect(isBadAlias('王德贵先生', unknown)).toBe(false);
    expect(isBadAlias('王德贵太太', unknown)).toBe(false);
  });

  test('an alias wrapping another character full name is a pair', () => {
    const li = { name: '孙萍', gender: 'female', aliases: [] as string[] };
    expect(isBadAlias('赵啸天和孙萍', guo, [guo, li])).toBe(true);
    // The same string stays when no other character carries that name.
    expect(isBadAlias('赵大侠', guo, [guo])).toBe(false);
  });

  test('ordinary aliases stay', () => {
    expect(isBadAlias('赵兄', guo)).toBe(false);
    expect(isBadAlias('啸天', guo)).toBe(false);
    expect(isBadAlias('冯姨父', { name: '冯', gender: 'male', aliases: [] })).toBe(false);
  });

  test('a single character or an over-long phrase is refused', () => {
    expect(isBadAlias('赵', guo)).toBe(true);
    expect(isBadAlias('赵'.repeat(30), guo)).toBe(true);
    expect(isBadAlias('   ', guo)).toBe(true);
  });

  test('the main name is not an alias of itself', () => {
    expect(isBadAlias('赵啸天', guo)).toBe(true);
  });
});

describe('sanitizeAliases', () => {
  test('keeps the good ones, drops the rest, de-duplicates and caps at ten', () => {
    const kept = sanitizeAliases(
      [
        '赵兄',
        '赵啸天的妻子孙萍',
        '赵兄',
        '啸天',
        '赵夫人',
        '赵大侠',
        ...Array.from({ length: 12 }, (_, index) => `别名${index + 1}`),
      ],
      { name: '赵啸天', gender: 'male' },
    );
    expect(kept.slice(0, 3)).toEqual(['赵兄', '啸天', '赵大侠']);
    expect(kept).not.toContain('赵啸天的妻子孙萍');
    expect(kept).not.toContain('赵夫人');
    expect(kept).toHaveLength(10);
  });

  test('a non-array is an empty list, not a crash', () => {
    expect(sanitizeAliases(undefined, { name: '洛伊' })).toEqual([]);
    expect(sanitizeAliases('洛伊', { name: '洛伊' })).toEqual([]);
  });
});

describe('isGenericAddress', () => {
  // Generic vocatives the model proposed as cards: 「说话人」 and 「那人」 are
  // pronouns the narration uses (「那说话人将木板敲了几下」 / 「那人道」), not
  // names.
  test('pronouns and vocatives are not names', () => {
    expect(isGenericAddress('说话人')).toBe(true);
    expect(isGenericAddress('那人')).toBe(true);
    expect(isGenericAddress('此人')).toBe(true);
    expect(isGenericAddress('这汉子')).toBe(true);
    expect(isGenericAddress('众人')).toBe(true);
    expect(isGenericAddress(' 那人 ')).toBe(true);
  });

  test('a real name beginning with 那 still survives', () => {
    expect(isGenericAddress('那青')).toBe(false);
    expect(isGenericAddress('那峰')).toBe(false);
    expect(isGenericAddress('钱十五')).toBe(false);
    expect(isGenericAddress('周二姐')).toBe(false);
    expect(isGenericAddress('')).toBe(false);
  });
});
