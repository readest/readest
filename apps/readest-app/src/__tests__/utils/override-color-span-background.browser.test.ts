import { describe, test, expect, afterEach } from 'vitest';

import { getStyles, ThemeCode } from '@/utils/style';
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

// A span's background is painted line by line, after the text of the line
// above. When the line height is smaller than the font's height, an opaque
// span background on one line covers the descenders of the line before it.
// Override Book Color painted the theme background on every span, so the
// tails of g, p and y were cut off at line spacing 1.0 (#8716).
const baseSettings = {
  ...DEFAULT_BOOK_FONT,
  ...DEFAULT_BOOK_LAYOUT,
  ...DEFAULT_BOOK_LANGUAGE,
  ...DEFAULT_BOOK_STYLE,
  ...DEFAULT_VIEW_CONFIG,
  ...DEFAULT_TTS_CONFIG,
  ...DEFAULT_TRANSLATOR_CONFIG,
  ...DEFAULT_ANNOTATOR_CONFIG,
  ...DEFAULT_SCREEN_CONFIG,
} as ViewSettings;

const BG = 'rgb(250, 248, 240)';
const TRANSPARENT = 'rgba(0, 0, 0, 0)';

const themeCode = {
  bg: '#faf8f0',
  fg: '#222222',
  primary: '#3366cc',
  isDarkMode: false,
  palette: {
    'base-100': '#faf8f0',
    'base-200': '#f0eee6',
    'base-300': '#e6e4dc',
    'base-content': '#222222',
    neutral: '#808080',
    'neutral-content': '#ffffff',
    primary: '#3366cc',
    secondary: '#6699cc',
    accent: '#33cc99',
  },
} as ThemeCode;

// The reporter's book wraps each paragraph in a span with an inline near-white
// background; the rest are the places a span can sit.
const BOOK_HTML = `
  <p id="p"><span id="book-span" style="color: rgb(26, 26, 26); background-color: #fdfdfd">A great many people</span></p>
  <div><span id="in-div">text</span></div>
  <h2><span id="in-heading">Heading</span></h2>
  <p><span><span id="nested">nested</span></span></p>
  <pre id="pre"><span id="in-pre" class="hljs-keyword">const</span> x = 1;</pre>
  <p><code class="dark-code"><span id="in-code">token</span></code></p>
  <p><a href="#n1"><span id="in-link">1</span></a></p>
  <table><tr><td><span id="in-cell">cell</span></td></tr></table>
`;

const BOOK_CSS = '.dark-code { background-color: #282c34; }';

const added: Element[] = [];

const render = (settings: Partial<ViewSettings>) => {
  for (const css of [BOOK_CSS, getStyles({ ...baseSettings, ...settings }, themeCode)]) {
    const style = document.createElement('style');
    style.textContent = css;
    document.head.appendChild(style);
    added.push(style);
  }
  const container = document.createElement('div');
  container.innerHTML = BOOK_HTML;
  document.body.appendChild(container);
  added.push(container);
};

const bg = (id: string) => getComputedStyle(document.getElementById(id)!).backgroundColor;

describe('Override Book Color leaves span backgrounds clear (#8716)', () => {
  afterEach(() => {
    for (const el of added.splice(0)) el.remove();
  });

  test('a span on a block the theme already fills paints no background', () => {
    render({ overrideColor: true });
    expect(bg('p')).toBe(BG);
    expect(bg('pre')).toBe(BG);
    expect(bg('book-span')).toBe(TRANSPARENT);
    expect(bg('in-div')).toBe(TRANSPARENT);
    expect(bg('in-heading')).toBe(TRANSPARENT);
    expect(bg('nested')).toBe(TRANSPARENT);
    expect(bg('in-pre')).toBe(TRANSPARENT);
    expect(bg('in-cell')).toBe(TRANSPARENT);
  });

  test('a span inside an element the override does not fill keeps the theme background', () => {
    render({ overrideColor: true });
    // code keeps the book's dark fill, so its spans still need the theme's
    expect(bg('in-code')).toBe(BG);
    expect(bg('in-link')).toBe(BG);
  });

  test('with Override Book Color off, the book background stays', () => {
    render({ overrideColor: false });
    expect(bg('book-span')).toBe('rgb(253, 253, 253)');
    expect(bg('in-div')).toBe(TRANSPARENT);
  });

  test('over a background texture every span stays clear', () => {
    render({ overrideColor: true, backgroundTextureId: 'paper' });
    expect(bg('book-span')).toBe(TRANSPARENT);
    expect(bg('in-code')).toBe(TRANSPARENT);
  });
});
