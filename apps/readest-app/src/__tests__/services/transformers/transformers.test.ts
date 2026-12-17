import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ViewSettings } from '@/types/book';
import type { TransformContext } from '@/services/transformers/types';

// --- Mocks ---

vi.mock('@/utils/style', () => ({
  transformStylesheet: vi.fn(
    (_css: string, _vw: number, _vh: number, _vertical: boolean) => 'transformed-css',
  ),
}));

vi.mock('@/utils/simplecc', () => ({
  initSimpleCC: vi.fn(),
  runSimpleCC: vi.fn((text: string, _variant: string) => text),
}));

vi.mock('@/utils/lang', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/utils/lang')>();
  return {
    detectLanguage: vi.fn(() => 'en'),
    getLanguageInfo: vi.fn(() => ({ direction: 'ltr' })),
    isValidLang: vi.fn(() => true),
    normalizedLangCode: (lang?: string | null) => (lang ? lang.split('-')[0]!.toLowerCase() : ''),
    // These decide which language a section ends up tagged with, so stubbing them
    // would test the stub rather than the transformer.
    isCJKLang: original.isCJKLang,
    isCJKStr: original.isCJKStr,
    isSameLang: original.isSameLang,
  };
});

vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: {
    getState: vi.fn(() => ({ settings: { globalViewSettings: {} } })),
  },
}));

vi.mock('foliate-js/epubcfi.js', () => ({
  parse: vi.fn(),
  toRange: vi.fn(),
}));

// --- Helpers ---

function makeCtx(overrides: Partial<TransformContext> = {}): TransformContext {
  return {
    bookKey: 'test-book',
    viewSettings: {} as ViewSettings,
    userLocale: 'en',
    isFixedLayout: false,
    content: '',
    transformers: [],
    ...overrides,
  };
}

// Suppress console noise
const consoleSpy = {
  log: vi.spyOn(console, 'log').mockImplementation(() => {}),
  warn: vi.spyOn(console, 'warn').mockImplementation(() => {}),
  error: vi.spyOn(console, 'error').mockImplementation(() => {}),
};
void consoleSpy;

afterEach(() => {
  vi.restoreAllMocks();
});

// =============================================================================
// footnoteTransformer
// =============================================================================

describe('footnoteTransformer', () => {
  let footnoteTransformer: typeof import('@/services/transformers/footnote').footnoteTransformer;

  beforeEach(async () => {
    ({ footnoteTransformer } = await import('@/services/transformers/footnote'));
  });

  test('has the correct name', () => {
    expect(footnoteTransformer.name).toBe('footnote');
  });

  test('adds epubtype-footnote class to aside with epub:type="footnote"', async () => {
    const html = '<aside epub:type="footnote" id="fn1">Some note</aside>';
    const result = await footnoteTransformer.transform(makeCtx({ content: html }));
    expect(result).toContain('class="epubtype-footnote"');
    expect(result).toContain('epub:type="footnote"');
    expect(result).toContain('id="fn1"');
  });

  test('adds epubtype-footnote class to aside with epub:type="endnote"', async () => {
    const html = '<aside epub:type="endnote">End note</aside>';
    const result = await footnoteTransformer.transform(makeCtx({ content: html }));
    expect(result).toContain('class="epubtype-footnote"');
    expect(result).toContain('epub:type="endnote"');
  });

  test('adds epubtype-footnote class to aside with epub:type="note"', async () => {
    const html = '<aside epub:type="note">A note</aside>';
    const result = await footnoteTransformer.transform(makeCtx({ content: html }));
    expect(result).toContain('class="epubtype-footnote"');
  });

  test('adds epubtype-footnote class to aside with epub:type="rearnote"', async () => {
    const html = '<aside epub:type="rearnote">Rear note</aside>';
    const result = await footnoteTransformer.transform(makeCtx({ content: html }));
    expect(result).toContain('class="epubtype-footnote"');
    expect(result).toContain('epub:type="rearnote"');
  });

  test('handles multiple aside elements in one document', async () => {
    const html =
      '<aside epub:type="footnote" id="fn1">Note 1</aside>' +
      '<p>Text</p>' +
      '<aside epub:type="endnote" id="en1">Note 2</aside>';
    const result = await footnoteTransformer.transform(makeCtx({ content: html }));
    const matches = result.match(/class="epubtype-footnote"/g);
    expect(matches).toHaveLength(2);
  });

  test('does not modify aside without epub:type', async () => {
    const html = '<aside id="fn1">Normal aside</aside>';
    const result = await footnoteTransformer.transform(makeCtx({ content: html }));
    expect(result).toBe(html);
  });

  test('does not modify aside with non-matching epub:type', async () => {
    const html = '<aside epub:type="annotation">Not a footnote</aside>';
    const result = await footnoteTransformer.transform(makeCtx({ content: html }));
    expect(result).toBe(html);
  });

  test('is case-insensitive for the tag match', async () => {
    const html = '<ASIDE epub:type="footnote" id="fn1">Upper case</ASIDE>';
    const result = await footnoteTransformer.transform(makeCtx({ content: html }));
    expect(result).toContain('class="epubtype-footnote"');
  });

  test('handles single-quoted epub:type values', async () => {
    const html = "<aside epub:type='footnote' id='fn1'>Single quotes</aside>";
    const result = await footnoteTransformer.transform(makeCtx({ content: html }));
    expect(result).toContain('class="epubtype-footnote"');
  });

  test('returns empty string content unchanged', async () => {
    const result = await footnoteTransformer.transform(makeCtx({ content: '' }));
    expect(result).toBe('');
  });

  test('preserves content without aside elements', async () => {
    const html = '<p>Hello <strong>world</strong></p>';
    const result = await footnoteTransformer.transform(makeCtx({ content: html }));
    expect(result).toBe(html);
  });
});

// =============================================================================
// whitespaceTransformer
// =============================================================================

