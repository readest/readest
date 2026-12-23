import { describe, test, expect, afterEach } from 'vitest';

import { getFootnoteStyles, getStyles, keepTextAlignment, ThemeCode } from '@/utils/style';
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

// Japanese books set in vertical-rl position lines with classes on <p> and
// wrap scenes in <div>. Override Book Layout flattened both (#9387).
const themeCode = {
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

const makeViewSettings = (overrides: Partial<ViewSettings>): ViewSettings =>
  ({
    ...DEFAULT_BOOK_FONT,
    ...DEFAULT_BOOK_LAYOUT,
    ...DEFAULT_BOOK_LANGUAGE,
    ...DEFAULT_BOOK_STYLE,
    ...DEFAULT_VIEW_CONFIG,
    ...DEFAULT_TTS_CONFIG,
    ...DEFAULT_TRANSLATOR_CONFIG,
    ...DEFAULT_ANNOTATOR_CONFIG,
    ...DEFAULT_SCREEN_CONFIG,
    overrideLayout: true,
    fullJustification: true,
    paragraphMargin: 0.5,
    lineHeight: 2,
    ...overrides,
  }) as ViewSettings;

// The font size is 16px, so 1em is 16px, the Paragraph Margin 8px and the
// Line Spacing 32px.
const VERTICAL: Partial<ViewSettings> = { vertical: true, writingMode: 'auto' };
const FORCED_VERTICAL: Partial<ViewSettings> = { vertical: true, writingMode: 'vertical-rl' };
const HORIZONTAL: Partial<ViewSettings> = { vertical: false, writingMode: 'auto' };

const iframes: HTMLIFrameElement[] = [];

const render = (
  bookCss: string,
  bodyHtml: string,
  settings: Partial<ViewSettings>,
  extraCss = '',
) => {
  const iframe = document.createElement('iframe');
  document.body.appendChild(iframe);
  iframes.push(iframe);
  const doc = iframe.contentDocument!;
  const bookStyle = doc.createElement('style');
  bookStyle.textContent = bookCss;
  doc.head.appendChild(bookStyle);
  doc.body.innerHTML = bodyHtml;
  keepTextAlignment(doc);
  const readerStyle = doc.createElement('style');
  readerStyle.textContent = getStyles(makeViewSettings(settings), themeCode) + extraCss;
  doc.head.appendChild(readerStyle);
  return (selector: string) =>
    iframe.contentWindow!.getComputedStyle(doc.querySelector<HTMLElement>(selector)!);
};

const BOOK_CSS = `
  html { writing-mode: vertical-rl; }
  .indent { text-indent: 3em; }
  .down { margin-top: 5em; }
  .up { margin-bottom: 3em; }
  .top { text-align: left; }
  .scene { margin: 0 4em; }
`;

afterEach(() => {
  while (iframes.length) iframes.pop()!.remove();
});

describe('a vertical book under Override Book Layout (#9387)', () => {
  test('keeps the indent, line position and top alignment its classes set', () => {
    const style = render(
      BOOK_CSS,
      `<p class="indent">字</p><p class="down">字</p><p class="up">字</p><p class="top">字</p>`,
      VERTICAL,
    );
    expect(style('.indent').textIndent).toBe('48px');
    expect(style('.down').marginTop).toBe('80px');
    expect(style('.up').marginBottom).toBe('48px');
    expect(style('.top').textAlign).toBe('left');
  });

  test('still applies the paragraph settings to plain paragraphs', () => {
    const style = render(
      `${BOOK_CSS} p { text-indent: 1em; margin: 1em 0; }`,
      `<p id="plain">字</p>`,
      { ...VERTICAL, textIndent: 2 },
    );
    expect(style('#plain').textIndent).toBe('32px');
    expect(style('#plain').marginTop).toBe('0px');
    expect(style('#plain').marginRight).toBe('8px');
    expect(style('#plain').lineHeight).toBe('32px');
  });

  test('puts the paragraph margin on a text div, not on a div that wraps blocks', () => {
    const style = render(
      BOOK_CSS,
      `<div class="scene"><p>字</p></div><div id="chapter"><div id="text">字</div></div>
       <div id="break">字<br/>字</div>
       <div id="gaiji">字<img class="gaiji" alt=""/></div>
       <div id="struck">字<s>字</s></div><div id="code">字<code>x</code></div>`,
      VERTICAL,
    );
    expect(style('.scene').marginRight).toBe('64px');
    expect(style('#chapter').marginRight).toBe('0px');
    expect(style('#text').marginRight).toBe('8px');
    expect(style('#break').marginRight).toBe('8px');
    expect(style('#gaiji').marginRight).toBe('8px');
    expect(style('#struck').marginRight).toBe('8px');
    expect(style('#code').marginRight).toBe('8px');
  });

  test('spaces lines with ruby like the lines beside them', () => {
    const ruby = '<ruby>漢<rp>(</rp><rt>かん</rt><rp>)</rp></ruby>';
    const style = render(
      BOOK_CSS,
      `<div id="plain">字</div><div id="ruby">字${ruby}</div>
       <blockquote id="quote">字${ruby}</blockquote>`,
      VERTICAL,
    );
    expect(style('#plain').lineHeight).toBe('32px');
    expect(style('#ruby').lineHeight).toBe('32px');
    expect(style('#ruby').marginRight).toBe('8px');
    expect(style('#quote').lineHeight).toBe('32px');
    expect(style('#quote').marginRight).toBe('8px');
  });

  test('leaves a footnote popup without the paragraph margin', () => {
    const style = render(BOOK_CSS, `<div id="note">字</div>`, VERTICAL, getFootnoteStyles());
    expect(style('#note').marginRight).toBe('0px');
  });
});

describe('other layouts under Override Book Layout are not changed by #9387', () => {
  const HORIZONTAL_CSS = `
    .p { margin: 1em 0; text-indent: 1em; }
    .box { margin: 4em 0; }
    body div { line-height: 3; text-indent: 1em; }
  `;

  test('a horizontal book read vertically does not turn its margins into insets', () => {
    const style = render(HORIZONTAL_CSS, `<p class="p">字</p>`, FORCED_VERTICAL);
    expect(style('.p').marginTop).toBe('0px');
    expect(style('.p').marginBottom).toBe('0px');
    expect(style('.p').textIndent).toBe('0px');
  });

  test('a horizontal div that wraps blocks keeps the paragraph margin', () => {
    const style = render(HORIZONTAL_CSS, `<div class="box"><p>text</p></div>`, HORIZONTAL);
    expect(style('.box').marginTop).toBe('8px');
  });

  test('a horizontal text div outranks "body div" with Override Book Layout off', () => {
    const style = render(HORIZONTAL_CSS, `<div id="text">text</div>`, {
      ...HORIZONTAL,
      overrideLayout: false,
    });
    expect(style('#text').lineHeight).toBe('32px');
    expect(style('#text').textIndent).toBe('0px');
  });
});
