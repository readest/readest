// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { getCandidates, toKana, WordList } from '@/utils/inputMethods';

/** A list as keyboard-words.py writes it. */
const list = (...lines: string[]) => new WordList(lines.sort().join('\n') + '\n');
const texts = (lang: string, typed: string, words: WordList) =>
  getCandidates(lang, typed, words).map(({ text, length }) => `${text}${length}`);

describe('Chinese', () => {
  const pinyin = list(
    'kan 30看 60刊',
    'kanjian 46看见',
    'kanshu 45看书',
    'ni 20你 50尼',
    'nihao 48你好',
    'shu 40书 45树',
    'wo 20我 60握',
    'women 34我们',
  );

  it('puts the likeliest words for all the letters first, then words for fewer', () => {
    expect(texts('zh-CN', 'nihao', pinyin)).toEqual(['你好5', '你2', '尼2']);
    expect(texts('zh-CN', 'kan', pinyin)).toEqual(['看3', '看书3', '看见3', '刊3']);
  });

  it('makes a sentence of the likeliest words', () => {
    expect(texts('zh-CN', 'womenkanshu', pinyin)[0]).toBe('我们看书11');
  });

  it('puts a likely word typed halfway before an unlikely one typed in full', () => {
    const words = list('ho 80好哦', 'hou 40后');
    expect(texts('zh-CN', 'ho', words)).toEqual(['后2', '好哦2']);
  });

  it('completes a word typed halfway', () => {
    expect(texts('zh-CN', 'nih', pinyin)[0]).toBe('你好3');
  });

  it('leaves letters that start no word', () => {
    expect(texts('zh-CN', 'womenx', pinyin)[0]).toBe('我们5');
    expect(texts('zh-CN', 'x', pinyin)).toEqual([]);
  });

  it('completes from the line of a prefix that starts many words', () => {
    const words = list('n* 20你 40年', 'nian 40年', 'ni 20你');
    expect(texts('zh-CN', 'n', words)).toEqual(['你1', '年1']);
  });

  it('splits no syllable from its tone', () => {
    const zhuyin = list('ㄏㄠ 40好 60號', 'ㄏㄠˇ 40好', 'ㄋㄧ 30你', 'ㄋㄧˇ 30你', 'ㄋㄧˋ 50逆');
    expect(texts('zh-TW', 'ㄋㄧˋㄏㄠ', zhuyin)).toEqual(['逆好5', '逆3']);
  });
});

describe('Japanese', () => {
  const type = (keys: string) => Array.from(keys).reduce((typed, key) => toKana(typed + key), '');

  it.each([
    ['nihongo', 'にほんご'],
    ['gakkou', 'がっこう'],
    ['konnnichiha', 'こんにちは'],
    ['kinnen', 'きんえn'],
    ['kin', 'きn'],
    ['matcha', 'まっちゃ'],
    ['jisho', 'じしょ'],
    ['konpyuーtaー', 'こんぴゅーたー'],
    ['honーya', 'ほんーや'],
    ['paーthiー', 'ぱーてぃー'],
    ['tsuduku', 'つづく'],
    ['kyakkan', 'きゃっかn'],
    ['ky', 'ky'],
    ['xtsu', 'っ'],
  ])('%s → %s', (keys, kana) => {
    expect(type(keys)).toBe(kana);
  });

  const words = list('ほん 40本', 'ほんを 60本を', 'を 22を', 'よむ 60読む', 'ほ 70帆');

  it('converts what is typed, and offers it as it is', () => {
    expect(texts('ja', type('honwoyomu'), words).slice(0, 3)).toEqual([
      '本を読む5',
      'ほんをよむ5',
      'ホンヲヨム5',
    ]);
  });

  it('takes an n at the end for ん, and waits for a syllable to be complete', () => {
    expect(texts('ja', 'ほn', words)).toEqual(['本2', '本を2', 'ほん2', 'ホン2', '帆1']);
    expect(texts('ja', 'ほんy', words)[0]).toBe('本2');
    expect(texts('ja', 'k', words)).toEqual([]);
  });
});
