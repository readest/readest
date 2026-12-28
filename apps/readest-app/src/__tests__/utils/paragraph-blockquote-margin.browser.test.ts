import { describe, test, expect, afterEach } from 'vitest';

import { applyMainTextMark, getStyles, ThemeCode } from '@/utils/style';
import { ViewSettings } from '@/types/book';
import {
  DEFAULT_BOOK_FONT,
  DEFAULT_BOOK_LAYOUT,
  DEFAULT_BOOK_LANGUAGE,
  DEFAULT_BOOK_STYLE,
  DEFAULT_VIEW_CONFIG,
  DEFAULT_TTS_CONFIG,
  DEFAULT_TRANSLATOR_CONFIG,
  DEFAULT_ANNOTATOR_CONFIG,
  DEFAULT_SCREEN_CONFIG,
} from '@/services/constants';

// Some Calibre (MOBI) conversions mark up every paragraph as an inline-only
// <blockquote> with an indenting class. Override Book Layout must give those
// the Paragraph Margin and drop the authored side margins, like a <p> (#6656).
function makeViewSettings(overrides: Partial<ViewSettings> = {}): ViewSettings {
  return {
    ...DEFAULT_BOOK_FONT,
    ...DEFAULT_BOOK_LAYOUT,
    ...DEFAULT_BOOK_LANGUAGE,
    ...DEFAULT_BOOK_STYLE,
    ...DEFAULT_VIEW_CONFIG,
    ...DEFAULT_TTS_CONFIG,
    ...DEFAULT_TRANSLATOR_CONFIG,
    ...DEFAULT_ANNOTATOR_CONFIG,
    ...DEFAULT_SCREEN_CONFIG,
    ...overrides,
  } as ViewSettings;
}

const themeCode: ThemeCode = {
  bg: '#ffffff',
  fg: '#000000',
  primary: '#3366cc',
  isDarkMode: false,
  palette: {
    'base-100': '#ffffff',
    'base-200': '#f0f0f0',
    'base-300': '#e0e0e0',
    'base-content': '#000000',
    neutral: '#808080',
    'neutral-content': '#ffffff',
    primary: '#3366cc',
    secondary: '#6699cc',
    accent: '#33cc99',
  },
} as ThemeCode;

const iframes: HTMLIFrameElement[] = [];

const renderSection = (bookCss: string, bodyHtml: string, settings: Partial<ViewSettings>) => {
  const iframe = document.createElement('iframe');
  document.body.appendChild(iframe);
  iframes.push(iframe);
  const doc = iframe.contentDocument!;
  const bookStyle = doc.createElement('style');
  bookStyle.textContent = bookCss;
  doc.head.appendChild(bookStyle);
  const readerStyle = doc.createElement('style');
  readerStyle.textContent = getStyles(makeViewSettings(settings), themeCode);
  doc.head.appendChild(readerStyle);
  doc.body.innerHTML = bodyHtml;
  applyMainTextMark(doc);
  return { doc, win: iframe.contentWindow! };
};

const CALIBRE_CSS = `
  .calibre9 { display: block; margin: 0 0 0 2em; text-align: justify; text-indent: 2em; }
  .quote { margin: 1em 3em; }
`;

afterEach(() => {
  while (iframes.length) iframes.pop()!.remove();
});

describe('paragraph-like blockquote margins (#6656)', () => {
  test('override applies the paragraph margin and drops side margins', () => {
    const { doc, win } = renderSection(
      CALIBRE_CSS,
      `<blockquote class="calibre9">He came <span>one late</span>, wet spring.</blockquote>`,
      { overrideLayout: true, paragraphMargin: 0.8, vertical: false },
    );
    const para = win.getComputedStyle(doc.querySelector('.calibre9')!);
    const fontSize = parseFloat(para.fontSize);
    expect(para.marginLeft).toBe('0px');
    expect(para.marginRight).toBe('0px');
    expect(parseFloat(para.marginTop)).toBeCloseTo(0.8 * fontSize, 1);
    expect(parseFloat(para.marginBottom)).toBeCloseTo(0.8 * fontSize, 1);
  });

  test('override keeps the indent of a real block quote', () => {
    const { doc, win } = renderSection(
      CALIBRE_CSS,
      `<blockquote class="quote"><p>Is time the wheel that turns?</p></blockquote>`,
      { overrideLayout: true, paragraphMargin: 0.8, vertical: false },
    );
    const quote = win.getComputedStyle(doc.querySelector('.quote')!);
    expect(parseFloat(quote.marginLeft)).toBeCloseTo(3 * parseFloat(quote.fontSize), 1);
  });

  test('keeps the book margins when override is off', () => {
    const { doc, win } = renderSection(
      CALIBRE_CSS,
      `<blockquote class="calibre9">He came one late, wet spring.</blockquote>`,
      { overrideLayout: false, paragraphMargin: 0.8, vertical: false },
    );
    const para = win.getComputedStyle(doc.querySelector('.calibre9')!);
    expect(parseFloat(para.marginLeft)).toBeCloseTo(2 * parseFloat(para.fontSize), 1);
    expect(para.marginTop).toBe('0px');
  });
});

// Others wrap each paragraph in a <blockquote> of its own (#9812).
describe('a chapter whose text is in blockquotes (#9812)', () => {
  const LINE = 'The mass of men lead lives of quiet desperation, and go to the grave so. ';
  const CSS = `
    .b { margin: 0 0 0 2em; }
    .quote { margin: 1em 3em; }
  `;
  const PAGE = `<blockquote class="b"><p>${LINE}</p></blockquote>`.repeat(10);
  const QUOTE = `<blockquote class="quote"><p>${LINE}</p></blockquote>`;
  const override = { overrideLayout: true, vertical: false };

  /** The side margins of the first `selector`, in em. */
  const sides = (html: string, selector: string, settings: Partial<ViewSettings> = override) => {
    const { doc, win } = renderSection(CSS, html, settings);
    const style = win.getComputedStyle(doc.querySelector(selector)!);
    const em = parseFloat(style.fontSize);
    return [style.marginLeft, style.marginRight].map((m) => Math.round(parseFloat(m) / em));
  };

  test('override drops the side margins its paragraphs share', () => {
    expect(sides(PAGE, '.b')).toEqual([0, 0]);
  });

  test('a quotation among them keeps its indent', () => {
    expect(sides(PAGE + QUOTE, '.quote')).toEqual([3, 3]);
    expect(sides(PAGE.replace(LINE, LINE + QUOTE), '.quote')).toEqual([3, 3]);
  });

  test('a long quotation keeps its indent in a chapter of plain paragraphs', () => {
    expect(sides(`<p>${LINE}</p>`.repeat(10) + QUOTE.repeat(9), '.quote')).toEqual([3, 3]);
  });

  test('a page with an epigraph keeps its indent', () => {
    expect(sides(QUOTE, '.quote')).toEqual([3, 3]);
  });

  test('the line breaks and tabs of the markup are not text', () => {
    const spaced = QUOTE.replace(LINE, LINE.repeat(6)).replaceAll('><', `>\n${'\t'.repeat(40)}<`);
    expect(sides(spaced, '.quote')).toEqual([3, 3]);
  });

  test('keeps the book margins when override is off, or in a vertical book', () => {
    expect(sides(PAGE, '.b', { overrideLayout: false })).toEqual([2, 0]);
    expect(sides(PAGE, '.b', { overrideLayout: true, vertical: true })).toEqual([2, 0]);
  });
});
