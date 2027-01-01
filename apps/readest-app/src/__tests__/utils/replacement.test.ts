// @vitest-environment happy-dom
import { describe, test, expect, vi, afterEach } from 'vitest';
// MUST BE FIRST — before imports
vi.mock('@/services/translators/cache', () => ({
  initCache: vi.fn(),
  getCachedTranslation: vi.fn(() => null),
  saveToCache: vi.fn(),
  pruneCache: vi.fn(),
}));

vi.mock('@/store/settingsStore', () => {
  const mockState = {
    settings: {
      globalViewSettings: { proofreadRules: [] },
      globalReadSettings: {},
      kosync: { enabled: false },
    },
    setSettings: vi.fn(),
    saveSettings: vi.fn(),
  };

  const fn = vi.fn(() => mockState) as unknown as {
    (): typeof mockState;
    getState: () => typeof mockState;
    setState: (partial: Partial<typeof mockState>) => void;
    subscribe: (listener: () => void) => () => void;
    destroy: () => void;
  };
  fn.getState = () => mockState;
  fn.setState = vi.fn();
  fn.subscribe = vi.fn();
  fn.destroy = vi.fn();

  return { useSettingsStore: fn };
});

vi.mock('@/store/readerStore', () => {
  const mockState = {
    getViewSettings: () => ({ proofreadRules: [] }),
    setViewSettings: vi.fn(),
  };

  const fn = vi.fn(() => mockState) as unknown as {
    (): typeof mockState;
    getState: () => typeof mockState;
    setState: (partial: Partial<typeof mockState>) => void;
    subscribe: (listener: () => void) => () => void;
    destroy: () => void;
  };
  fn.getState = () => mockState;
  fn.setState = vi.fn();
  fn.subscribe = vi.fn();
  fn.destroy = vi.fn();

  return { useReaderStore: fn };
});

vi.mock('@/store/bookDataStore', () => {
  const mockState = {
    getConfig: () => ({}),
    saveConfig: vi.fn(),
  };

  const fn = vi.fn(() => mockState) as unknown as {
    (): typeof mockState;
    getState: () => typeof mockState;
    setState: (partial: Partial<typeof mockState>) => void;
    subscribe: (listener: () => void) => () => void;
    destroy: () => void;
  };
  fn.getState = () => mockState;
  fn.setState = vi.fn();
  fn.subscribe = vi.fn();
  fn.destroy = vi.fn();

  return { useBookDataStore: fn };
});

import { proofreadTransformer } from '@/services/transformers/proofread';
import { TransformContext } from '@/services/transformers/types';
import { ViewSettings, ProofreadRule } from '@/types/book';
import { validateReplacementRulePattern } from '@/store/proofreadStore';