describe('whitespaceTransformer', () => {
  let whitespaceTransformer: typeof import('@/services/transformers/whitespace').whitespaceTransformer;

  beforeEach(async () => {
    ({ whitespaceTransformer } = await import('@/services/transformers/whitespace'));
  });

  test('has the correct name', () => {
    expect(whitespaceTransformer.name).toBe('whitespace');
  });

  describe('when overrideLayout is true', () => {
    const settings = { overrideLayout: true } as ViewSettings;

    test('replaces &nbsp; with a normal space', async () => {
      const html = 'hello&nbsp;world';
      const result = await whitespaceTransformer.transform(
        makeCtx({ content: html, viewSettings: settings }),
      );
      expect(result).toBe('hello world');
    });

    test('replaces multiple &nbsp; entities', async () => {
      const html = 'a&nbsp;b&nbsp;c';
      const result = await whitespaceTransformer.transform(
        makeCtx({ content: html, viewSettings: settings }),
      );
      expect(result).toBe('a b c');
    });

    test('does not replace &amp;nbsp; (escaped ampersand)', async () => {
      const html = 'hello&amp;nbsp;world';
      const result = await whitespaceTransformer.transform(
        makeCtx({ content: html, viewSettings: settings }),
      );
      expect(result).toBe('hello&amp;nbsp;world');
    });

    test('replaces U+00A0 non-breaking space with normal space', async () => {
      const html = 'hello\u00A0world';
      const result = await whitespaceTransformer.transform(
        makeCtx({ content: html, viewSettings: settings }),
      );
      expect(result).toBe('hello world');
    });

    test('collapses multiple consecutive spaces into one', async () => {
      const html = 'hello   world';
      const result = await whitespaceTransformer.transform(
        makeCtx({ content: html, viewSettings: settings }),
      );
      expect(result).toBe('hello world');
    });

    test('handles combined &nbsp; replacement and space collapsing', async () => {
      const html = 'hello&nbsp; &nbsp;world';
      const result = await whitespaceTransformer.transform(
        makeCtx({ content: html, viewSettings: settings }),
      );
      expect(result).toBe('hello world');
    });

    test('handles U+00A0 followed by regular spaces', async () => {
      const html = 'hello\u00A0  world';
      const result = await whitespaceTransformer.transform(
        makeCtx({ content: html, viewSettings: settings }),
      );
      expect(result).toBe('hello world');
    });

    test('preserves single spaces', async () => {
      const html = 'hello world';
      const result = await whitespaceTransformer.transform(
        makeCtx({ content: html, viewSettings: settings }),
      );
      expect(result).toBe('hello world');
    });

    test('returns empty string unchanged', async () => {
      const result = await whitespaceTransformer.transform(
        makeCtx({ content: '', viewSettings: settings }),
      );
      expect(result).toBe('');
    });

    test('preserves indentation inside <pre>', async () => {
      const html = '<pre><code>&lt;div&gt;\n    &lt;a/&gt;\n        &lt;b/&gt;\n</code></pre>';
      const result = await whitespaceTransformer.transform(
        makeCtx({ content: html, viewSettings: settings }),
      );
      expect(result).toBe(html);
    });

    test('preserves spaces inside inline <code>', async () => {
      const html = '<p>run <code>a    b</code> now</p>';
      const result = await whitespaceTransformer.transform(
        makeCtx({ content: html, viewSettings: settings }),
      );
      expect(result).toBe(html);
    });

    test('still collapses spaces outside <pre>', async () => {
      const html = '<p>hello   world</p><pre>  keep  me  </pre><p>a   b</p>';
      const result = await whitespaceTransformer.transform(
        makeCtx({ content: html, viewSettings: settings }),
      );
      expect(result).toBe('<p>hello world</p><pre>  keep  me  </pre><p>a b</p>');
    });

    test('preserves nbsp entities inside <pre>', async () => {
      const html = '<pre>a&nbsp;&nbsp;b</pre>';
      const result = await whitespaceTransformer.transform(
        makeCtx({ content: html, viewSettings: settings }),
      );
      expect(result).toBe(html);
    });

    test('handles <pre> with attributes and uppercase tags', async () => {
      const html = '<PRE class="x">a    b</PRE>';
      const result = await whitespaceTransformer.transform(
        makeCtx({ content: html, viewSettings: settings }),
      );
      expect(result).toBe(html);
    });

    test('collapses spaces in text between two <pre> blocks', async () => {
      const html = '<pre>a    b</pre>x   y<pre>c    d</pre>';
      const result = await whitespaceTransformer.transform(
        makeCtx({ content: html, viewSettings: settings }),
      );
      expect(result).toBe('<pre>a    b</pre>x y<pre>c    d</pre>');
    });
  });

  describe('when overrideLayout is false', () => {
    const settings = { overrideLayout: false } as ViewSettings;

    test('returns content unchanged with &nbsp;', async () => {
      const html = 'hello&nbsp;world';
      const result = await whitespaceTransformer.transform(
        makeCtx({ content: html, viewSettings: settings }),
      );
      expect(result).toBe('hello&nbsp;world');
    });

    test('returns content unchanged with U+00A0', async () => {
      const html = 'hello\u00A0world';
      const result = await whitespaceTransformer.transform(
        makeCtx({ content: html, viewSettings: settings }),
      );
      expect(result).toBe('hello\u00A0world');
    });

    test('returns content unchanged with multiple spaces', async () => {
      const html = 'hello   world';
      const result = await whitespaceTransformer.transform(
        makeCtx({ content: html, viewSettings: settings }),
      );
      expect(result).toBe('hello   world');
    });
  });

  describe('when overrideLayout is undefined', () => {
    test('returns content unchanged (falsy)', async () => {
      const html = 'hello&nbsp;world';
      const result = await whitespaceTransformer.transform(makeCtx({ content: html }));
      expect(result).toBe('hello&nbsp;world');
    });
  });
});

// =============================================================================
// punctuationTransformer
// =============================================================================

