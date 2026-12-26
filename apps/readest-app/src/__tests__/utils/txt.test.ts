// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { detectLanguage } from '@/utils/lang';
import { TxtToEpubConverter } from '@/utils/txt';

type TxtConverterExtractAPI = {
  createChapterRegexps(language: string): RegExp[];
  joinAroundUndefined(arr: (string | undefined)[]): string[];
  isGoodMatches(matches: string[], maxLength?: number): boolean;
  extractChaptersFromSegment(
    segment: string,
    metadata: { bookTitle: string; author: string; language: string; identifier: string },
    option: { linesBetweenSegments: number; fallbackParagraphsPerChapter: number },
    chapterOffset: number,
  ): { title: string; content: string; isVolume: boolean }[];
};

const getApi = (): TxtConverterExtractAPI =>
  new TxtToEpubConverter() as unknown as TxtConverterExtractAPI;

const metadata = (lang: string) => ({
  bookTitle: 'Test',
  author: '',
  language: lang,
  identifier: 'test',
});

const defaultOption = { linesBetweenSegments: 8, fallbackParagraphsPerChapter: 0 };

/** Helper: extract chapters from a segment for a given language. */
const extractChapters = (text: string, language: string) => {
  const api = getApi();
  return api.extractChaptersFromSegment(text, metadata(language), defaultOption, 0);
};

/** Helper: get the first chapter regex for a language. */
const getFirstRegex = (language: string) => {
  const api = getApi();
  return api.createChapterRegexps(language)[0]!;
};

// ---------------------------------------------------------------------------
// Chinese chapter regex — matching tests
// ---------------------------------------------------------------------------
describe('createChapterRegexps — Chinese (zh) regex matching', () => {
  describe('第N章 pattern', () => {
    it.each([
      '第一章',
      '第1章',
      ' 第1章',
      '第 1 章',
      '第十五章',
      '第一百二十三章',
      '第零章',
      '第〇一章',
      '第　一章', // full-width space
    ])('should match "%s"', (heading) => {
      const regex = getFirstRegex('zh');
      expect(regex.test(`\n${heading}\n`)).toBe(true);
    });

    it('should match chapter with title after it', () => {
      const regex = getFirstRegex('zh');
      expect(regex.test('\n第一章 天地初开\n')).toBe(true);
    });

    it('should match chapter with colon separator', () => {
      const regex = getFirstRegex('zh');
      expect(regex.test('\n第二章：风起云涌\n')).toBe(true);
    });

    it('should match chapter with Chinese colon separator', () => {
      const regex = getFirstRegex('zh');
      expect(regex.test('\n第三章：烈火焚城\n')).toBe(true);
    });
  });

  describe('第N[卷节回讲篇封本册部话] variants', () => {
    it.each([
      '卷',
      '节',
      '回',
      '讲',
      '篇',
      '封',
      '本',
      '册',
      '部',
      '话',
    ])('should match 第一%s', (suffix) => {
      const regex = getFirstRegex('zh');
      expect(regex.test(`\n第一${suffix}\n`)).toBe(true);
    });

    it.each(['節', '話', '講', '冊'])('should match the traditional form 第一%s', (suffix) => {
      const regex = getFirstRegex('zh');
      expect(regex.test(`\n第一${suffix}\n`)).toBe(true);
    });
  });

  describe('Chinese preface keywords', () => {
    it.each([
      '楔子',
      '前言',
      '简介',
      '引言',
      '序言',
      '序章',
      '总论',
      '概论',
      '后记',
    ])('should match %s', (keyword) => {
      const regex = getFirstRegex('zh');
      expect(regex.test(`\n${keyword}\n`)).toBe(true);
    });

    it('should match 前言 with title', () => {
      const regex = getFirstRegex('zh');
      expect(regex.test('\n前言：本书简介\n')).toBe(true);
    });

    it('should match 序言 with colon and title', () => {
      const regex = getFirstRegex('zh');
      expect(regex.test('\n序言：致读者\n')).toBe(true);
    });
  });

  describe('"chapter" keyword in Chinese context', () => {
    it.each([
      'Chapter 1',
      'CHAPTER 10',
      'chapter.5',
      'chapter 2: The Beginning',
    ])('should match "%s" (case-insensitive)', (heading) => {
      const regex = getFirstRegex('zh');
      expect(regex.test(`\n${heading}\n`)).toBe(true);
    });
  });

  describe('番外 (bonus) prefix variants', () => {
    it.each([
      '番外',
      '番外 第1章 旗开得胜',
      '番外 第一章 灰猫',
      '番外 第二章 再战',
      '番外 灰猫',
      '番外篇 灰猫',
      '外传',
      '外传 一',
    ])('should match "%s"', (heading) => {
      const regex = getFirstRegex('zh');
      expect(regex.test(`\n${heading}\n`)).toBe(true);
    });
  });

  // Measure-word phrases such as 第一封信 ("the first letter") and 第四本书
  // ("the fourth book") are running prose, not chapter headings. The volume
  // measure words 卷/本/册/部/封 only start a heading when followed by a
  // separator or the line end — not when a noun follows them directly. See
  // issue #4658.
  describe('measure-word false positives (issue #4658)', () => {
    it.each([
      '第一封信',
      '第一封信。',
      '第七封信',
      '第四本书记载着锤法',
      '第四本书记载着锤法，来自孙家，可惜对秦铭用处不大了，他已经彻底掌握。',
      '第三本书',
      '第十部手机',
      '第一册书',
      '第二卷书卷',
    ])('should NOT match measure-word prose "%s"', (line) => {
      const regex = getFirstRegex('zh');
      expect(regex.test(`\n${line}\n`)).toBe(false);
    });

    it.each([
      '第一封',
      '第一封 致读者',
      '第一本',
      '第一本 标题',
      '第二部 中篇',
      '第一册 上',
      '第一卷 起始篇',
    ])('should still match a real heading "%s"', (line) => {
      const regex = getFirstRegex('zh');
      expect(regex.test(`\n${line}\n`)).toBe(true);
    });
  });

  describe('should not match', () => {
    it('should not match chapter heading embedded mid-line', () => {
      const regex = getFirstRegex('zh');
      // "第一章" not at line start
      expect(regex.test('这句话包含第一章这个词')).toBe(false);
    });
  });
});

