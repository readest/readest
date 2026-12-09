import { afterEach, describe, expect, test } from 'vitest';

import { getStyles, ThemeCode } from '@/utils/style';
import { ViewSettings } from '@/types/book';
import { createTranslationTargetNode } from '@/app/reader/hooks/useTextTranslation';
import {
  DEFAULT_ANNOTATOR_CONFIG,
  DEFAULT_BOOK_FONT,
  DEFAULT_BOOK_LANGUAGE,
  DEFAULT_BOOK_LAYOUT,
  DEFAULT_BOOK_STYLE,
  DEFAULT_SCREEN_CONFIG,
  DEFAULT_TRANSLATOR_CONFIG,
  DEFAULT_TTS_CONFIG,
  DEFAULT_VIEW_CONFIG,
} from '@/services/constants';

// Bilingual EPUBs exported by Immersive Translate put the translation inside
// the original paragraph (#8535). The markup and the theme rule below are
// copied from such an export; the grey theme colors the translation itself.
const IMMERSIVE_BOOK_CSS = `
[imt-state="dual"] .immersive-translate-target-translation-block-wrapper {
  margin: 8px 0 !important;
  display: inline-block;
}
[imt-state="dual"] .immersive-translate-target-translation-theme-grey-inner {
  color: #2f4f4f;
}`;

const immersiveParagraph = (theme = 'none') =>
  `<p id="p">In a 2009 address, President Obama issued this challenge:` +
  `<span class="notranslate immersive-translate-target-wrapper" data-immersive-translate-translation-element-mark="1" lang="zh-CN"><br />` +
  `<span class="notranslate immersive-translate-target-translation-theme-${theme} immersive-translate-target-translation-block-wrapper-theme-${theme} immersive-translate-target-translation-block-wrapper" data-immersive-translate-translation-element-mark="1">` +
  `<span id="inner" class="notranslate immersive-translate-target-inner immersive-translate-target-translation-theme-${theme}-inner" data-immersive-translate-translation-element-mark="1">在 2009 年的一次讲话中，奥巴马总统提出了这一挑战：</span>` +
  `</span></span></p>`;

const makeViewSettings = (overrides: Partial<ViewSettings> = {}): ViewSettings =>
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
    ...overrides,
  }) as ViewSettings;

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

const renderSection = (overrides: Partial<ViewSettings>, theme?: string) => {
  const iframe = document.createElement('iframe');
  iframe.style.width = '600px';
  document.body.appendChild(iframe);
  iframes.push(iframe);
  const doc = iframe.contentDocument!;
  doc.documentElement.setAttribute('imt-state', 'dual');
  const bookStyle = doc.createElement('style');
  bookStyle.textContent = IMMERSIVE_BOOK_CSS;
  doc.head.appendChild(bookStyle);
  const style = doc.createElement('style');
  style.textContent = getStyles(makeViewSettings(overrides), themeCode);
  doc.head.appendChild(style);
  doc.body.innerHTML = immersiveParagraph(theme);
  // Readest's own translation of the same paragraph, as useTextTranslation adds it.
  const own = createTranslationTargetNode({
    translatedText: 'Readest translation',
    lang: 'zh',
    targetBlockClassName: 'translation-target-block',
    hidden: false,
    widthLineBreak: false,
  });
  own.id = 'own';
  doc.body.appendChild(doc.importNode(own, true));
  const win = iframe.contentWindow!;
  const style$ = (id: string) => win.getComputedStyle(doc.getElementById(id)!);
  const wrapper = doc.querySelector('.immersive-translate-target-wrapper')!;
  return { doc, win, style$, wrapper: win.getComputedStyle(wrapper) };
};

afterEach(() => {
  while (iframes.length) iframes.pop()!.remove();
});

describe('translations embedded in a bilingual EPUB (#8535)', () => {
  test('look as the book made them by default', () => {
    const { style$, wrapper } = renderSection({}, 'grey');
    expect(style$('inner').color).toBe('rgb(47, 79, 79)');
    expect(style$('inner').opacity).toBe('1');
    expect(style$('inner').fontStyle).toBe('normal');
    expect(wrapper.display).not.toBe('none');
    expect(style$('own').opacity).toBe('1');
  });

  test('take the Translated Text font style, size, color and opacity', () => {
    const { style$ } = renderSection(
      {
        translationFontStyle: 'italic',
        translationFontSize: 0.85,
        translationColor: '#ff0000',
        translationOpacity: 0.5,
      },
      'grey',
    );
    const inner = style$('inner');
    expect(inner.color).toBe('rgb(255, 0, 0)');
    expect(inner.fontStyle).toBe('italic');
    expect(inner.opacity).toBe('0.5');
    expect(parseFloat(inner.fontSize)).toBeCloseTo(parseFloat(style$('p').fontSize) * 0.85, 1);
    // The original text around it keeps its own look.
    expect(style$('p').color).not.toBe('rgb(255, 0, 0)');
    expect(style$('p').opacity).toBe('1');
    expect(style$('p').fontStyle).toBe('normal');
  });

  test('opacity also dims Readest translations', () => {
    const { style$ } = renderSection({ translationOpacity: 0.3 });
    expect(style$('own').opacity).toBe('0.3');
  });

  test('are hidden with their line break, and Readest translations stay', () => {
    const shown = renderSection({});
    const hidden = renderSection({ hideEmbeddedTranslation: true });
    expect(hidden.wrapper.display).toBe('none');
    const height = (r: ReturnType<typeof renderSection>) =>
      r.doc.getElementById('p')!.getBoundingClientRect().height;
    const lineHeight = parseFloat(hidden.style$('p').lineHeight);
    expect(height(hidden)).toBeLessThan(height(shown));
    expect(height(hidden)).toBeCloseTo(lineHeight, 0);
    expect(hidden.style$('own').display).toBe('block');
  });
});