describe('punctuationTransformer', () => {
  let punctuationTransformer: typeof import('@/services/transformers/punctuation').punctuationTransformer;

  beforeEach(async () => {
    ({ punctuationTransformer } = await import('@/services/transformers/punctuation'));
  });

  test('has the correct name', () => {
    expect(punctuationTransformer.name).toBe('punctuation');
  });

  describe('when replaceQuotationMarks is false', () => {
    test('returns content unchanged', async () => {
      const html = '\u201C\u4F60\u597D\u201D'; // "你好"
      const result = await punctuationTransformer.transform(
        makeCtx({
          content: html,
          viewSettings: { replaceQuotationMarks: false } as ViewSettings,
        }),
      );
      expect(result).toBe(html);
    });
  });

  describe('when replaceQuotationMarks is true, no variant conversion', () => {
    const baseSettings = {
      replaceQuotationMarks: true,
      convertChineseVariant: 'none' as const,
      vertical: false,
    } as ViewSettings;

    test('returns content unchanged when no variant or vertical conversion needed', async () => {
      const html = '\u201C\u4F60\u597D\u201D';
      const result = await punctuationTransformer.transform(
        makeCtx({ content: html, viewSettings: baseSettings }),
      );
      expect(result).toBe(html);
    });
  });

  describe('Chinese variant quotation mark conversion (Hans to Hant)', () => {
    const settings = {
      replaceQuotationMarks: true,
      convertChineseVariant: 's2t' as const,
      vertical: false,
    } as ViewSettings;

    test('converts left double curly quote to left corner bracket', async () => {
      const result = await punctuationTransformer.transform(
        makeCtx({ content: '\u201C', viewSettings: settings }),
      );
      // "\u201C" -> "\u300C" (「)
      expect(result).toBe('\u300C');
    });

    test('converts right double curly quote to right corner bracket', async () => {
      const result = await punctuationTransformer.transform(
        makeCtx({ content: '\u201D', viewSettings: settings }),
      );
      // "\u201D" -> "\u300D" (」)
      expect(result).toBe('\u300D');
    });

    test('converts left single curly quote to left double corner bracket', async () => {
      const result = await punctuationTransformer.transform(
        makeCtx({ content: '\u2018', viewSettings: settings }),
      );
      // "\u2018" -> "\u300E" (『)
      expect(result).toBe('\u300E');
    });

    test('converts right single curly quote to right double corner bracket', async () => {
      const result = await punctuationTransformer.transform(
        makeCtx({ content: '\u2019', viewSettings: settings }),
      );
      // "\u2019" -> "\u300F" (』)
      expect(result).toBe('\u300F');
    });

    test('converts mixed quotation marks in a sentence', async () => {
      const html = '\u201C\u4F60\u597D\u201D\u4ED6\u8BF4\u2018\u518D\u89C1\u2019';
      const result = await punctuationTransformer.transform(
        makeCtx({ content: html, viewSettings: settings }),
      );
      expect(result).toContain('\u300C');
      expect(result).toContain('\u300D');
      expect(result).toContain('\u300E');
      expect(result).toContain('\u300F');
    });
  });

  describe('reverse punctuation transform with variant conversion', () => {
    const settings = {
      replaceQuotationMarks: true,
      convertChineseVariant: 's2t' as const,
      vertical: false,
    } as ViewSettings;

    test('reverses the conversion direction when reversePunctuationTransform is true', async () => {
      // With s2t and reverse=true, the shouldReverse flag flips, so the mapping
      // goes from Hant -> Hans instead of Hans -> Hant
      const result = await punctuationTransformer.transform(
        makeCtx({
          content: '\u300C\u300D',
          viewSettings: settings,
          reversePunctuationTransform: true,
        }),
      );
      // 「」 -> ""
      expect(result).toContain('\u201C');
      expect(result).toContain('\u201D');
    });
  });

  describe('vertical quotation mark conversion', () => {
    const settings = {
      replaceQuotationMarks: true,
      convertChineseVariant: 'none' as const,
      vertical: true,
    } as ViewSettings;

    test('converts left double curly quote to vertical form (Hans default)', async () => {
      const result = await punctuationTransformer.transform(
        makeCtx({ content: '\u201C', viewSettings: settings }),
      );
      // Hans vertical: "\u201C" -> "\uFE43" (﹃)
      expect(result).toBe('\uFE43');
    });

    test('converts right double curly quote to vertical form (Hans default)', async () => {
      const result = await punctuationTransformer.transform(
        makeCtx({ content: '\u201D', viewSettings: settings }),
      );
      // Hans vertical: "\u201D" -> "\uFE44" (﹄)
      expect(result).toBe('\uFE44');
    });

    test('converts left single curly quote to vertical form (Hans default)', async () => {
      const result = await punctuationTransformer.transform(
        makeCtx({ content: '\u2018', viewSettings: settings }),
      );
      // Hans vertical: "\u2018" -> "\uFE41" (﹁)
      expect(result).toBe('\uFE41');
    });

    test('converts right single curly quote to vertical form (Hans default)', async () => {
      const result = await punctuationTransformer.transform(
        makeCtx({ content: '\u2019', viewSettings: settings }),
      );
      // Hans vertical: "\u2019" -> "\uFE42" (﹂)
      expect(result).toBe('\uFE42');
    });

    test('uses Hant vertical map when primaryLanguage is zh-Hant', async () => {
      const result = await punctuationTransformer.transform(
        makeCtx({
          content: '\u201C',
          viewSettings: settings,
          primaryLanguage: 'zh-Hant',
        }),
      );
      // Hant vertical: "\u201C" -> "\uFE41" (﹁) — different from Hans
      expect(result).toBe('\uFE41');
    });

    test('uses Hant vertical map when primaryLanguage is zh-TW', async () => {
      const result = await punctuationTransformer.transform(
        makeCtx({
          content: '\u201C',
          viewSettings: settings,
          primaryLanguage: 'zh-TW',
        }),
      );
      expect(result).toBe('\uFE41');
    });

    test('uses Hant vertical map when userLocale is zh-TW', async () => {
      const result = await punctuationTransformer.transform(
        makeCtx({
          content: '\u201C',
          viewSettings: settings,
          userLocale: 'zh-TW',
        }),
      );
      expect(result).toBe('\uFE41');
    });

    test('uses Hant vertical map when userLocale is zh_TW', async () => {
      const result = await punctuationTransformer.transform(
        makeCtx({
          content: '\u201C',
          viewSettings: settings,
          userLocale: 'zh_TW',
        }),
      );
      expect(result).toBe('\uFE41');
    });

    test('reverses vertical conversion when reversePunctuationTransform is true', async () => {
      const result = await punctuationTransformer.transform(
        makeCtx({
          content: '\uFE43',
          viewSettings: settings,
          reversePunctuationTransform: true,
        }),
      );
      // Hans reverse vertical: "\uFE43" (﹃) -> "\u201C" (")
      expect(result).toBe('\u201C');
    });
  });

  // What a selection gives back must be what the book has (#8873): the page
  // shows the forward transform, and the annotator reverses it.
  describe('vertical conversion round trip', () => {
    const settings = {
      replaceQuotationMarks: true,
      convertChineseVariant: 'none' as const,
      vertical: true,
    } as ViewSettings;
    const roundTrip = async (content: string, userLocale: string) => {
      const shown = await punctuationTransformer.transform(
        makeCtx({ content, viewSettings: settings, userLocale }),
      );
      return punctuationTransformer.transform(
        makeCtx({
          content: shown,
          viewSettings: settings,
          userLocale,
          reversePunctuationTransform: true,
        }),
      );
    };

    for (const userLocale of ['en-US', 'zh-CN', 'zh-TW', 'zh_TW', 'zh-Hant', 'ja']) {
      for (const content of [
        '他說：「外『內』外」。',
        '「AI」',
        '『外「內」外』',
        '她答：“好‘的’好”。',
        '‘好“的”好’',
        '「引用」和“引用”',
      ]) {
        test(`gives back ${content} with the ${userLocale} locale`, async () => {
          expect(await roundTrip(content, userLocale)).toBe(content);
        });
      }
    }

    test('leaves corner brackets as they are', async () => {
      for (const userLocale of ['en-US', 'zh-TW']) {
        const result = await punctuationTransformer.transform(
          makeCtx({ content: '「外『內』外」', viewSettings: settings, userLocale }),
        );
        expect(result).toBe('「外『內』外」');
      }
    });
  });

  describe('combined variant and vertical conversion', () => {
    const settings = {
      replaceQuotationMarks: true,
      convertChineseVariant: 's2t' as const,
      vertical: true,
    } as ViewSettings;

    test('applies variant conversion first, then vertical conversion', async () => {
      // s2t converts "\u201C" -> "\u300C" (「), which the vertical map leaves alone
      const result = await punctuationTransformer.transform(
        makeCtx({ content: '\u201C', viewSettings: settings }),
      );
      expect(result).toBe('\u300C');
    });
  });

  test('returns empty string unchanged', async () => {
    const result = await punctuationTransformer.transform(
      makeCtx({
        content: '',
        viewSettings: { replaceQuotationMarks: true, vertical: true } as ViewSettings,
      }),
    );
    expect(result).toBe('');
  });
});