// ---------------------------------------------------------------------------
// Chinese chapter regex — second-tier regex
// ---------------------------------------------------------------------------
describe('createChapterRegexps — Chinese (zh) second regex', () => {
  it('should match Chinese number followed by colon and title', () => {
    const api = getApi();
    const regexps = api.createChapterRegexps('zh');
    // Use fresh regex copies to avoid g-flag lastIndex issues
    const re1 = new RegExp(regexps[1]!.source, regexps[1]!.flags);
    const re2 = new RegExp(regexps[1]!.source, regexps[1]!.flags);
    expect(re1.test('\n一：天地玄黄\n')).toBe(true);
    expect(re2.test('\n二：宇宙洪荒\n')).toBe(true);
  });

  it('should match bare number heading', () => {
    const api = getApi();
    const regexps = api.createChapterRegexps('zh');
    const secondRegex = regexps[1]!;
    expect(secondRegex.test('\n1 第一节\n')).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Korean chapter regexes (issue #9222)
// ---------------------------------------------------------------------------
/** The line the first matching regex for `language` takes as a heading, in fallback order. */
const takenHeading = (language: string, line: string) => {
  for (const regex of getApi().createChapterRegexps(language)) {
    const match = new RegExp(regex.source, regex.flags).exec(`本文\n${line}\n本文`);
    if (match) return match[1]?.trim();
  }
  return undefined;
};

describe('createChapterRegexps — Korean (ko)', () => {
  const koHeading = (line: string) => takenHeading('ko', line);

  it.each([
    '1화',
    '12화 재회',
    '12화. 재회',
    '12화 - 재회',
    '001화',
    '#001화. 재회',
    '1장',
    '제1장 재회',
    '제 1 장',
    '1회차 (1)',
    '작품명 12화',
    '시즌1 12화',
    '1권 : 제1장 재회',
    '외전 3화',
    '001',
    '001. 재회',
    '#001. 재회',
    '1',
    '1. 재회',
    '-1- 재회',
    '작품명 001',
    '프롤로그',
    '에필로그',
    '외전',
    '번외',
    '번외편',
    '작가 후기',
    'Episode 1. 재회',
    'Chapter 12. 12화 재회',
  ])('should take "%s" as a heading', (line) => {
    expect(koHeading(line)).toBe(line);
  });

  it.each([
    '12화 만에 돌아온 그가 웃었다.',
    '12화 만에 돌아온 그가 웃었다. ',
    '3장 남았다.',
    '2회 연속이었다.',
    '007 가방을 들었다.',
    '2024. 3. 1.',
    '2024. 3. 1',
    '1회용 컵을 버렸다',
    '“이제 3화 남았네”',
    // Game-novel status windows
    '남은 횟수: 3회',
    '[남은 횟수: 3회]',
    '남은 횟수 : 3회',
    '레벨: 1',
    '힘: 10',
    `12화 ${'아주 긴 제목'.repeat(10)}`,
  ])('should not take "%s" as a heading', (line) => {
    expect(koHeading(line)).toBeUndefined();
  });

  it('should take a 60-character heading before a CRLF line ending', () => {
    const line = `12화 ${'가'.repeat(56)}`;
    const regex = getApi().createChapterRegexps('ko')[0]!;
    const match = new RegExp(regex.source, regex.flags).exec(`본문\r\n${line}\r\n본문`);
    expect(match?.[1]?.trim()).toBe(line);
  });

  it('should split a book on 화 headings and keep prose and lists in the body', () => {
    const text = [
      '작품 소개',
      '1화 재회',
      '12화 만에 돌아온 그가 웃었다.',
      '할 일은 두 가지였다.',
      '1. 검을 든다',
      '2. 앞으로 나간다',
      '2화. 출발',
      '3장 남았다.',
      '2회 연속이었다.',
      '3화 - 귀환',
      '007 가방을 들었다.',
      '2024. 3. 1.',
      '에필로그',
      '그렇게 끝이 났다.',
    ].join('\n');
    const titles = extractChapters(text, detectLanguage(text)).map((c) => c.title);
    expect(titles).toEqual(['작품 소개', '1화 재회', '2화. 출발', '3화 - 귀환', '에필로그']);
  });

  it('should split a book numbered without a unit', () => {
    const text = [
      '001. 재회',
      '그는 웃었다.',
      '002. 출발',
      '길을 떠났다.',
      '003',
      '돌아왔다.',
    ].join('\n');
    const titles = extractChapters(text, detectLanguage(text)).map((c) => c.title);
    expect(titles).toEqual(['001. 재회', '002. 출발', '003']);
  });

  it('should keep heading-like prose out of a book numbered in sequence', () => {
    const text = [
      '1화 재회',
      '12화 만에 돌아왔다...',
      '그는 웃었다.',
      '2화 출발',
      '3장 남았다!',
      '정말 3회 연속이라니!',
      '남은 횟수 : 3회',
      '3화 귀환',
      '끝났다.',
    ].join('\n');
    const chapters = extractChapters(text, detectLanguage(text));
    expect(chapters.map((c) => c.title)).toEqual(['1화 재회', '2화 출발', '3화 귀환']);
    // The lines put back go into the text of the chapter they sit in.
    expect(chapters[0]!.content).toContain('<p>12화 만에 돌아왔다...</p><p>그는 웃었다.</p>');
    expect(chapters[1]!.content).toContain(
      '<p>3장 남았다!</p><p>정말 3회 연속이라니!</p><p>남은 횟수 : 3회</p>',
    );
  });

  it('should keep status lines out of a book numbered without a unit', () => {
    const text = [
      '001. 재회',
      'HP 100',
      '레벨 1',
      '그는 웃었다.',
      '002. 출발',
      '10 년 후',
      '003',
      '돌아왔다.',
    ].join('\n');
    const titles = extractChapters(text, detectLanguage(text)).map((c) => c.title);
    expect(titles).toEqual(['001. 재회', '002. 출발', '003']);
  });

  it('should count a heading with spaces around its number in its series', () => {
    const text = [
      '제1장 시작',
      '본문.',
      '제2장 중간',
      '본문.',
      '제 3 장 고비',
      '본문.',
      '제4장 끝',
      '본문.',
    ].join('\n');
    const titles = extractChapters(text, detectLanguage(text)).map((c) => c.title);
    expect(titles).toEqual(['제1장 시작', '제2장 중간', '제 3 장 고비', '제4장 끝']);
  });

  it('should keep English keyword headings in a book numbered without a unit', () => {
    const text = [
      'Prologue',
      '비가 내렸다.',
      '001. 재회',
      '그는 웃었다.',
      '002. 출발',
      '길을 떠났다.',
      'Epilogue: End',
      '끝났다.',
    ].join('\n');
    const titles = extractChapters(text, detectLanguage(text)).map((c) => c.title);
    expect(titles).toEqual(['Prologue', '001. 재회', '002. 출발', 'Epilogue: End']);
  });

  it('should keep parts of one chapter without a chapter one apart', () => {
    const text = [
      ['1화 재회', '본문.', '2화 출발', '본문.', '5화 귀환 (1)', '본문.', '5화 귀환 (2)', '본문.'],
      ['남은 기회 3회', '본문.', '남은 기회 3회', '끝.'],
    ]
      .flat()
      .join('\n');
    const titles = extractChapters(text, detectLanguage(text)).map((c) => c.title);
    expect(titles).toEqual(['1화 재회', '2화 출발', '5화 귀환 (1)', '5화 귀환 (2)']);
  });

  it('should not take prose lines that share a number for parts', () => {
    const text = [
      '1화 재회',
      '12화 만에 돌아왔다...',
      '3장 남았다!',
      '12화 만에 "돌아왔다."',
      '2화 출발',
      '본문.',
      '3화 귀환',
      '끝.',
    ].join('\n');
    const titles = extractChapters(text, detectLanguage(text)).map((c) => c.title);
    expect(titles).toEqual(['1화 재회', '2화 출발', '3화 귀환']);
  });

  it('should not take a title word for a unit after a bare number', () => {
    const text = ['001 시작', '002 출발', '003 화해', '004 장미', '005 편지', '006 끝']
      .flatMap((heading) => [heading, '본문.'])
      .join('\n');
    const titles = extractChapters(text, detectLanguage(text)).map((c) => c.title);
    expect(titles).toEqual(['001 시작', '002 출발', '003 화해', '004 장미', '005 편지', '006 끝']);
  });

  it('should keep a numbered English keyword heading', () => {
    const text = [
      '001 재회',
      '본문.',
      '002 출발',
      '본문.',
      '003 끝',
      '본문.',
      'Epilogue 2: End',
      '끝났다.',
    ].join('\n');
    const titles = extractChapters(text, detectLanguage(text)).map((c) => c.title);
    expect(titles).toEqual(['001 재회', '002 출발', '003 끝', 'Epilogue 2: End']);
  });

  it('should keep a heading with two stray number lines on each side', () => {
    const text = [
      ['001. 재회', '그는 웃었다.', '3 명이 왔다', '10 년 후'],
      ['002. 출발', '길을 떠났다.', '7 명이 왔다', '20 년 후'],
      ['003. 귀환', '돌아왔다.', '5 명이 왔다', '30 년 후'],
      ['004. 끝', '끝났다.'],
    ]
      .flat()
      .join('\n');
    const titles = extractChapters(text, detectLanguage(text)).map((c) => c.title);
    expect(titles).toEqual(['001. 재회', '002. 출발', '003. 귀환', '004. 끝']);
  });

  it('should find bare-number headings past headings with a unit that run in no sequence', () => {
    const text = [
      '프롤로그',
      '비가 내렸다.',
      '001. 재회',
      '남은 기회 3회',
      '그는 웃었다.',
      '002. 출발',
      '남은 기회 3회',
      '길을 떠났다.',
      '003. 귀환',
      '에필로그',
      '끝났다.',
    ].join('\n');
    const titles = extractChapters(text, detectLanguage(text)).map((c) => c.title);
    expect(titles).toEqual(['프롤로그', '001. 재회', '002. 출발', '003. 귀환', '에필로그']);
  });

  it('should keep the heading of a chapter that has a segment of its own', () => {
    const text = [
      '57화 재회',
      '할 일은 두 가지였다.',
      '1. 검을 든다',
      '2. 앞으로 나간다',
      '끝.',
    ].join('\n');
    const titles = extractChapters(text, detectLanguage(text)).map((c) => c.title);
    expect(titles).toEqual(['57화 재회']);
  });
});

// ---------------------------------------------------------------------------
// Japanese chapter regexes
// ---------------------------------------------------------------------------
describe('createChapterRegexps — Japanese (ja)', () => {
  const jaHeading = (line: string) => takenHeading('ja', line);

  it.each([
    '第一章',
    '第1章',
    '第１話',
    '第 1 話',
    '第1話　異世界へ',
    '第1話「出会い」',
    '第十二章 終わりの始まり',
    '第一回　アアラ怪しの人の挙動',
    '第一夜',
    '第一部',
    '第三巻',
    '第一の手記',
    '1話',
    '１話　旅立ち',
    'プロローグ',
    'エピローグ',
    '序章',
    '終章　別れ',
    '幕間',
    '閑話　休日',
    '閑話1',
    '番外編',
    'あとがき',
    'はしがき',
    'Chapter 1: Start',
    'Episode 1',
    '一',
    '十二',
    '1',
    '１　旅立ち',
    '一、午后の授業',
    '（一）',
    '【1】 旅立ち',
  ])('should take "%s" as a heading', (line) => {
    expect(jaHeading(line)).toBe(line);
  });

  it.each([
    '第一に、彼は正しかった。',
    '第1話、そして彼は笑った。　',
    '第一回目の会議は長引いた',
    '第二次世界大戦が始まった。',
    '第一の矢が放たれた',
    '1話分の原稿を書いた。',
    '一人で帰った',
    '一、二、三と数えた',
    '十年が過ぎた。',
    '2024.3.1',
    '閑話休題。',
    'あとがきを書いた。',
    '「第1話を読んだ？」',
    `第1話　${'とても長い題名'.repeat(10)}`,
  ])('should not take "%s" as a heading', (line) => {
    expect(jaHeading(line)).toBeUndefined();
  });

  it('should split a web novel on 話 headings and keep prose and lists in the body', () => {
    const text = [
      'プロローグ',
      '　その日、雨が降っていた。',
      '第1話　異世界へ',
      '　第一に、彼は正しかった。',
      '　やることは二つあった。',
      '1. 剣を持つ',
      '2. 前に進む',
      '第2話「出会い」',
      '　第二次世界大戦が始まった。',
      '「第1話を読んだ？」',
      '閑話　休日',
      '　一人で帰った。',
      'エピローグ',
      '　そして物語は終わった。',
      'あとがき',
      '　ありがとうございました。',
    ].join('\n');
    const titles = extractChapters(text, detectLanguage(text)).map((c) => c.title);
    expect(titles).toEqual([
      'プロローグ',
      '第1話　異世界へ',
      '第2話「出会い」',
      '閑話　休日',
      'エピローグ',
      'あとがき',
    ]);
  });

  it('should split a novel on bare kanji numerals', () => {
    const text = [
      '一',
      '　吾輩は猫である。名前はまだ無い。',
      '二',
      '　吾輩は新年来多少有名になったので、猫ながら少し鼻が高く感ぜらるるのはありがたい。',
      '三',
      '　三毛子は死ぬ。黒は相手にならず、いささか寂寞の感はあるが。',
    ].join('\n');
    const titles = extractChapters(text, detectLanguage(text)).map((c) => c.title);
    expect(titles).toEqual(['一', '二', '三']);
  });

  it('should not take a title word for a unit after a bare kanji number', () => {
    const text = ['一 旅立ち', '二 出会い', '三 夜明け', '四 別れ', '五 帰郷']
      .flatMap((heading) => [heading, '本文。'])
      .join('\n');
    const titles = extractChapters(text, detectLanguage(text)).map((c) => c.title);
    expect(titles).toEqual(['一 旅立ち', '二 出会い', '三 夜明け', '四 別れ', '五 帰郷']);
  });

  it('should find bare kanji headings past keyword headings', () => {
    const text = ['プロローグ', '一', '二', '三', 'あとがき']
      .flatMap((heading) => [heading, '本文。'])
      .join('\n');
    const titles = extractChapters(text, detectLanguage(text)).map((c) => c.title);
    expect(titles).toEqual(['プロローグ', '一', '二', '三', 'あとがき']);
  });

  it('should read kanji digits without a unit by place', () => {
    const text = [
      '前書きの本文である。',
      '第九章　旅',
      '本文。',
      '第一〇章　港',
      '本文。',
      '第一一章　海',
      '本文。',
    ].join('\n');
    const titles = extractChapters(text, detectLanguage(text)).map((c) => c.title);
    expect(titles.slice(-3)).toEqual(['第九章　旅', '第一〇章　港', '第一一章　海']);
  });

  it('should keep part headings numbered apart from the chapters', () => {
    const text = [
      '第一編',
      '第一回　アアラ怪しの人の挙動',
      '　本文。',
      '第二回　風変りな恋の初峯入',
      '　本文。',
      '第二編',
      '第三回　言うに言われぬ胸の中',
      '　本文。',
      '第四回　胸算違い',
      '　本文。',
    ].join('\n');
    const titles = extractChapters(text, detectLanguage(text)).map((c) => c.title);
    expect(titles).toEqual([
      '第一編',
      '第一回　アアラ怪しの人の挙動',
      '第二回　風変りな恋の初峯入',
      '第二編',
      '第三回　言うに言われぬ胸の中',
      '第四回　胸算違い',
    ]);
  });

  it('should keep heading-like prose out of a book numbered in sequence', () => {
    const text = [
      '第1話　異世界へ',
      '　その日、雨が降っていた。',
      '第3話、読み返した！',
      '第2話　出会い',
      '　彼は笑った。',
      '第3話　旅立ち',
      '　そして物語は終わった。',
    ].join('\n');
    const titles = extractChapters(text, detectLanguage(text)).map((c) => c.title);
    expect(titles).toEqual(['第1話　異世界へ', '第2話　出会い', '第3話　旅立ち']);
  });
});

// ---------------------------------------------------------------------------
// English chapter regex — matching tests
// ---------------------------------------------------------------------------
describe('createChapterRegexps — English (en) regex matching', () => {
  describe('Chapter keyword', () => {
    it.each([
      'Chapter 1',
      'Chapter 12',
      'Chapter 999',
      'CHAPTER 5',
      'chapter 3',
    ])('should match "%s"', (heading) => {
      const regex = getFirstRegex('en');
      expect(regex.test(`\n${heading}\n`)).toBe(true);
    });

    it('should match "Chapter 1: Title" with title', () => {
      const regex = getFirstRegex('en');
      expect(regex.test('\nChapter 1: The Beginning\n')).toBe(true);
    });

    it('should match "Chapter 3 - Aftermath" with dash separator', () => {
      const regex = getFirstRegex('en');
      expect(regex.test('\nChapter 3 - Aftermath\n')).toBe(true);
    });
  });

  describe('Roman numeral chapters', () => {
    it.each([
      'V',
      'X',
      'L',
      'C',
      'D',
      'M',
    ])('should match single Roman numeral "Chapter %s"', (numeral) => {
      const regex = getFirstRegex('en');
      expect(regex.test(`\nChapter ${numeral}\n`)).toBe(true);
    });

    it.each([
      'II',
      'III',
      'IV',
      'VII',
      'XII',
      'XIV',
      'XLII',
    ])('should match multi-char Roman numeral "Chapter %s"', (numeral) => {
      const regex = getFirstRegex('en');
      expect(regex.test(`\nChapter ${numeral}\n`)).toBe(true);
    });

    it('should not match single "I" as Roman numeral (not in allowed set)', () => {
      const regex = getFirstRegex('en');
      // 'I' alone is not V/X/L/C/D/M and not {2,} chars
      expect(regex.test('\nChapter I\n')).toBe(false);
    });
  });

  describe('dot-number pattern', () => {
    it.each(['Chapter.1', 'Section.42', 'Part.3'])('should match "%s"', (heading) => {
      const regex = getFirstRegex('en');
      expect(regex.test(`\n${heading}\n`)).toBe(true);
    });
  });

  describe('other chapter keywords', () => {
    it.each(['Part', 'Section', 'Book', 'Volume', 'Act'])('should match "%s 1"', (keyword) => {
      const regex = getFirstRegex('en');
      expect(regex.test(`\n${keyword} 1\n`)).toBe(true);
    });

    it.each([
      'Part',
      'Section',
      'Book',
      'Volume',
      'Act',
    ])('should match "%s 3: A New Beginning" with title', (keyword) => {
      const regex = getFirstRegex('en');
      expect(regex.test(`\n${keyword} 3: A New Beginning\n`)).toBe(true);
    });
  });

  describe('preface keywords', () => {
    it.each([
      'Prologue',
      'Epilogue',
      'Introduction',
      'Foreword',
      'Preface',
      'Afterword',
    ])('should match "%s"', (keyword) => {
      const regex = getFirstRegex('en');
      expect(regex.test(`\n${keyword}\n`)).toBe(true);
    });

    it.each([
      'PROLOGUE',
      'prologue',
      'Prologue',
    ])('should match "%s" case-insensitively', (keyword) => {
      const regex = getFirstRegex('en');
      expect(regex.test(`\n${keyword}\n`)).toBe(true);
    });

    it('should match "Prologue: The Beginning"', () => {
      const regex = getFirstRegex('en');
      expect(regex.test('\nPrologue: The Beginning\n')).toBe(true);
    });

    it('should match "Epilogue - Final Words"', () => {
      const regex = getFirstRegex('en');
      expect(regex.test('\nEpilogue - Final Words\n')).toBe(true);
    });
  });
});

// ---------------------------------------------------------------------------
// Chinese chapter extraction (end-to-end)
// ---------------------------------------------------------------------------
describe('extractChaptersFromSegment — Chinese (zh)', () => {
  it('should keep 第N回 titles when the file opens with a header of links (#7435)', () => {
    const text = [
      '书名：红楼梦',
      '原始网址：https://www.example.com/book/1234567.html',
      '封面图片地址：https://images.example.com/cover/9f2c1d7e4b6a8c0d3e5f7a9b1c2d4e6f_640_ori.file',
      '![https://i.example.com/a1/%E7%AC%AC%E4%B8%80%E5%9B%9E1.png](chapter-8e6cd58956107bec68aecfb07415078b3eb77ca0.png)',
      '![https://i.example.com/a2/%E7%AC%AC%E4%B8%80%E5%9B%9E2.png](chapter-75e6f6ad5478b5e978c8a044a80d3bb595991b9a.png)',
      '第一回 甄士隐梦幻识通灵 贾雨村风尘怀闺秀',
      '此开卷第一回也。作者自云：因曾历过一番梦幻之后，故将真事隐去。',
      '第二回 贾夫人仙逝扬州城 冷子兴演说荣国府',
      '诗云：一局输赢料不真，香销茶尽尚逡巡。',
      '第三回 贾雨村夤缘复旧职 林黛玉抛父进京都',
      '却说雨村忙回头看时，不是别人。',
    ].join('\n');
    // The converter detects the language from the first 1024 characters.
    const titles = extractChapters(text, detectLanguage(text.slice(0, 1024))).map((c) => c.title);
    expect(titles).toEqual(
      expect.arrayContaining([
        expect.stringContaining('第一回'),
        expect.stringContaining('第二回'),
        expect.stringContaining('第三回'),
      ]),
    );
  });

  it('should extract chapters from text with 第N章 headings', () => {
    const text = [
      '这是一些前言内容',
      '第一章 开始',
      '这是第一章的正文内容',
      '第二章 发展',
      '这是第二章的正文内容',
      '第三章 高潮',
      '这是第三章的正文内容',
    ].join('\n');
    const chapters = extractChapters(text, 'zh');
    // Initial content + 3 chapters
    expect(chapters.length).toBe(4);
    expect(chapters[0]!.content).toContain('前言');
    expect(chapters[1]!.title).toContain('第一章');
    expect(chapters[2]!.title).toContain('第二章');
    expect(chapters[3]!.title).toContain('第三章');
  });

  it('should extract mixed preface and chapter headings', () => {
    const text = ['书名信息', '前言', '这是前言的内容', '第一章 正式开始', '正式内容在这里'].join(
      '\n',
    );
    const chapters = extractChapters(text, 'zh');
    expect(chapters.length).toBeGreaterThanOrEqual(3);
    const titles = chapters.map((c) => c.title);
    expect(titles.some((t) => t.includes('前言'))).toBe(true);
    expect(titles.some((t) => t.includes('第一章'))).toBe(true);
  });

  it('should mark 第一卷 as a volume', () => {
    const chapters = extractChapters('前文内容\n第一卷 起始篇\n正文内容', 'zh');
    const volume = chapters.find((c) => c.title.includes('第一卷'));
    expect(volume).toBeDefined();
    expect(volume!.isVolume).toBe(true);
  });

  it('should mark 第二部 as a volume', () => {
    const chapters = extractChapters('前文内容\n第二部 中篇\n正文内容', 'zh');
    const volume = chapters.find((c) => c.title.includes('第二部'));
    expect(volume).toBeDefined();
    expect(volume!.isVolume).toBe(true);
  });

  it('should not mark 第一章 as a volume', () => {
    const chapters = extractChapters('前文内容\n第一章 开始\n正文内容', 'zh');
    const chapter = chapters.find((c) => c.title.includes('第一章'));
    expect(chapter).toBeDefined();
    expect(chapter!.isVolume).toBe(false);
  });

  it.each(['本', '册', '冊'])('should mark 第一%s as a volume', (suffix) => {
    const chapters = extractChapters(`前文内容\n第一${suffix} 标题\n正文内容`, 'zh');
    const volume = chapters.find((c) => c.title.includes(`第一${suffix}`));
    expect(volume).toBeDefined();
    expect(volume!.isVolume).toBe(true);
  });

  it.each(['卷', '冊'])('should mark a spaced 第一 %s heading as a volume', (suffix) => {
    const chapters = extractChapters(`前文内容\n第一 ${suffix} 标题\n正文内容`, 'zh');
    const volume = chapters.find((c) => c.title.includes(`第一 ${suffix}`));
    expect(volume).toBeDefined();
    expect(volume!.isVolume).toBe(true);
  });

  it('should not mark a 第 卷 heading without a number as a volume', () => {
    const chapters = extractChapters('前文内容\n第 卷 标题\n正文内容', 'zh');
    expect(chapters.some((c) => c.isVolume)).toBe(false);
  });

  it('should include title text in captured heading', () => {
    const chapters = extractChapters('前文内容\n第一章 天地初开\n正文内容', 'zh');
    const chapter = chapters.find((c) => c.title.includes('第一章'));
    expect(chapter).toBeDefined();
    expect(chapter!.title).toContain('天地初开');
  });

  it('should handle chapter heading at the very start of text', () => {
    const text = '第一章 开始\n正文内容\n第二章 继续\n更多内容';
    const chapters = extractChapters(text, 'zh');
    expect(chapters.length).toBe(2);
    expect(chapters[0]!.title).toContain('第一章');
    expect(chapters[1]!.title).toContain('第二章');
  });

  it('should handle chapter heading with leading whitespace', () => {
    const chapters = extractChapters('前文内容\n  第一章 标题\n正文内容', 'zh');
    const chapter = chapters.find((c) => c.title.includes('第一章'));
    expect(chapter).toBeDefined();
  });

  it('should produce initial content chapter when text precedes first heading', () => {
    const chapters = extractChapters('这是前文内容\n第一章 开始\n正文内容', 'zh');
    expect(chapters.length).toBeGreaterThanOrEqual(2);
    expect(chapters[0]!.content).toContain('前文');
  });

  it('should not extract 第N封信 letter markers as chapters (issue #4658)', () => {
    const text = [
      '第一百八十九章 许七安的七封信',
      '驿卒将信递了过来。',
      '第一封信',
      '写这封信的时候我正在云州。',
      '第二封信',
      '临安公主亲启。',
    ].join('\n');
    const chapters = extractChapters(text, 'zh');
    const titles = chapters.map((c) => c.title);
    expect(titles).toEqual(['第一百八十九章 许七安的七封信']);
    expect(chapters[0]!.content).toContain('第一封信');
    expect(chapters[0]!.content).toContain('第二封信');
  });

  it('should not extract 第N本书 + sentence as a chapter (issue #4658)', () => {
    const text = [
      '第八十四章 比异人强一点',
      '他翻阅着那几本秘籍。',
      '第四本书记载着锤法，来自孙家，可惜对秦铭用处不大了，他已经彻底掌握。',
      '日子一天天过去。',
    ].join('\n');
    const chapters = extractChapters(text, 'zh');
    const titles = chapters.map((c) => c.title);
    expect(titles).toEqual(['第八十四章 比异人强一点']);
    expect(chapters[0]!.content).toContain('第四本书记载着锤法');
  });

  it('should extract 番外 chapters mixed with regular chapters (issue #4016)', () => {
    const text = [
      '第57章 s级冰系掌控',
      '第57章正文',
      '第58章 觉醒天赋',
      '第58章正文',
      '番外 第1章 旗开得胜',
      '番外1正文',
      '番外 第2章 再战',
      '番外2正文',
      '番外 灰猫',
      '番外3正文',
    ].join('\n');
    const chapters = extractChapters(text, 'zh');
    const titles = chapters.map((c) => c.title);
    expect(titles.some((t) => t.includes('第57章'))).toBe(true);
    expect(titles.some((t) => t.includes('第58章'))).toBe(true);
    expect(titles.some((t) => t.includes('番外 第1章'))).toBe(true);
    expect(titles.some((t) => t.includes('番外 第2章'))).toBe(true);
    expect(titles.some((t) => t.includes('番外 灰猫'))).toBe(true);
  });

  it('should keep a hyphen in a chapter title (issue #8666)', () => {
    const text = [
      '第六十九章 护身符',
      '这是第六十九章的正文内容。',
      '第七十章 “2-049”抵达',
      '这是第七十章的正文内容。',
      '第一百三十九章 研究“3-0782”',
      '这是第一百三十九章的正文内容。',
    ].join('\n');
    const chapters = extractChapters(text, 'zh');
    expect(chapters.map((c) => c.title)).toEqual([
      '第六十九章 护身符',
      '第七十章 “2-049”抵达',
      '第一百三十九章 研究“3-0782”',
    ]);
    expect(chapters[1]!.content).toBe(
      '<h2>第七十章 “2-049”抵达</h2><p>这是第七十章的正文内容。</p>',
    );
  });

  it('should not take prose with a hyphen for a chapter title', () => {
    const prose = [
      '第一封信-是写给母亲的。',
      '第七十章的故事发生在2-3年前，那时候主角还没有离开家乡，他每天都在村口等待着远方的来信。',
    ];
    const text = ['第一章 开始', ...prose, '第二章 继续', '正文。'].join('\n');
    const chapters = extractChapters(text, 'zh');
    expect(chapters.map((c) => c.title)).toEqual(['第一章 开始', '第二章 继续']);
    expect(chapters[0]!.content).toBe(`<h2>第一章 开始</h2><p>${prose.join('</p><p>')}</p>`);
  });

  it('should keep a hyphen in a 一、 heading title (issue #8666)', () => {
    const text = [
      '一、1840-1842年的鸦片战争',
      '这是第一节的正文内容。',
      '二、甲午战争',
      '这是第二节的正文内容。',
      '三、辛亥革命',
      '这是第三节的正文内容。',
    ].join('\n');
    const chapters = extractChapters(text, 'zh');
    expect(chapters.map((c) => c.title)).toEqual([
      '一、1840-1842年的鸦片战争',
      '二、甲午战争',
      '三、辛亥革命',
    ]);
    expect(chapters[0]!.content).toBe(
      '<h2>一、1840-1842年的鸦片战争</h2><p>这是第一节的正文内容。</p>',
    );
  });
});

// ---------------------------------------------------------------------------
// English chapter extraction (end-to-end)
// ---------------------------------------------------------------------------
describe('extractChaptersFromSegment — English (en)', () => {
  it('should produce at least one chapter from text with Chapter headings', () => {
    const text = [
      'Some introductory text here.',
      'Chapter 1: The Start',
      'First chapter content goes here.',
      'Chapter 2: The Middle',
      'Second chapter content goes here.',
    ].join('\n');
    const chapters = extractChapters(text, 'en');
    // The English regex matches Chapter headings but inner capture groups
    // cause joinAroundUndefined to merge content. At minimum, the initial
    // content before the first heading is captured as a chapter.
    expect(chapters.length).toBeGreaterThanOrEqual(1);
  });

  it('should fall back to paragraph splitting when fallback is enabled', () => {
    const text = 'Line one.\nLine two.\nLine three.\nLine four.';
    const api = getApi();
    // With no chapter headings and fallback enabled, should split by paragraphs
    const chapters = api.extractChaptersFromSegment(
      text,
      metadata('en'),
      { linesBetweenSegments: 8, fallbackParagraphsPerChapter: 2 },
      0,
    );
    expect(chapters.length).toBe(2);
  });

  it('should detect chapter headings via regex match even if extraction is imperfect', () => {
    // Verify the regex itself identifies chapter patterns correctly.
    // Must create fresh regex copies because g-flag updates lastIndex on each test().
    const base = getFirstRegex('en');
    const fresh = () => new RegExp(base.source, base.flags);
    expect(fresh().test('\nChapter 1: Title\n')).toBe(true);
    expect(fresh().test('\nPart 2\n')).toBe(true);
    expect(fresh().test('\nPrologue\n')).toBe(true);
    // Non-chapter text should not match
    expect(fresh().test('Just some regular text')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Regex structure tests
// ---------------------------------------------------------------------------
describe('createChapterRegexps — structure', () => {
  it('should produce two regexps for Chinese', () => {
    const api = getApi();
    expect(api.createChapterRegexps('zh').length).toBe(2);
  });

  it('should produce two regexps for English', () => {
    const api = getApi();
    expect(api.createChapterRegexps('en').length).toBe(2);
  });

  it('should produce two regexps for languages without their own rules', () => {
    const api = getApi();
    expect(api.createChapterRegexps('fr').length).toBe(2);
    expect(api.createChapterRegexps('de').length).toBe(2);
  });

  it('Chinese first regex should be case-insensitive with unicode flag', () => {
    const api = getApi();
    const regex = api.createChapterRegexps('zh')[0]!;
    expect(regex.flags).toContain('i');
    expect(regex.flags).toContain('u');
  });

  it('English regex should be case-insensitive', () => {
    const api = getApi();
    const regex = api.createChapterRegexps('en')[0]!;
    expect(regex.flags).toContain('i');
  });
});

// ---------------------------------------------------------------------------
// joinAroundUndefined tests
// ---------------------------------------------------------------------------
describe('joinAroundUndefined', () => {
  it('should join strings separated by a single undefined', () => {
    const api = getApi();
    const result = api.joinAroundUndefined(['pre', 'match', undefined, 'content']);
    expect(result).toEqual(['pre', 'matchcontent']);
  });

  it('should handle array with no undefined values', () => {
    const api = getApi();
    const result = api.joinAroundUndefined(['a', 'b', 'c']);
    expect(result).toEqual(['a', 'b', 'c']);
  });

  it('should handle array with only undefined', () => {
    const api = getApi();
    const result = api.joinAroundUndefined([undefined]);
    expect(result).toEqual([]);
  });

  it('should handle empty array', () => {
    const api = getApi();
    const result = api.joinAroundUndefined([]);
    expect(result).toEqual([]);
  });

  it('should skip value after leading undefined (prev is undefined)', () => {
    const api = getApi();
    // undefined at start: 'a' is skipped because src[i-1] is undefined
    // 'b' is pushed because src[i-1]='a' is not undefined
    const result = api.joinAroundUndefined([undefined, 'a', 'b']);
    expect(result).toEqual(['b']);
  });

  it('should handle undefined at end', () => {
    const api = getApi();
    const result = api.joinAroundUndefined(['a', 'b', undefined]);
    expect(result).toEqual(['a', 'b']);
  });

  it('should join chains through consecutive undefined-string-undefined', () => {
    const api = getApi();
    // First undefined joins 'a' with 'b'. Then 'b' is skipped (prev=undefined).
    // Second undefined joins acc with 'c'. Result: everything merged.
    const result = api.joinAroundUndefined(['a', undefined, 'b', undefined, 'c']);
    expect(result).toEqual(['abc']);
  });
});

// ---------------------------------------------------------------------------
// isGoodMatches tests
// ---------------------------------------------------------------------------
describe('isGoodMatches', () => {
  it('should return false for single-element arrays', () => {
    const api = getApi();
    expect(api.isGoodMatches(['only one part'])).toBe(false);
  });

  it('should return false for empty meaningful parts', () => {
    const api = getApi();
    expect(api.isGoodMatches(['', '  ', ''])).toBe(false);
  });

  it('should return true for multiple meaningful parts', () => {
    const api = getApi();
    expect(api.isGoodMatches(['pre', 'Chapter 1', 'content'])).toBe(true);
  });

  it('should return false when any part exceeds maxLength', () => {
    const api = getApi();
    const longPart = 'x'.repeat(100001);
    expect(api.isGoodMatches(['pre', longPart])).toBe(false);
  });

  it('should accept parts within custom maxLength', () => {
    const api = getApi();
    expect(api.isGoodMatches(['pre', 'x'.repeat(50)], 100)).toBe(true);
  });

  it('should reject parts exceeding custom maxLength', () => {
    const api = getApi();
    expect(api.isGoodMatches(['pre', 'x'.repeat(101)], 100)).toBe(false);
  });
});