describe('proofreadTransformer', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const createMockContext = (
    rules: ProofreadRule[] | undefined,
    content: string,
    sectionHref?: string,
    sectionCfi?: string,
  ): TransformContext => {
    const viewSettings = {
      proofreadRules: rules,
    } as Partial<ViewSettings> as ViewSettings;

    return {
      bookKey: 'test-book',
      viewSettings,
      userLocale: 'en',
      content,
      isFixedLayout: false,
      sectionHref,
      sectionCfi,
      transformers: ['proofread'],
    };
  };

  describe('basic functionality', () => {
    test('should return content unchanged when no rules', async () => {
      const ctx = createMockContext(undefined, '<p>Hello world</p>');
      const result = await proofreadTransformer.transform(ctx);
      expect(result).toContain('Hello world');
    });

    test('should return content unchanged when rules array is empty', async () => {
      const ctx = createMockContext([], '<p>Hello world</p>');
      const result = await proofreadTransformer.transform(ctx);
      expect(result).toContain('Hello world');
    });

    test('should apply simple string replacement with whole-word matching', async () => {
      const rules: ProofreadRule[] = [
        {
          id: '1',
          scope: 'book',
          pattern: 'Hello',
          replacement: 'Hi',
          enabled: true,
          isRegex: false,
          caseSensitive: true,
          order: 1,
          wholeWord: true,
        },
      ];
      const ctx = createMockContext(rules, '<p>Hello world</p>');
      const result = await proofreadTransformer.transform(ctx);

      expect(result).toContain('Hi world');
      expect(result).not.toContain('Hello');
    });

    test('should apply multiple simple replacements', async () => {
      const rules: ProofreadRule[] = [
        {
          id: '1',
          scope: 'book',
          pattern: 'cat',
          replacement: 'dog',
          enabled: true,
          isRegex: false,
          caseSensitive: true,
          order: 1,
          wholeWord: true,
        },
        {
          id: '2',
          scope: 'book',
          pattern: 'The',
          replacement: 'A',
          enabled: true,
          isRegex: false,
          caseSensitive: true,
          order: 2,
          wholeWord: true,
        },
      ];
      const ctx = createMockContext(rules, '<p>The cat sat</p>');
      const result = await proofreadTransformer.transform(ctx);

      expect(result).toContain('A dog sat');
    });

    test('should replace all occurrences, not just first', async () => {
      const rules: ProofreadRule[] = [
        {
          id: '1',
          scope: 'book',
          pattern: 'the',
          replacement: 'THE',
          enabled: true,
          isRegex: false,
          caseSensitive: true,
          order: 1,
          wholeWord: true,
        },
      ];
      const ctx = createMockContext(rules, '<p>the cat and the dog</p>');
      const result = await proofreadTransformer.transform(ctx);

      expect(result).toContain('THE cat and THE dog');
    });

    test('should not replace partial word matches with whole-word enabled', async () => {
      const rules: ProofreadRule[] = [
        {
          id: '1',
          scope: 'book',
          pattern: 'cat',
          replacement: 'dog',
          enabled: true,
          isRegex: false,
          caseSensitive: true,
          order: 1,
          wholeWord: true,
        },
      ];
      const ctx = createMockContext(rules, '<p>The cat sat on the category</p>');
      const result = await proofreadTransformer.transform(ctx);

      expect(result).toContain('dog');
      expect(result).toContain('category'); // Should not replace "cat" in "category"
    });

    test.each<[ProofreadRule['scope'], string, string, string, string]>([
      ['book', 'rn', 'm', 'A modern barn, rn.', 'A modem bam, m.'],
      ['library', 'rn', 'm', 'A modern barn, rn.', 'A modem bam, m.'],
      ['book', 'été', 'ete', 'Il a répété cet été.', 'Il a répete cet ete.'],
      ['book', '_', '', 'It was _very_ late.', 'It was very late.'],
    ])('changes parts of words with whole word off: %s rule for %s', async (scope, pattern, replacement, text, expected) => {
      const rule: ProofreadRule = {
        id: '1',
        scope,
        pattern,
        replacement,
        enabled: true,
        isRegex: false,
        caseSensitive: true,
        order: 1,
        wholeWord: false,
      };
      const ctx = createMockContext([rule], `<p>${text}</p>`);
      const result = await proofreadTransformer.transform(ctx);

      expect(result).toContain(expected);
    });

    test('should replace CJK characters correctly', async () => {
      const rules: ProofreadRule[] = [
        {
          id: '1',
          scope: 'book',
          pattern: '猫',
          replacement: '狗',
          enabled: true,
          isRegex: false,
          caseSensitive: true,
          order: 1,
          wholeWord: true,
        },
      ];
      const ctx = createMockContext(rules, '<p>我有一只猫。</p>');
      const result = await proofreadTransformer.transform(ctx);

      expect(result).toContain('我有一只狗。');
      expect(result).not.toContain('猫');
    });

    test('should replace multiple different words correctly', async () => {
      const rules: ProofreadRule[] = [
        {
          id: '1',
          scope: 'book',
          pattern: '猫',
          replacement: '狗',
          enabled: true,
          isRegex: false,
          caseSensitive: true,
          order: 1,
          wholeWord: true,
        },
        {
          id: '2',
          scope: 'book',
          pattern: '我',
          replacement: '你',
          enabled: true,
          isRegex: false,
          caseSensitive: true,
          order: 2,
          wholeWord: true,
        },
      ];
      const ctx = createMockContext(rules, '<p>我有一只猫。</p>');
      const result = await proofreadTransformer.transform(ctx);

      expect(result).toContain('你有一只狗。');
      expect(result).not.toContain('我');
      expect(result).not.toContain('猫');
    });
  });

  describe('regex functionality', () => {
    test('should apply regex replacement', async () => {
      const rules: ProofreadRule[] = [
        {
          id: '1',
          scope: 'book',
          pattern: '\\d+',
          replacement: 'NUMBER',
          enabled: true,
          isRegex: true,
          caseSensitive: true,
          order: 1,
          wholeWord: false,
        },
      ];
      const ctx = createMockContext(rules, '<p>I have 5 apples and 10 oranges</p>');
      const result = await proofreadTransformer.transform(ctx);

      const parser = new DOMParser();
      const doc = parser.parseFromString(result, 'text/html');
      const bodyText = doc.body?.textContent || '';
      expect(bodyText).not.toMatch(/\d+/);
      expect(bodyText).toContain('NUMBER');
    });

    test('should handle regex with word boundaries', async () => {
      const rules: ProofreadRule[] = [
        {
          id: '1',
          scope: 'book',
          pattern: '\\bcat\\b',
          replacement: 'dog',
          enabled: true,
          isRegex: true,
          caseSensitive: true,
          order: 1,
          wholeWord: false,
        },
      ];
      const ctx = createMockContext(rules, '<p>The cat sat on the category</p>');
      const result = await proofreadTransformer.transform(ctx);

      expect(result).toContain('dog');
      expect(result).toContain('category');
    });

    test('should handle case-sensitive regex', async () => {
      const rules: ProofreadRule[] = [
        {
          id: '1',
          scope: 'book',
          pattern: 'the',
          replacement: 'THE',
          enabled: true,
          isRegex: true,
          caseSensitive: true,
          order: 1,
          wholeWord: false,
        },
      ];
      const ctx = createMockContext(rules, '<p>The cat and the dog</p>');
      const result = await proofreadTransformer.transform(ctx);

      expect(result).toContain('THE');
      expect(result).toContain('The cat'); // uppercase "The" stays untouched
    });

    test('should handle case-insensitive regex when specified', async () => {
      const rules: ProofreadRule[] = [
        {
          id: '1',
          scope: 'book',
          pattern: 'the',
          replacement: 'THE',
          enabled: true,
          isRegex: true,
          caseSensitive: false,
          order: 1,
          wholeWord: false,
        },
      ];
      const ctx = createMockContext(rules, '<p>The cat and the dog</p>');
      const result = await proofreadTransformer.transform(ctx);

      // Both "The" and "the" should be replaced
      expect(result).toContain('THE cat and THE dog');
    });

    test.each([
      ['\\(.*?\\)', 'It rained (see Fig. 2) again (Smith, 2004).', 'It rained  again .'],
      ['\\[\\d+\\]', '[1] Sleep helps memory [12].', ' Sleep helps memory .'],
      ['\\[.*?\\]|\\(.*?\\)', 'One [2] two (three) four.', 'One  two  four.'],
      ['\\s*\\(.*?\\)', 'It rained (again).', 'It rained.'],
      // Only up to the first closing bracket, though a word doesn't follow it.
      ['\\(.*?\\)', 'word(s) and more(s)here', 'word and morehere'],
      ['\\.{4,}', 'Chapter 1 ........ 5', 'Chapter 1  5'],
      // An end that is part of a word still has to be the end of that word.
      ['the', 'the other (the) then', ' other () then'],
      ['\\d+', 'a1 1b 22', 'a1 1b '],
      ['p\\. ?\\d+', 'see (p. 9) and top. 9', 'see () and top. 9'],
      // So does each side of a `|`.
      ['the|a', 'then sea the a', 'then sea  '],
      ['the|then', 'then they', ' they'],
    ])('removes what %s matches from "%s"', async (pattern, text, expected) => {
      const rules: ProofreadRule[] = [
        {
          id: '1',
          scope: 'book',
          pattern,
          replacement: '',
          enabled: true,
          isRegex: true,
          caseSensitive: true,
          order: 1,
          wholeWord: false,
        },
      ];
      const result = await proofreadTransformer.transform(
        createMockContext(rules, `<p>${text}</p>`),
      );
      const doc = new DOMParser().parseFromString(result, 'text/html');
      expect(doc.querySelector('p')!.textContent).toBe(expected);
    });

    // Such a pattern froze every book (#9542).
    test.each([
      ['x*', '<p>one xx two</p>', '<p>one - two</p>'],
      // Flagged as Unicode, where a match can't start inside a surrogate pair.
      ['[é]*', '<p>\u{1F600} é b</p>', '<p>\u{1F600} - b</p>'],
      ['(?=two)', '<p>one two</p>', '<p>one two</p>'],
    ])('leaves alone what %s matches as empty', async (pattern, content, expected) => {
      const rules: ProofreadRule[] = [
        {
          id: '1',
          scope: 'book',
          pattern,
          replacement: '-',
          enabled: true,
          isRegex: true,
          caseSensitive: true,
          order: 1,
          wholeWord: false,
        },
      ];
      // A loop that doesn't move on never returns, so end it from inside.
      const exec = RegExp.prototype.exec;
      let calls = 0;
      const spy = vi.spyOn(RegExp.prototype, 'exec').mockImplementation(function (
        this: RegExp,
        text: string,
      ) {
        if (this.source.includes(pattern) && ++calls > 100) throw new Error('matches for ever');
        return exec.call(this, text);
      });
      try {
        await expect(
          proofreadTransformer.transform(createMockContext(rules, content)),
        ).resolves.toContain(expected);
      } finally {
        spy.mockRestore();
      }
    });
  });

  describe('selection scope', () => {
    // A rule's sectionHref is the TOC href captured at the reading position,
    // which names the nearest preceding nav entry -- a different file whenever
    // the spine item has no TOC entry of its own. The rule's own CFI names its
    // spine item, so the section match rides on that when the book has spine
    // CFIs (#6148).
    const selectionRule = (over: Partial<ProofreadRule> = {}): ProofreadRule => ({
      id: '1',
      scope: 'selection',
      pattern: 'test',
      replacement: 'REPLACED',
      enabled: true,
      isRegex: false,
      caseSensitive: true,
      order: 1,
      wholeWord: true,
      sectionHref: 'chapter1.html',
      cfi: 'epubcfi(/6/14!/4/2,/1:0,/1:4)',
      ...over,
    });

    test('applies a rule whose stale sectionHref names another file in the same spine item', async () => {
      const ctx = createMockContext(
        [selectionRule({ sectionHref: 'contents.html' })],
        '<html><body><p>test content</p></body></html>',
        'chapter7.html',
        'epubcfi(/6/14)',
      );
      const result = await proofreadTransformer.transform(ctx);

      expect(result).toContain('REPLACED');
    });

    test('skips a rule anchored in a different spine item even when the href matches', async () => {
      const ctx = createMockContext(
        [selectionRule()],
        '<html><body><p>test content</p></body></html>',
        'chapter1.html',
        'epubcfi(/6/16)',
      );
      const result = await proofreadTransformer.transform(ctx);

      expect(result).toContain('test content');
      expect(result).not.toContain('REPLACED');
    });

    test('should skip selection rules without matching sectionHref', async () => {
      const rules: ProofreadRule[] = [
        {
          id: '1',
          scope: 'selection',
          pattern: 'test',
          replacement: 'REPLACED',
          enabled: true,
          isRegex: false,
          caseSensitive: true,
          order: 1,
          wholeWord: true,
          sectionHref: 'chapter1.html',
          cfi: 'epubcfi(/6/14!/4/2,/1:0,/1:4)',
        },
      ];
      const ctx = createMockContext(
        rules,
        '<html><body><p>test content</p></body></html>',
        'chapter2.html',
      );
      const result = await proofreadTransformer.transform(ctx);

      // Should not replace because sectionHref doesn't match
      expect(result).toContain('test content');
      expect(result).not.toContain('REPLACED');
    });

    test('should process selection rules with matching sectionHref', async () => {
      const rules: ProofreadRule[] = [
        {
          id: '1',
          scope: 'selection',
          pattern: 'test',
          replacement: 'REPLACED',
          enabled: true,
          isRegex: false,
          caseSensitive: true,
          order: 1,
          wholeWord: true,
          sectionHref: 'chapter1.html',
          cfi: 'epubcfi(/6/14!/4/2,/1:0,/1:4)',
        },
      ];
      const ctx = createMockContext(
        rules,
        '<html><body><p>test content</p></body></html>',
        'chapter1.html',
      );
      const result = await proofreadTransformer.transform(ctx);

      expect(result).not.toContain('test content');
      expect(result).toContain('REPLACED');
    });

    test('should handle selection rules with hash fragments in sectionHref', async () => {
      const rules: ProofreadRule[] = [
        {
          id: '1',
          scope: 'selection',
          pattern: 'test',
          replacement: 'REPLACED',
          enabled: true,
          isRegex: false,
          caseSensitive: true,
          order: 1,
          wholeWord: true,
          sectionHref: 'chapter1.html#section2',
          cfi: 'epubcfi(/6/14!/4/2,/1:0,/1:4)',
        },
      ];
      const ctx = createMockContext(
        rules,
        '<html><body><p>test content</p></body></html>',
        'chapter1.html#section3',
      );
      const result = await proofreadTransformer.transform(ctx);

      expect(result).not.toContain('test content');
      expect(result).toContain('REPLACED');
    });

    test('should not process selection rules without sectionHref', async () => {
      const rules: ProofreadRule[] = [
        {
          id: '1',
          scope: 'selection',
          pattern: 'test',
          replacement: 'REPLACED',
          enabled: true,
          isRegex: false,
          caseSensitive: true,
          order: 1,
          wholeWord: true,
          cfi: 'epubcfi(/6/14!/4/2,/1:0,/1:4)',
          // No sectionHref
        },
      ];
      const ctx = createMockContext(
        rules,
        '<html><body><p>test content</p></body></html>',
        'chapter1.html',
      );
      const result = await proofreadTransformer.transform(ctx);

      // Selection rules without sectionHref should be skipped
      expect(result).toContain('test content');
    });

    test('should handle invalid CFI gracefully', async () => {
      const rules: ProofreadRule[] = [
        {
          id: '1',
          scope: 'selection',
          pattern: 'test',
          replacement: 'REPLACED',
          enabled: true,
          isRegex: false,
          caseSensitive: true,
          order: 1,
          wholeWord: true,
          sectionHref: 'chapter1.html',
          cfi: 'invalid-cfi',
        },
      ];
      const ctx = createMockContext(rules, '<p>test content</p>', 'chapter1.html');
      const result = await proofreadTransformer.transform(ctx);

      // Should not crash, content should remain unchanged
      expect(result).toBeDefined();
      expect(result).toContain('test');
    });
  });

  describe('case sensitivity (book scope)', () => {
    test('should be case-sensitive by default for book scope', async () => {
      const rules: ProofreadRule[] = [
        {
          id: '1',
          scope: 'book',
          pattern: 'hello',
          replacement: 'hi',
          enabled: true,
          isRegex: false,
          caseSensitive: true,
          order: 1,
          wholeWord: true,
        },
      ];
      const ctx = createMockContext(rules, '<p>Hello world hello there Hello</p>');
      const result = await proofreadTransformer.transform(ctx);

      // Only lowercase "hello" should match
      expect(result).toContain('Hello world hi there Hello');
      const helloCount = (result.match(/Hello/g) || []).length;
      const hiCount = (result.match(/\bhi\b/g) || []).length;
      expect(helloCount).toBe(2); // Two "Hello" remain
      expect(hiCount).toBe(1); // One "hello" replaced
    });

    test('should replace all case-sensitive matches in book scope', async () => {
      const rules: ProofreadRule[] = [
        {
          id: '1',
          scope: 'book',
          pattern: 'world',
          replacement: 'universe',
          enabled: true,
          isRegex: false,
          caseSensitive: true,
          order: 1,
          wholeWord: true,
        },
      ];
      const ctx = createMockContext(rules, '<p>world and world and World</p>');
      const result = await proofreadTransformer.transform(ctx);

      // Both lowercase "world" should match, "World" should not
      expect(result).toContain('universe and universe and World');
      const worldCount = (result.match(/World/g) || []).length;
      const universeCount = (result.match(/universe/g) || []).length;
      expect(worldCount).toBe(1); // One "World" remains
      expect(universeCount).toBe(2);
    });
  });

  describe('case sensitivity (library scope)', () => {
    test('should be case-sensitive by default for library scope', async () => {
      const rules: ProofreadRule[] = [
        {
          id: 'library-1',
          scope: 'library',
          pattern: 'book',
          replacement: 'tome',
          enabled: true,
          isRegex: false,
          caseSensitive: true,
          order: 1,
          wholeWord: true,
        },
      ];

      const ctx = createMockContext(rules, '<p>book and Book and BOOK</p>');
      const result = await proofreadTransformer.transform(ctx);

      // Only lowercase "book" should match
      expect(result).toContain('tome and Book and BOOK');
      const bookCount = (result.match(/Book|BOOK/g) || []).length;
      const tomeCount = (result.match(/tome/g) || []).length;
      expect(bookCount).toBe(2); // "Book" and "BOOK" remain
      expect(tomeCount).toBe(1);
    });

    test('should replace all case-sensitive matches across library scope', async () => {
      const rules: ProofreadRule[] = [
        {
          id: 'library-1',
          scope: 'library',
          pattern: 'test',
          replacement: 'exam',
          enabled: true,
          isRegex: false,
          caseSensitive: true,
          order: 1,
          wholeWord: true,
        },
      ];

      const ctx = createMockContext(rules, '<p>test and test and Test and TEST</p>');
      const result = await proofreadTransformer.transform(ctx);

      // Only lowercase "test" should match
      expect(result).toContain('exam and exam and Test and TEST');
      const testCount = (result.match(/Test|TEST/g) || []).length;
      const examCount = (result.match(/exam/g) || []).length;
      expect(testCount).toBe(2); // "Test" and "TEST" remain
      expect(examCount).toBe(2);
    });
  });

  describe('case sensitivity toggle (book scope)', () => {
    test('should replace case-sensitive when flag is true', async () => {
      const rules: ProofreadRule[] = [
        {
          id: '1',
          scope: 'book',
          pattern: 'test',
          replacement: 'exam',
          enabled: true,
          isRegex: false,
          caseSensitive: true,
          order: 1,
          wholeWord: true,
        },
      ];
      const ctx = createMockContext(rules, '<p>test Test TEST</p>');
      const result = await proofreadTransformer.transform(ctx);

      // Only lowercase "test" should be replaced
      expect(result).toContain('exam Test TEST');
    });

    test('should replace case-insensitive when flag is false', async () => {
      const rules: ProofreadRule[] = [
        {
          id: '1',
          scope: 'book',
          pattern: 'test',
          replacement: 'exam',
          enabled: true,
          isRegex: false,
          caseSensitive: false,
          order: 1,
          wholeWord: true,
        },
      ];
      const ctx = createMockContext(rules, '<p>test Test TEST</p>');
      const result = await proofreadTransformer.transform(ctx);

      // All variants should be replaced
      expect(result).toContain('exam exam exam');
    });

    test('should replace all occurrences case-insensitively with toggle', async () => {
      const rules: ProofreadRule[] = [
        {
          id: '1',
          scope: 'book',
          pattern: 'hello',
          replacement: 'hi',
          enabled: true,
          isRegex: false,
          caseSensitive: false,
          order: 1,
          wholeWord: true,
        },
      ];
      const ctx = createMockContext(rules, '<p>hello Hello HELLO</p>');
      const result = await proofreadTransformer.transform(ctx);

      // All should be replaced
      expect(result).toContain('hi hi hi');
      const hiCount = (result.match(/\bhi\b/gi) || []).length;
      expect(hiCount).toBe(3);
    });
  });

  describe('case sensitivity toggle (library scope)', () => {
    test('should be case-sensitive when flag is true in library scope', async () => {
      const rules: ProofreadRule[] = [
        {
          id: 'library-1',
          scope: 'library',
          pattern: 'world',
          replacement: 'universe',
          enabled: true,
          isRegex: false,
          caseSensitive: true,
          order: 1,
          wholeWord: true,
        },
      ];

      const ctx = createMockContext(rules, '<p>world World WORLD</p>');
      const result = await proofreadTransformer.transform(ctx);

      // Only lowercase "world" replaced
      expect(result).toContain('universe World WORLD');
    });

    test('should be case-insensitive when flag is false in library scope', async () => {
      const rules: ProofreadRule[] = [
        {
          id: 'library-1',
          scope: 'library',
          pattern: 'world',
          replacement: 'universe',
          enabled: true,
          isRegex: false,
          caseSensitive: false,
          order: 1,
          wholeWord: true,
        },
      ];

      const ctx = createMockContext(rules, '<p>world World WORLD</p>');
      const result = await proofreadTransformer.transform(ctx);

      // All should be replaced
      expect(result).toContain('universe universe universe');
      const universeCount = (result.match(/universe/gi) || []).length;
      expect(universeCount).toBe(3);
    });
  });

  describe('scope precedence', () => {
    test('selection should be processed first, then book, then library', async () => {
      const rules: ProofreadRule[] = [
        {
          id: 'library-1',
          scope: 'library',
          pattern: 'world',
          replacement: 'LIBRARY',
          enabled: true,
          isRegex: false,
          caseSensitive: true,
          order: 3,
          wholeWord: true,
        },
        {
          id: 'book-1',
          scope: 'book',
          pattern: 'world',
          replacement: 'BOOK',
          enabled: true,
          isRegex: false,
          caseSensitive: true,
          order: 2,
          wholeWord: true,
        },
      ];

      const ctx = createMockContext(rules, '<p>world world</p>');
      const result = await proofreadTransformer.transform(ctx);

      // Book-scope replacement should apply first due to scope ordering
      expect(result).toContain('BOOK BOOK');
      expect(result).not.toContain('LIBRARY');
    });

    test('should respect order within same scope', async () => {
      const rules: ProofreadRule[] = [
        {
          id: '2',
          scope: 'book',
          pattern: 'cat',
          replacement: 'dog',
          enabled: true,
          isRegex: false,
          caseSensitive: true,
          order: 2,
          wholeWord: true,
        },
        {
          id: '1',
          scope: 'book',
          pattern: 'The',
          replacement: 'A',
          enabled: true,
          isRegex: false,
          caseSensitive: true,
          order: 1,
          wholeWord: true,
        },
      ];
      const ctx = createMockContext(rules, '<p>The cat sat</p>');
      const result = await proofreadTransformer.transform(ctx);

      // First "The" -> "A" (order 1), then "cat" -> "dog" (order 2)
      expect(result).toContain('A dog sat');
    });
  });

  describe('rule ordering', () => {
    test('should apply rules in order (lower order numbers first)', async () => {
      const rules: ProofreadRule[] = [
        {
          id: '2',
          scope: 'book',
          pattern: 'cat',
          replacement: 'dog',
          enabled: true,
          isRegex: false,
          caseSensitive: true,
          order: 2,
          wholeWord: true,
        },
        {
          id: '1',
          scope: 'book',
          pattern: 'The',
          replacement: 'A',
          enabled: true,
          isRegex: false,
          caseSensitive: true,
          order: 1,
          wholeWord: true,
        },
      ];
      const ctx = createMockContext(rules, '<p>The cat sat</p>');
      const result = await proofreadTransformer.transform(ctx);

      expect(result).toContain('A dog sat');
    });

    test('should handle rules with same order', async () => {
      const rules: ProofreadRule[] = [
        {
          id: '1',
          scope: 'book',
          pattern: 'a',
          replacement: 'A',
          enabled: true,
          isRegex: false,
          caseSensitive: true,
          order: 1,
          wholeWord: true,
        },
        {
          id: '2',
          scope: 'book',
          pattern: 'b',
          replacement: 'B',
          enabled: true,
          isRegex: false,
          caseSensitive: true,
          order: 1,
          wholeWord: true,
        },
      ];
      const ctx = createMockContext(rules, '<p>a b c</p>');
      const result = await proofreadTransformer.transform(ctx);

      // Both should be applied
      expect(result).toContain('A B c');
    });
  });

  // Rules run on each other's output, so together they can multiply the text (#9542).
  describe('rules that grow the text', () => {
    const createRule = (order: number, pattern: string, replacement: string): ProofreadRule => ({
      id: `${order}`,
      scope: 'book',
      pattern,
      replacement,
      enabled: true,
      isRegex: false,
      caseSensitive: true,
      order,
      wholeWord: true,
    });
    const transformText = async (rules: ProofreadRule[], text: string) => {
      const result = await proofreadTransformer.transform(
        createMockContext(rules, `<p>${text}</p>`),
      );
      return new DOMParser().parseFromString(result, 'text/html').querySelector('p')!.textContent!;
    };

    test('skips the rule that grows the text too far, and still applies the next', async () => {
      const tenfold = Array(10).fill('a').join(' ');
      const rules = [1, 2, 3, 4, 5].map((order) => createRule(order, 'a', tenfold));
      const text = await transformText([...rules, createRule(6, 'end', 'END')], 'a end');

      // The first four make 10,000 of it. The fifth would make 100,000.
      expect(text.match(/a/g)).toHaveLength(10_000);
      expect(text.endsWith(' END')).toBe(true);
    });

    test('lets a long section grow in proportion', async () => {
      const long = 'x'.repeat(200_000);
      const replacement = 'y'.repeat(150_000);
      const text = await transformText([createRule(1, 'a', replacement)], `${long} a`);

      expect(text).toHaveLength(350_001);
    });

    test('measures a section after its selection rules', async () => {
      const selection: ProofreadRule = {
        ...createRule(1, 'test', 'x'.repeat(100_006)),
        scope: 'selection',
        cfi: 'epubcfi(/6/14!/4/2,/1:0,/1:4)',
      };
      const result = await proofreadTransformer.transform(
        createMockContext(
          [selection, createRule(2, 'end', 'THE END')],
          '<p>test end</p>',
          undefined,
          'epubcfi(/6/14)',
        ),
      );

      expect(result).toContain('xxx THE END</p>');
    });
  });

  describe('enabled/disabled rules', () => {
    test('should skip disabled rules', async () => {
      const rules: ProofreadRule[] = [
        {
          id: '1',
          scope: 'book',
          pattern: 'Hello',
          replacement: 'Hi',
          enabled: false,
          isRegex: false,
          caseSensitive: true,
          order: 1,
          wholeWord: true,
        },
      ];
      const ctx = createMockContext(rules, '<p>Hello world</p>');
      const result = await proofreadTransformer.transform(ctx);

      expect(result).toContain('Hello');
      expect(result).not.toContain('Hi');
    });

    test('should only apply enabled rules', async () => {
      const rules: ProofreadRule[] = [
        {
          id: '1',
          scope: 'book',
          pattern: 'Hello',
          replacement: 'Hi',
          enabled: false,
          isRegex: false,
          caseSensitive: true,
          order: 1,
          wholeWord: true,
        },
        {
          id: '2',
          scope: 'book',
          pattern: 'world',
          replacement: 'universe',
          enabled: true,
          isRegex: false,
          caseSensitive: true,
          order: 2,
          wholeWord: true,
        },
      ];
      const ctx = createMockContext(rules, '<p>Hello world</p>');
      const result = await proofreadTransformer.transform(ctx);

      expect(result).toContain('Hello');
      expect(result).toContain('universe');
    });
  });

  describe('error handling', () => {
    test('should handle invalid regex gracefully', async () => {
      const rules: ProofreadRule[] = [
        {
          id: '1',
          scope: 'book',
          pattern: '[invalid',
          replacement: 'fixed',
          enabled: true,
          isRegex: true,
          caseSensitive: true,
          order: 1,
          wholeWord: false,
        },
      ];
      const ctx = createMockContext(rules, '<p>Test content</p>');
      const result = await proofreadTransformer.transform(ctx);

      expect(result).toContain('Test content');
    });

    test('should continue processing other rules after invalid regex', async () => {
      const rules: ProofreadRule[] = [
        {
          id: '1',
          scope: 'book',
          pattern: '[invalid',
          replacement: 'fixed',
          enabled: true,
          isRegex: true,
          caseSensitive: true,
          order: 1,
          wholeWord: false,
        },
        {
          id: '2',
          scope: 'book',
          pattern: 'Test',
          replacement: 'PASSED',
          enabled: true,
          isRegex: false,
          caseSensitive: true,
          order: 2,
          wholeWord: true,
        },
      ];
      const ctx = createMockContext(rules, '<p>Test content</p>');
      const result = await proofreadTransformer.transform(ctx);

      expect(result).toContain('PASSED');
    });
  });

  describe('HTML preservation', () => {
    test('should preserve HTML structure', async () => {
      const rules: ProofreadRule[] = [
        {
          id: '1',
          scope: 'book',
          pattern: 'text',
          replacement: 'TEXT',
          enabled: true,
          isRegex: false,
          caseSensitive: true,
          order: 1,
          wholeWord: true,
        },
      ];
      const ctx = createMockContext(rules, '<p>Some text here</p><span>More text</span>');
      const result = await proofreadTransformer.transform(ctx);

      expect(result).toContain('<p>');
      expect(result).toContain('</p>');
      expect(result).toContain('<span>');
      expect(result).toContain('</span>');
      expect(result).toContain('TEXT');
    });

    test('should skip script and style tags', async () => {
      const rules: ProofreadRule[] = [
        {
          id: '1',
          scope: 'book',
          pattern: 'text',
          replacement: 'TEXT',
          enabled: true,
          isRegex: false,
          caseSensitive: true,
          order: 1,
          wholeWord: true,
        },
      ];
      const ctx = createMockContext(
        rules,
        '<p>Some text</p><script>var text = "test";</script><style>.text { color: red; }</style>',
      );
      const result = await proofreadTransformer.transform(ctx);

      // Text in <p> should be replaced
      expect(result).toContain('Some TEXT');
      // Text in <script> and <style> should remain unchanged
      expect(result).toContain('var text = "test"');
      expect(result).toContain('.text { color: red; }');
    });
  });

  describe('apostrophes', () => {
    const replace = async (over: Partial<ProofreadRule>, text: string) => {
      const rule: ProofreadRule = {
        id: '1',
        scope: 'book',
        pattern: '',
        replacement: '',
        enabled: true,
        isRegex: false,
        caseSensitive: true,
        order: 1,
        wholeWord: true,
        ...over,
      };
      const result = await proofreadTransformer.transform(
        createMockContext([rule], `<p>${text}</p>`, 'a.html', 'epubcfi(/6/14)'),
      );
      return new DOMParser().parseFromString(result, 'text/html').querySelector('p')?.textContent;
    };

    // Books print U+2019 where a keyboard types U+0027.
    test.each([
      ["isn't", 'is not', 'It isn’t so, isn’t it?', 'It is not so, is not it?'],
      ['isn’t', 'is not', "It isn't so.", 'It is not so.'],
      ["isn't", "ain't", "It isn’t, it isn't.", "It ain't, it ain't."],
      ["goin'", 'going', 'He was goin’ home.', 'He was going home.'],
      ["'tis", 'it is', 'And ’tis so.', 'And it is so.'],
      ["'90s", 'nineties', 'In the ’90s.', 'In the nineties.'],
      ["y'all'd", 'you would', 'If y’all’d go.', 'If you would go.'],
      ["l'été", 'summer', 'Dans l’été.', 'Dans summer.'],
    ])('replaces %s with %s in "%s"', async (pattern, replacement, text, expected) => {
      expect(await replace({ pattern, replacement }, text)).toBe(expected);
    });

    test('keeps whole words and case', async () => {
      const text = 'Isn’t it? It isn’ts.';
      expect(await replace({ pattern: "isn't", replacement: 'is not' }, text)).toBe(text);
    });

    test.each([
      ["o'", 'of', 'At five o’clock.'],
      ["l'a", 'la', 'Dans l’aéroport.'],
    ])('does not replace %s inside a longer word', async (pattern, replacement, text) => {
      expect(await replace({ pattern, replacement }, text)).toBe(text);
    });

    test.each(["'cause", '’cause'])('does not take an opening quote for %s', async (pattern) => {
      const text = 'The ‘cause’ of it.';
      expect(await replace({ pattern, replacement: 'because' }, text)).toBe(text);
    });

    test('matches a quote mark that is not part of a word as it is', async () => {
      expect(await replace({ pattern: '’', replacement: '”' }, "‘a’ 'b'")).toBe("‘a” 'b'");
      expect(await replace({ pattern: '’ he', replacement: '” he' }, "‘No.’ he, 'No.' he")).toBe(
        "‘No.” he, 'No.' he",
      );
      const rule = { pattern: '’ I don’t', replacement: '” I don’t' };
      expect(await replace(rule, "'No.' I don't, ‘No.’ I don't")).toBe(
        "'No.' I don't, ‘No.” I don’t",
      );
    });

    test('leaves the apostrophe of a regex as written', async () => {
      const rule = { pattern: "isn't", replacement: 'is not', isRegex: true };
      expect(await replace(rule, "It isn’t, it isn't.")).toBe('It isn’t, it is not.');
    });

    test('replaces the selected word, not a like one just before it', async () => {
      const rule: Partial<ProofreadRule> = {
        scope: 'selection',
        pattern: 'isn’t',
        replacement: 'is not',
        cfi: 'epubcfi(/6/14!/4/2,/1:10,/1:15)',
      };
      expect(await replace(rule, "It isn't, isn’t it?")).toBe("It isn't, is not it?");
    });
  });

  describe('unicode and special characters', () => {
    test('should handle unicode characters', async () => {
      const rules: ProofreadRule[] = [
        {
          id: '1',
          scope: 'book',
          pattern: 'café',
          replacement: 'cafe',
          enabled: true,
          isRegex: false,
          caseSensitive: true,
          order: 1,
          wholeWord: true,
        },
      ];
      const ctx = createMockContext(rules, '<p>café</p>');
      const result = await proofreadTransformer.transform(ctx);

      expect(result).toContain('cafe');
      expect(result).not.toContain('café');
    });

    test('should replace Unicode punctuation adjacent to letters', async () => {
      const rules: ProofreadRule[] = [
        {
          id: 'opening-quote',
          scope: 'book',
          pattern: '«',
          replacement: '',
          enabled: true,
          isRegex: false,
          caseSensitive: true,
          order: 1,
          wholeWord: true,
        },
        {
          id: 'closing-quote',
          scope: 'book',
          pattern: '»',
          replacement: '',
          enabled: true,
          isRegex: false,
          caseSensitive: true,
          order: 2,
          wholeWord: true,
        },
      ];
      const ctx = createMockContext(
        rules,
        '<section aria-labelledby="greeting"><h2 id="greeting" lang="ru" dir="auto">«Привет»</h2></section>',
      );
      const result = await proofreadTransformer.transform(ctx, {
        docType: 'application/xhtml+xml',
      });
      const doc = new DOMParser().parseFromString(result, 'application/xhtml+xml');
      const section = doc.querySelector('section');
      const heading = doc.querySelector('#greeting');

      expect(result).toContain('Привет');
      expect(result).not.toMatch(/[«»]/u);
      expect(section?.getAttribute('aria-labelledby')).toBe('greeting');
      expect(heading?.getAttribute('lang')).toBe('ru');
      expect(heading?.getAttribute('dir')).toBe('auto');
    });

    test('should replace punctuation adjacent to letters across scripts', async () => {
      const rules: ProofreadRule[] = [
        {
          id: 'punctuation-regex',
          scope: 'book',
          pattern: '[«»،「」]',
          replacement: '',
          enabled: true,
          isRegex: true,
          caseSensitive: true,
          order: 1,
          wholeWord: false,
        },
      ];
      const ctx = createMockContext(
        rules,
        '<p lang="ru">«Привет»</p><p lang="ar" dir="rtl">،مرحبا</p><p lang="zh">「你好」</p>',
      );
      const result = await proofreadTransformer.transform(ctx);
      const doc = new DOMParser().parseFromString(result, 'text/html');
      const arabic = doc.querySelector('[lang="ar"]');

      expect(result).toContain('Привет');
      expect(result).toContain('مرحبا');
      expect(result).toContain('你好');
      expect(result).not.toMatch(/[«»،「」]/u);
      expect(arabic?.getAttribute('dir')).toBe('rtl');
    });

    test('should replace adjacent Unicode punctuation in the TTS-only pipeline', async () => {
      const rules: ProofreadRule[] = [
        {
          id: 'tts-quotes',
          scope: 'book',
          pattern: '[«»]',
          replacement: '',
          enabled: true,
          isRegex: true,
          caseSensitive: true,
          order: 1,
          wholeWord: false,
          onlyForTTS: true,
        },
      ];
      const ctx = createMockContext(rules, '<speak xml:lang="ru">«Привет»</speak>');
      const result = await proofreadTransformer.transform(ctx, {
        docType: 'text/xml',
        onlyForTTS: true,
      });
      const doc = new DOMParser().parseFromString(result, 'text/xml');

      expect(result).toContain('Привет');
      expect(result).not.toMatch(/[«»]/u);
      expect(doc.documentElement.getAttribute('xml:lang')).toBe('ru');
    });

    test('should preserve Unicode word boundaries for matches containing letters', async () => {
      const rules: ProofreadRule[] = [
        {
          id: 'cyrillic-word',
          scope: 'book',
          pattern: 'Привет',
          replacement: 'Здравствуйте',
          enabled: true,
          isRegex: false,
          caseSensitive: true,
          order: 1,
          wholeWord: true,
        },
      ];
      const ctx = createMockContext(rules, '<p>СуперПривет Привет</p>');
      const result = await proofreadTransformer.transform(ctx);

      expect(result).toContain('СуперПривет Здравствуйте');
    });

    test.each([
      ['le', false, 'Ce modèle suit le plan.', 'Ce modèle suit X plan.'],
      ['a', false, 'Il y a déjà ça.', 'Il y X déjà ça.'],
      ['le suit', false, 'Ce modèle suit, il le suit.', 'Ce modèle suit, il X.'],
      // The accent can also be a character of its own.
      ['le', false, 'Ce mode\u0300le suit le plan.', 'Ce mode\u0300le suit X plan.'],
      ['cafe', false, 'Un cafe\u0301, un cafe.', 'Un cafe\u0301, un X.'],
      ['le', true, 'Ce modèle suit le plan.', 'Ce modèle suit X plan.'],
      ['[a-z]+', true, 'le modèle', 'X modèle'],
      // These are next to the word, not part of it.
      ['word', false, 'word¹ «word» ❤️word', 'X¹ «X» ❤️X'],
      ['AI', false, '用AI写', '用X写'],
      ['le.', false, 'Prends-le.Été', 'Prends-XÉté'],
      // A regex with a `\\b` of its own says where its words end.
      ['\\ble', true, 'Ce modèle', 'Ce modèX'],
    ])('knows accented letters where a word ends: %s (regex: %s) in "%s"', async (pattern, isRegex, text, expected) => {
      const rule: ProofreadRule = {
        id: '1',
        scope: 'book',
        pattern,
        replacement: 'X',
        enabled: true,
        isRegex,
        caseSensitive: true,
        order: 1,
        wholeWord: true,
      };
      const result = await proofreadTransformer.transform(
        createMockContext([rule], `<p>${text}</p>`),
      );

      expect(result).toContain(`>${expected}<`);
    });

    test('should preserve existing boundaries for non-punctuation marks and symbols', async () => {
      const rules: ProofreadRule[] = [
        {
          id: 'combining-mark',
          scope: 'book',
          pattern: '\u0301',
          replacement: '',
          enabled: true,
          isRegex: false,
          caseSensitive: true,
          order: 1,
          wholeWord: true,
        },
        {
          id: 'currency-symbol',
          scope: 'book',
          pattern: '€',
          replacement: '',
          enabled: true,
          isRegex: false,
          caseSensitive: true,
          order: 2,
          wholeWord: true,
        },
      ];
      const decomposed = 'e\u0301';
      const ctx = createMockContext(rules, `<p>${decomposed} A€B</p>`);
      const result = await proofreadTransformer.transform(ctx);

      expect(result).toContain(decomposed);
      expect(result).toContain('A€B');
    });

    test('should preserve word-like connector punctuation in mixed regex patterns', async () => {
      const rules: ProofreadRule[] = [
        {
          id: 'mixed-punctuation',
          scope: 'book',
          pattern: '[«_»]',
          replacement: '',
          enabled: true,
          isRegex: true,
          caseSensitive: true,
          order: 1,
          wholeWord: false,
        },
      ];
      const ctx = createMockContext(rules, '<p>«Привет» foo_bar</p>');
      const result = await proofreadTransformer.transform(ctx);

      expect(result).toContain('Привет foo_bar');
      expect(result).not.toMatch(/[«»]/u);
    });

    test('should handle special regex characters in simple mode', async () => {
      const rules: ProofreadRule[] = [
        {
          id: '1',
          scope: 'book',
          pattern: 'a.b',
          replacement: 'A.B',
          enabled: true,
          isRegex: false,
          caseSensitive: true,
          order: 1,
          wholeWord: true,
        },
      ];

      const ctx = createMockContext(rules, '<p>a.b and aXb</p>');
      const result = await proofreadTransformer.transform(ctx);

      expect(result).toContain('A.B');
      expect(result).toContain('aXb');
    });
  });

  describe('edge cases', () => {
    test('should handle empty pattern', async () => {
      const rules: ProofreadRule[] = [
        {
          id: '1',
          scope: 'book',
          pattern: '',
          replacement: 'X',
          enabled: true,
          isRegex: false,
          caseSensitive: true,
          order: 1,
          wholeWord: true,
        },
      ];
      const ctx = createMockContext(rules, '<p>test</p>');
      const result = await proofreadTransformer.transform(ctx);

      // empty pattern produces no changes (filtered out by .filter(r => r.pattern.trim()))
      expect(result).toBe(ctx.content);
    });

    test('should handle empty replacement', async () => {
      const rules: ProofreadRule[] = [
        {
          id: '1',
          scope: 'book',
          pattern: 'test',
          replacement: '',
          enabled: true,
          isRegex: false,
          caseSensitive: true,
          order: 1,
          wholeWord: true,
        },
      ];
      const ctx = createMockContext(rules, '<p>test content</p>');
      const result = await proofreadTransformer.transform(ctx);

      expect(result).not.toContain('test');
      expect(result).toContain('content');
    });

    test('should handle rules with undefined order', async () => {
      const rules: ProofreadRule[] = [
        {
          id: '1',
          scope: 'book',
          pattern: 'test',
          replacement: 'TEST',
          enabled: true,
          isRegex: false,
          caseSensitive: true,
          order: 0,
          wholeWord: true,
        },
      ];
      const ctx = createMockContext(rules, '<p>test</p>');
      const result = await proofreadTransformer.transform(ctx);

      expect(result).toContain('TEST');
    });

    test('should handle complex HTML with nested elements', async () => {
      const rules: ProofreadRule[] = [
        {
          id: '1',
          scope: 'book',
          pattern: 'text',
          replacement: 'TEXT',
          enabled: true,
          isRegex: false,
          caseSensitive: true,
          order: 1,
          wholeWord: true,
        },
      ];
      const ctx = createMockContext(
        rules,
        '<div><p>Some text</p><span>More text <strong>here</strong></span></div>',
      );
      const result = await proofreadTransformer.transform(ctx);

      expect(result).toContain('Some TEXT');
      expect(result).toContain('More TEXT');
      expect(result).toContain('<strong>');
      expect(result).toContain('</strong>');
    });
  });

  describe('validateReplacementRulePattern', () => {
    test('should validate simple string pattern', () => {
      const result = validateReplacementRulePattern('test', false);
      expect(result.valid).toBe(true);
    });

    test('should reject empty pattern', () => {
      const result = validateReplacementRulePattern('', false);
      expect(result.valid).toBe(false);
      expect(result.error).toContain('empty');
    });

    test('should validate valid regex pattern', () => {
      const result = validateReplacementRulePattern('\\d+', true);
      expect(result.valid).toBe(true);
    });

    test('should reject invalid regex pattern', () => {
      const result = validateReplacementRulePattern('[invalid', true);
      expect(result.valid).toBe(false);
      expect(result.error).toBeDefined();
    });
  });
});