// =============================================================================
// styleTransformer
// =============================================================================

describe('styleTransformer', () => {
  let styleTransformer: typeof import('@/services/transformers/style').styleTransformer;
  let transformStylesheet: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    const styleMod = await import('@/utils/style');
    transformStylesheet = styleMod.transformStylesheet as ReturnType<typeof vi.fn>;
    transformStylesheet.mockClear();
    transformStylesheet.mockResolvedValue('transformed-css');
    ({ styleTransformer } = await import('@/services/transformers/style'));
  });

  test('has the correct name', () => {
    expect(styleTransformer.name).toBe('style');
  });

  test('returns content unchanged for fixed layout', async () => {
    const html = '<style>body { color: red; }</style>';
    const result = await styleTransformer.transform(
      makeCtx({ content: html, isFixedLayout: true }),
    );
    expect(result).toBe(html);
    expect(transformStylesheet).not.toHaveBeenCalled();
  });

  test('transforms style blocks for non-fixed layout', async () => {
    const html = '<html><head><style>body { color: red; }</style></head><body></body></html>';
    const result = await styleTransformer.transform(
      makeCtx({ content: html, width: 800, height: 600 }),
    );
    expect(transformStylesheet).toHaveBeenCalledWith('body { color: red; }', 800, 600, undefined);
    expect(result).toContain('<style>transformed-css</style>');
  });

  test('transforms multiple style blocks', async () => {
    transformStylesheet.mockResolvedValueOnce('css-1').mockResolvedValueOnce('css-2');
    const html =
      '<html><head>' +
      '<style>.a { margin: 0; }</style>' +
      '<style>.b { padding: 0; }</style>' +
      '</head><body></body></html>';
    const result = await styleTransformer.transform(
      makeCtx({ content: html, width: 1024, height: 768 }),
    );
    expect(transformStylesheet).toHaveBeenCalledTimes(2);
    expect(result).toContain('<style>css-1</style>');
    expect(result).toContain('<style>css-2</style>');
  });

  test('passes vertical setting to transformStylesheet', async () => {
    const html = '<style>div { writing-mode: vertical-rl; }</style>';
    const settings = { vertical: true } as ViewSettings;
    await styleTransformer.transform(
      makeCtx({ content: html, viewSettings: settings, width: 800, height: 600 }),
    );
    expect(transformStylesheet).toHaveBeenCalledWith(expect.any(String), 800, 600, true);
  });

  test('uses window dimensions when width/height not provided', async () => {
    const html = '<style>p { font-size: 16px; }</style>';
    await styleTransformer.transform(makeCtx({ content: html }));
    expect(transformStylesheet).toHaveBeenCalledWith(
      expect.any(String),
      window.innerWidth,
      window.innerHeight,
      undefined,
    );
  });

  test('returns content unchanged when no style blocks present', async () => {
    const html = '<html><head></head><body><p>Hello</p></body></html>';
    const result = await styleTransformer.transform(makeCtx({ content: html }));
    expect(result).toBe(html);
    expect(transformStylesheet).not.toHaveBeenCalled();
  });

  // A `<style media="print">` block should stay print-only: its rules must
  // never apply to the on-screen paginated rendering. Rewriting the tag
  // without its original attributes drops the `media` scoping and turns a
  // print-only rule (e.g. a `.noprint { display: none }` companion to a
  // `<body class="noprint">`) into a rule that also hides the page on screen
  // (readest/readest#6233).
  test('preserves the media attribute on a <style> block', async () => {
    const html =
      '<html><head>' +
      '<style type="text/css" media="print">.noprint { display: none }</style>' +
      '</head><body class="noprint"></body></html>';
    const result = await styleTransformer.transform(makeCtx({ content: html }));
    expect(result).toContain('<style type="text/css" media="print">transformed-css</style>');
    expect(result).not.toContain('<style>transformed-css</style>');
  });

  test('preserves attributes across multiple style blocks with different media', async () => {
    transformStylesheet.mockResolvedValueOnce('screen-css').mockResolvedValueOnce('print-css');
    const html =
      '<html><head>' +
      '<style>.a { margin: 0; }</style>' +
      '<style media="print">.b { display: none; }</style>' +
      '</head><body></body></html>';
    const result = await styleTransformer.transform(makeCtx({ content: html }));
    expect(result).toContain('<style>screen-css</style>');
    expect(result).toContain('<style media="print">print-css</style>');
  });

  test('returns empty string unchanged', async () => {
    const result = await styleTransformer.transform(makeCtx({ content: '' }));
    expect(result).toBe('');
    expect(transformStylesheet).not.toHaveBeenCalled();
  });
});

