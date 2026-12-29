import { describe, expect, it } from 'vitest';
import { alignSpokenWords } from '@/services/tts/spokenWords';

// The words are what NeuTTS 2.0.1 returned for each sentence.
const align = (text: string, lang: string, words: string) =>
  alignSpokenWords(
    text,
    lang,
    words.split('|').map((word, i) => ({ text: word, start: i, end: i + 1 })),
  );
const spans = (text: string, lang: string, words: string) =>
  align(text, lang, words).map((boundary) => boundary.text);

describe('alignSpokenWords', () => {
  it('spells each word as the book does, whatever its marks and case', () => {
    expect(
      spans(
        "“Don’t,” cried Alice; (she couldn't help it) “go!”",
        'en',
        "Don't,|cried|Alice,|she|couldn't|help|it,|go!",
      ),
    ).toEqual(['Don’t', 'cried', 'Alice', 'she', "couldn't", 'help', 'it', 'go']);
    expect(spans('Chapter IV', 'en', 'chapter|four.')).toEqual(['Chapter', 'IV']);
  });

  it('gives a number read as several words all of their time', () => {
    const boundaries = align(
      "In 1984 it was 7:30 a.m. on St. James's St., No. 10.",
      'en',
      "In|nineteen|eighty|four|it|was|seven|thirty|A|M|on|Saint|James's|Street,|number|ten.",
    );
    expect(boundaries.map((b) => b.text)).toEqual([
      'In',
      '1984',
      'it',
      'was',
      '7:30 a.m',
      'on',
      'St',
      "James's",
      'St',
      'No',
      '10',
    ]);
    expect(boundaries[1]).toEqual({ text: '1984', offset: 10_000_000, duration: 30_000_000 });
  });

  it('keeps the words around signs the voice reads out', () => {
    expect(
      spans('He said *no* & left [sic] — * * *', 'en', 'He|said|no|and|left,|sic,|star|star|star.'),
    ).toEqual(['He', 'said', 'no', 'left', 'sic']);
  });

  it.each([
    [
      'fr',
      'L’homme qu’il a vu à 18 h 30, c’est M. Dupont : « Bonjour ! »',
      "L'homme|qu'il|a|vu|à|dix-huit|heures|trente,|c'est|Monsieur|Dupont,|Bonjour!",
      ['L’homme', 'qu’il', 'a', 'vu', 'à', '18', 'h', '30', 'c’est', 'M', 'Dupont', 'Bonjour'],
    ],
    [
      'de',
      'Am 3. Mai 1891 kostete es z. B. 12,50 € im 2. Stock.',
      'Am|dritten|Mai|achtzehnhunderteinundneunzig|kostete|es|zum|Beispiel|zwölf|Euro,|fünfzig|Cent|im|zweiten|Stock.',
      ['Am', '3', 'Mai', '1891', 'kostete', 'es', 'z. B. 12,50', 'im', '2', 'Stock'],
    ],
    [
      'ko',
      '그는 3시 20분에 “안녕!” 하고 말했다.',
      '그는|세|시|이십|분에,|안녕!|하고|말했다.',
      ['그는', '3', '시', '20', '분에', '안녕', '하고', '말했다'],
    ],
  ])('aligns %s', (lang, text, words, expected) => {
    expect(spans(text, lang, words)).toEqual(expected);
  });

  // Chinese comes back as the pinyin of each syllable.
  it('gives Chinese words the time of their characters', () => {
    const boundaries = align(
      '他说：“我不知道……你呢？”——然后、慢慢地、走了。',
      'zh',
      'ta1|shuo1,|wo3|bu4|zhi1|dao4,|ni3|ne?|ran2|hou4,|man4|man4|di4,|zou3|le.',
    );
    expect(boundaries.map((b) => b.text).join('')).toBe('他说我不知道你呢然后慢慢地走了');
    expect(boundaries.find((b) => b.text === '然后')).toEqual({
      text: '然后',
      offset: 80_000_000,
      duration: 20_000_000,
    });
  });

  it.each([
    // A syllable for each digit.
    ['第3回，2026年。', 'di4|san1|hui2,|er4|ling2|er4|liu4|nian2.', ['第', 1], ['2026', 4]],
    // One number: it has what the characters around it leave.
    ['漲了30%。好。', 'zhang3|le|bai3|fen1|zhi1|san1|shi2.|hao3.', ['30', 5], ['好', 1]],
    // Several: which syllable is whose isn't known, so they stay together.
    [
      '第3回写道：2026年漲了30%。',
      'di4|san1|hui2|xie3|dao4,|er4|ling2|er4|liu4|nian2|zhang3|le|bai3|fen1|zhi1|san1|shi2.',
      ['第', 1],
      ['3回写道：2026年漲了30', 16],
    ],
  ] as [
    string,
    string,
    ...[string, number][],
  ][])('gives the numbers in %s their own syllables', (text, words, ...expected) => {
    const boundaries = align(text, 'zh', words);
    const lengths = boundaries.map((b) => [b.text, b.duration / 10_000_000]);
    expect(lengths).toEqual(expect.arrayContaining(expected));
    // Nothing is read twice or left out.
    expect(lengths.reduce((sum, [, length]) => sum + Number(length), 0)).toBe(
      words.split('|').length,
    );
  });

  it('has no words to follow when the voice returned none', () => {
    expect(alignSpokenWords('Hello', 'en', [])).toEqual([]);
    expect(alignSpokenWords('你好', 'zh', [])).toEqual([]);
  });
});