// =============================================================================
// sanitizerTransformer
// =============================================================================

describe('sanitizerTransformer', () => {
  let sanitizerTransformer: typeof import('@/services/transformers/sanitizer').sanitizerTransformer;

  beforeEach(async () => {
    ({ sanitizerTransformer } = await import('@/services/transformers/sanitizer'));
  });

  test('has the correct name', () => {
    expect(sanitizerTransformer.name).toBe('sanitizer');
  });

  test('returns content unchanged when allowScript is true', async () => {
    const html = '<html><body><script>alert("xss")</script><p>Hello</p></body></html>';
    const settings = { allowScript: true } as ViewSettings;
    const result = await sanitizerTransformer.transform(
      makeCtx({ content: html, viewSettings: settings }),
    );
    expect(result).toBe(html);
  });

  test('sanitizes content when allowScript is false', async () => {
    const html = '<html><head></head><body><script>alert("xss")</script><p>Hello</p></body></html>';
    const settings = { allowScript: false } as ViewSettings;
    const result = await sanitizerTransformer.transform(
      makeCtx({ content: html, viewSettings: settings }),
    );
    expect(result).not.toContain('<script>');
    expect(result).toContain('<p>Hello</p>');
  });

  test('sanitizes content when allowScript is undefined (falsy)', async () => {
    const html = '<html><head></head><body><script>alert("xss")</script><p>Safe</p></body></html>';
    const result = await sanitizerTransformer.transform(makeCtx({ content: html }));
    expect(result).not.toContain('<script>');
    expect(result).toContain('Safe');
  });

  test('preserves epub: attributes after sanitization', async () => {
    const html =
      '<html xmlns:epub="http://www.idpf.org/2007/ops"><head></head><body>' +
      '<aside epub:type="footnote">Note</aside></body></html>';
    const settings = { allowScript: false } as ViewSettings;
    const result = await sanitizerTransformer.transform(
      makeCtx({ content: html, viewSettings: settings }),
    );
    expect(result).toContain('epub:type');
  });

  test('preserves &nbsp; entities through sanitization', async () => {
    const html = '<html><head></head><body><p>hello&nbsp;world</p></body></html>';
    const settings = { allowScript: false } as ViewSettings;
    const result = await sanitizerTransformer.transform(
      makeCtx({ content: html, viewSettings: settings }),
    );
    expect(result).toContain('&nbsp;');
  });

  test('output starts with XML declaration and DOCTYPE', async () => {
    const html = '<html><head></head><body><p>test</p></body></html>';
    const settings = { allowScript: false } as ViewSettings;
    const result = await sanitizerTransformer.transform(
      makeCtx({ content: html, viewSettings: settings }),
    );
    expect(result).toMatch(/^<\?xml version="1\.0" encoding="utf-8"\?>/);
    expect(result).toContain('<!DOCTYPE html');
  });

  test('keeps inline SVG glyph references to the chapter, drops references to other documents', async () => {
    const html =
      '<html><head></head><body><svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">' +
      '<defs><path id="glyph" d="M1 1h8v8z"/></defs>' +
      '<use href="#glyph" x="10"/><use xlink:href="#glyph" x="30"/>' +
      '<use href="https://example.invalid/glyphs.svg#glyph" x="50"/>' +
      '<use href="#glyph" xlink:href="glyphs.svg#glyph" x="70"/>' +
      '</svg></body></html>';
    const result = await sanitizerTransformer.transform(makeCtx({ content: html }));
    const uses = [...new DOMParser().parseFromString(result, 'text/html').querySelectorAll('use')];
    expect(uses.map((use) => use.getAttribute('x'))).toEqual(['10', '30']);
    expect(uses[0]?.getAttribute('href')).toBe('#glyph');
    expect(uses[1]?.getAttributeNS('http://www.w3.org/1999/xlink', 'href')).toBe('#glyph');
  });

  test('shows an image object from the book as an image, not its fallback text', async () => {
    // SICP's figures: <object data="fig.svg" type="image/svg+xml">SVG</object>,
    // whose data the loader has replaced with a blob: URL.
    const html =
      '<html><head></head><body><figure>' +
      '<object style="width: 20.38ex; height: 20.46ex;" data="blob:http://localhost/fig1" type="image/svg+xml" onload="alert(1)">SVG</object>' +
      '<object data="data:image/png;base64,AAAA">PNG</object>' +
      '</figure></body></html>';
    const result = await sanitizerTransformer.transform(makeCtx({ content: html }));
    const doc = new DOMParser().parseFromString(result, 'text/html');
    const imgs = [...doc.querySelectorAll('img')];
    expect(imgs.map((img) => img.getAttribute('src'))).toEqual([
      'blob:http://localhost/fig1',
      'data:image/png;base64,AAAA',
    ]);
    expect(imgs[0]?.getAttribute('style')).toBe('width: 20.38ex; height: 20.46ex;');
    expect(imgs[0]?.hasAttribute('onload')).toBe(false);
    expect(doc.querySelector('object')).toBeNull();
    expect(doc.body.textContent?.trim()).toBe('');
  });

  test("keeps an image object's fallback text as the image's alt", async () => {
    // The alt shows where the fallback did when the image can't load, e.g. a
    // manifest item missing from the package (EPUB 2 conformance 13_5-BF-01).
    const html =
      '<html><head></head><body>' +
      '<object data="blob:http://localhost/missing" type="image/png">\n  <b>PASS</b>\n</object>' +
      '<object data="blob:http://localhost/fig" type="image/svg+xml"></object>' +
      '</body></html>';
    const result = await sanitizerTransformer.transform(makeCtx({ content: html }));
    const imgs = [...new DOMParser().parseFromString(result, 'text/html').querySelectorAll('img')];
    expect(imgs.map((img) => img.getAttribute('alt'))).toEqual(['PASS', null]);
  });

  test('keeps only the fallback of an object that is not an image from the book', async () => {
    const html =
      '<html><head></head><body>' +
      '<object data="blob:http://localhost/doc" type="text/html">HTML</object>' +
      '<object data="https://example.invalid/fig.svg" type="image/svg+xml">remote</object>' +
      '<object data="data:text/html,hi">text</object>' +
      '</body></html>';
    const result = await sanitizerTransformer.transform(makeCtx({ content: html }));
    const doc = new DOMParser().parseFromString(result, 'text/html');
    expect(doc.querySelector('object, img')).toBeNull();
    expect(doc.body.textContent?.trim()).toBe('HTMLremotetext');
  });

  const sanitize = async (text: string) => {
    const html = `<html><head></head><body><p>${text}</p></body></html>`;
    return sanitizerTransformer.transform(makeCtx({ content: html }));
  };

  test('converts RLM misused as half-space between Arabic letters to ZWNJ', async () => {
    // "mi-ravam" written with RLM (U+200F) instead of ZWNJ (U+200C)
    const result = await sanitize('می\u200Fروم');
    expect(result).toContain('می\u200Cروم');
    expect(result).not.toContain('\u200F');
  });

  test('converts a run of consecutive RLMs between Arabic letters, preserving length', async () => {
    const result = await sanitize('ا\u200F\u200Fب');
    expect(result).toContain('ا\u200C\u200Cب');
    expect(result).not.toContain('\u200F');
  });

  test('converts RLM after an Arabic letter with a diacritic', async () => {
    // letter + kasra (U+0650) + RLM + letter
    const result = await sanitize('بِ\u200Fب');
    expect(result).toContain('بِ\u200Cب');
  });

  test('leaves RLM between Arabic-script digits untouched', async () => {
    // RLM between digits is a live bidi hint that keeps the digit runs
    // separate; swapping it for ZWNJ would flip their visual order.
    const persianDigits = await sanitize('۱\u200F۲');
    expect(persianDigits).toContain('۱\u200F۲');
    const arabicDigits = await sanitize('١\u200F٢');
    expect(arabicDigits).toContain('١\u200F٢');
  });

  test('leaves RLM next to Latin text or at a text boundary untouched', async () => {
    const latin = await sanitize('abc\u200Fا');
    expect(latin).toContain('abc\u200Fا');
    const boundary = await sanitize('\u200Fاب');
    expect(boundary).toContain('\u200Fاب');
  });
});

// =============================================================================
// languageTransformer
// =============================================================================

describe('languageTransformer', () => {
  let languageTransformer: typeof import('@/services/transformers/language').languageTransformer;
  let isValidLang: ReturnType<typeof vi.fn>;
  let detectLanguage: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    const langMod = await import('@/utils/lang');
    isValidLang = langMod.isValidLang as ReturnType<typeof vi.fn>;
    detectLanguage = langMod.detectLanguage as ReturnType<typeof vi.fn>;
    isValidLang.mockClear();
    detectLanguage.mockClear();
    isValidLang.mockReturnValue(true);
    detectLanguage.mockReturnValue('en');
    ({ languageTransformer } = await import('@/services/transformers/language'));
  });

  test('has the correct name', () => {
    expect(languageTransformer.name).toBe('language');
  });

  test('does not modify html tag when language is valid and matches primary', async () => {
    isValidLang.mockReturnValue(true);
    const html = '<html lang="en" xml:lang="en"><head></head><body>Hello</body></html>';
    const result = await languageTransformer.transform(
      makeCtx({ content: html, primaryLanguage: 'en' }),
    );
    expect(result).toBe(html);
  });

  test('sets language when html tag has no lang attribute and isValidLang returns false', async () => {
    isValidLang.mockReturnValue(false);
    const html = '<html><head></head><body>Hello</body></html>';
    const result = await languageTransformer.transform(
      makeCtx({ content: html, primaryLanguage: 'en' }),
    );
    // When isValidLang(primaryLanguage) is false, detectLanguage is called, returning 'en'
    expect(result).toContain('lang="en"');
    expect(result).toContain('xml:lang="en"');
  });

  test('re-reads the content when a non-CJK lang is paired with a non-CJK primary', async () => {
    detectLanguage.mockReturnValue('zh');
    const html =
      '<html lang="en-US" xml:lang="en-US"><head></head><body><p>这是一段普通的中文正文。</p></body></html>';
    const result = await languageTransformer.transform(
      makeCtx({ content: html, primaryLanguage: 'en' }),
    );
    expect(result).toContain('lang="zh"');
    expect(result).not.toContain('en-US');
    expect(result).not.toContain('dir=');
  });

  // Books imported before the primary language was normalized kept the raw tag.
  test.each([
    'en-US',
    'EN',
    'eng',
  ])('treats a stored %s primary as the placeholder', async (primaryLanguage) => {
    detectLanguage.mockReturnValue('zh');
    const html = `<html lang="${primaryLanguage}"><head></head><body><p>这是一段普通的中文正文。</p></body></html>`;
    const result = await languageTransformer.transform(makeCtx({ content: html, primaryLanguage }));
    expect(result).toContain('lang="zh"');
  });

  test('detects the language of a CJK section only once', async () => {
    detectLanguage.mockReturnValue('zh');
    const html = '<html lang="en"><head></head><body><p>这是一段普通的中文正文。</p></body></html>';
    await languageTransformer.transform(makeCtx({ content: html, primaryLanguage: 'en' }));
    expect(detectLanguage).toHaveBeenCalledTimes(1);
  });

  test('keeps a primary language that is not the placeholder', async () => {
    detectLanguage.mockReturnValue('zh');
    const html =
      '<html lang="de-DE" xml:lang="de-DE"><head></head><body><p>这是一段普通的中文正文。</p></body></html>';
    const result = await languageTransformer.transform(
      makeCtx({ content: html, primaryLanguage: 'de' }),
    );
    expect(result).toBe(html);
    expect(detectLanguage).not.toHaveBeenCalled();
  });

  test('only reads the text that detection samples', async () => {
    detectLanguage.mockReturnValue('zh');
    const html = `<html lang="en"><head></head><body><p>${'An English sentence. '.repeat(100)}</p><p>中文</p></body></html>`;
    const result = await languageTransformer.transform(
      makeCtx({ content: html, primaryLanguage: 'en' }),
    );
    expect(result).toBe(html);
    expect(detectLanguage).not.toHaveBeenCalled();
  });

  test('leaves an English book with CJK fragments alone when the content is not CJK', async () => {
    detectLanguage.mockReturnValue('en');
    const html =
      '<html lang="en"><head></head><body><p>Mostly English with a 中文 word or two.</p></body></html>';
    const result = await languageTransformer.transform(
      makeCtx({ content: html, primaryLanguage: 'en' }),
    );
    expect(result).toBe(html);
    expect(detectLanguage).toHaveBeenCalled();
  });

  test('does not read the content when it carries no CJK characters', async () => {
    detectLanguage.mockReturnValue('zh');
    const html = '<html lang="en"><head></head><body><p>An English sentence.</p></body></html>';
    const result = await languageTransformer.transform(
      makeCtx({ content: html, primaryLanguage: 'en' }),
    );
    expect(result).toBe(html);
    expect(detectLanguage).not.toHaveBeenCalled();
  });

  test('leaves a book whose lang is already CJK alone', async () => {
    const html =
      '<html lang="zh-CN" xml:lang="zh-CN"><head></head><body><p>这是一段普通的中文正文。</p></body></html>';
    const result = await languageTransformer.transform(
      makeCtx({ content: html, primaryLanguage: 'zh' }),
    );
    expect(result).toBe(html);
    expect(detectLanguage).not.toHaveBeenCalled();
  });
});

// =============================================================================
// simpleccTransformer
// =============================================================================

describe('simpleccTransformer', () => {
  let simpleccTransformer: typeof import('@/services/transformers/simplecc').simpleccTransformer;

  beforeEach(async () => {
    ({ simpleccTransformer } = await import('@/services/transformers/simplecc'));
  });

  test('has the correct name', () => {
    expect(simpleccTransformer.name).toBe('simplecc');
  });

  test('returns content unchanged when convertChineseVariant is "none"', async () => {
    const html = '<html><body>Hello</body></html>';
    const settings = { convertChineseVariant: 'none' as const } as ViewSettings;
    const result = await simpleccTransformer.transform(
      makeCtx({ content: html, viewSettings: settings }),
    );
    expect(result).toBe(html);
  });

  test('returns content unchanged when convertChineseVariant is undefined', async () => {
    const html = '<html><body>Hello</body></html>';
    const result = await simpleccTransformer.transform(makeCtx({ content: html }));
    expect(result).toBe(html);
  });

  test('calls initSimpleCC and runSimpleCC when variant is set', async () => {
    const { initSimpleCC, runSimpleCC } = await import('@/utils/simplecc');
    const mockInit = initSimpleCC as ReturnType<typeof vi.fn>;
    const mockRun = runSimpleCC as ReturnType<typeof vi.fn>;
    mockInit.mockClear();
    mockRun.mockClear();
    mockRun.mockImplementation((text: string) => text.replace(/Hello/g, 'Converted'));

    const html = '<html><body><p>Hello</p></body></html>';
    const settings = { convertChineseVariant: 's2t' as const } as ViewSettings;
    const result = await simpleccTransformer.transform(
      makeCtx({ content: html, viewSettings: settings }),
    );
    expect(mockInit).toHaveBeenCalled();
    expect(mockRun).toHaveBeenCalled();
    expect(result).toContain('Converted');
  });
});

// =============================================================================
// nbspTransformer
// =============================================================================

describe('nbspTransformer', () => {
  let nbspTransformer: typeof import('@/services/transformers/nbsp').nbspTransformer;

  beforeEach(async () => {
    ({ nbspTransformer } = await import('@/services/transformers/nbsp'));
  });

  test('has the correct name', () => {
    expect(nbspTransformer.name).toBe('nbsp');
  });

  test('returns content unchanged for unsupported languages', async () => {
    const html = '<html><body><p>в доме</p></body></html>';
    const result = await nbspTransformer.transform(
      makeCtx({ content: html, primaryLanguage: 'en' }),
    );
    expect(result).toBe(html);
  });

  describe('for Russian books', () => {
    const NBSP = '\u00A0';

    test('glues a single-letter preposition to the next word', async () => {
      const html = '<html><body><p>книга в доме</p></body></html>';
      const result = await nbspTransformer.transform(
        makeCtx({ content: html, primaryLanguage: 'ru' }),
      );
      expect(result).toContain(`в${NBSP}доме`);
      expect(result).not.toContain('в доме');
    });

    test('glues a two-letter conjunction', async () => {
      const html = '<p>тепло но ветрено</p>';
      const result = await nbspTransformer.transform(
        makeCtx({ content: html, primaryLanguage: 'ru' }),
      );
      expect(result).toContain(`но${NBSP}ветрено`);
    });

    test('glues multi-letter function words from the list', async () => {
      const html = '<p>только если хотя дом</p>';
      const result = await nbspTransformer.transform(
        makeCtx({ content: html, primaryLanguage: 'ru-RU' }),
      );
      expect(result).toContain(`только${NBSP}если${NBSP}хотя${NBSP}дом`);
    });

    test('handles capitalized words at the start of a sentence', async () => {
      const html = '<p>Но что делать</p>';
      const result = await nbspTransformer.transform(
        makeCtx({ content: html, primaryLanguage: 'ru' }),
      );
      expect(result).toContain(`Но${NBSP}что${NBSP}делать`);
    });

    test('glues consecutive short words', async () => {
      const html = '<p>и в доме</p>';
      const result = await nbspTransformer.transform(
        makeCtx({ content: html, primaryLanguage: 'ru' }),
      );
      expect(result).toContain(`и${NBSP}в${NBSP}доме`);
    });

    test('glues a short preposition to a quoted Cyrillic word', async () => {
      for (const quotedWord of [
        '«двуручник»',
        '&laquo;двуручник&raquo;',
        '&#171;двуручник&#187;',
        '“двуручник”',
        '"двуручник"',
      ]) {
        const html = `<p>Он смотрел на ${quotedWord}.</p>`;
        const result = await nbspTransformer.transform(
          makeCtx({ content: html, primaryLanguage: 'ru' }),
        );
        expect(result).toContain(`на${NBSP}${quotedWord}`);
        expect(result.length).toBe(html.length);
      }
    });

    test('does not glue a quoted Latin word or a completed exclamation', async () => {
      const html = '<p>Он смотрел на «Google». Не! Потом он ушёл.</p>';
      const result = await nbspTransformer.transform(
        makeCtx({ content: html, primaryLanguage: 'ru' }),
      );
      expect(result).toContain('на «Google»');
      expect(result).toContain('Не! Потом');
    });

    test('does not split a longer word that begins with a short word', async () => {
      const html = '<p>в наказание</p>';
      const result = await nbspTransformer.transform(
        makeCtx({ content: html, primaryLanguage: 'ru' }),
      );
      expect(result).toContain(`в${NBSP}наказание`);
      // "на" inside "наказание" must stay intact (no NBSP injected mid-word)
      expect(result).not.toContain(`на${NBSP}`);
    });

    test('leaves text without short function words unchanged', async () => {
      const html = '<html><body><p>наш дом большой</p></body></html>';
      const result = await nbspTransformer.transform(
        makeCtx({ content: html, primaryLanguage: 'ru' }),
      );
      expect(result).toBe(html);
    });

    test('does not modify attribute values, only text nodes', async () => {
      const html = '<html><body><p title="это и то">в доме</p></body></html>';
      const result = await nbspTransformer.transform(
        makeCtx({ content: html, primaryLanguage: 'ru' }),
      );
      expect(result).toContain('title="это и то"');
      expect(result).toContain(`в${NBSP}доме`);
    });

    test('skips <style> and <script> content', async () => {
      const html = '<html><head><style>в доме</style></head><body><p>в доме</p></body></html>';
      const result = await nbspTransformer.transform(
        makeCtx({ content: html, primaryLanguage: 'ru' }),
      );
      // body text glued, style text left intact (regular space)
      expect(result).toContain('<style>в доме</style>');
      expect(result).toContain(`<p>в${NBSP}доме</p>`);
    });

    test('does not glue a preposition before a non-Cyrillic word', async () => {
      const html = '<p>читаю в Google</p>';
      const result = await nbspTransformer.transform(
        makeCtx({ content: html, primaryLanguage: 'ru' }),
      );
      expect(result).toContain('в Google');
      expect(result).not.toContain(`в${NBSP}Google`);
    });

    test('preserves total length so CFIs stay valid', async () => {
      const html = '<html><body><p>Он пришёл в дом и сел у окна около 5 часов.</p></body></html>';
      const result = await nbspTransformer.transform(
        makeCtx({ content: html, primaryLanguage: 'ru' }),
      );
      expect(result.length).toBe(html.length);
      // length is unchanged, but NBSPs were actually inserted
      expect(result).not.toBe(html);
    });

    test('keeps length stable with consecutive short words', async () => {
      const html = '<p>и в доме</p>';
      const result = await nbspTransformer.transform(
        makeCtx({ content: html, primaryLanguage: 'ru' }),
      );
      expect(result.length).toBe(html.length);
      expect(result).toContain(`и${NBSP}в${NBSP}доме`);
    });
  });
});

// =============================================================================
// availableTransformers (index)
// =============================================================================

describe('availableTransformers', () => {
  test('exports all expected transformers', async () => {
    const { availableTransformers } = await import('@/services/transformers/index');
    const names = availableTransformers.map((t) => t.name);
    expect(names).toContain('footnote');
    expect(names).toContain('whitespace');
    expect(names).toContain('punctuation');
    expect(names).toContain('style');
    expect(names).toContain('sanitizer');
    expect(names).toContain('language');
    expect(names).toContain('simplecc');
    expect(names).toContain('proofread');
    expect(names).toContain('nbsp');
  });

  test('each transformer has a name and transform function', async () => {
    const { availableTransformers } = await import('@/services/transformers/index');
    for (const transformer of availableTransformers) {
      expect(typeof transformer.name).toBe('string');
      expect(transformer.name.length).toBeGreaterThan(0);
      expect(typeof transformer.transform).toBe('function');
    }
  });
});
