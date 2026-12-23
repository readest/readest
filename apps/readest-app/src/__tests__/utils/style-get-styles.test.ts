import { describe, it, expect, vi } from 'vitest';

vi.mock('@/utils/misc', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    getOSPlatform: vi.fn(() => 'macos' as const),
  };
});

import {
  LINK_HIT_AREA_CLASS,
  getStyles,
  LINK_TOUCH_HOLD_CLASS,
  TEXT_SELECTED_CLASS,
  ThemeCode,
} from '@/utils/style';
import { getOSPlatform } from '@/utils/misc';
import { CustomFont } from '@/styles/fonts';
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

/** Build a full ViewSettings from all DEFAULT_* constants, with overrides. */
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

/** Build a ThemeCode for testing. */
function makeThemeCode(overrides: Partial<ThemeCode> = {}): ThemeCode {
  return {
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
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// getFontStyles branches
// ---------------------------------------------------------------------------
describe('oversized-block rules (via getStyles)', () => {
  it('does not force pre-wrap white-space onto MathML (#480)', () => {
    // MathML markup is usually pretty-printed; pre-wrap would turn the newlines
    // and indentation between <mi>/<mo> tokens into rendered line breaks and
    // spaces, breaking every inline formula onto its own line.
    const css = getStyles(makeViewSettings(), makeThemeCode());
    const preWrapSelectors = [...css.matchAll(/([^{}]+)\{[^}]*white-space:\s*pre-wrap/g)].map((m) =>
      m[1]!.trim(),
    );
    expect(preWrapSelectors.length).toBeGreaterThan(0);
    for (const selector of preWrapSelectors) {
      expect(selector).not.toMatch(/\bmath\b/);
    }
  });
});

describe('getFontStyles branches (via getStyles)', () => {
  const theme = makeThemeCode();

  it('uses --serif variable when defaultFont is "Serif"', () => {
    const vs = makeViewSettings({ defaultFont: 'Serif' });
    const css = getStyles(vs, theme);
    expect(css).toContain('font-family: var(--serif)');
  });

  it('uses --sans-serif variable when defaultFont is "Sans-serif"', () => {
    const vs = makeViewSettings({ defaultFont: 'Sans-serif' });
    const css = getStyles(vs, theme);
    expect(css).toContain('font-family: var(--sans-serif)');
  });

  it('adds !important when overrideFont is true', () => {
    const vs = makeViewSettings({ overrideFont: true, defaultFont: 'Serif' });
    const css = getStyles(vs, theme);
    expect(css).toContain('font-family: var(--serif) !important');
    // The body block should also have the font-family !important
    expect(css).toContain('font-family: revert !important');
  });

  it('does not add !important when overrideFont is false', () => {
    const vs = makeViewSettings({ overrideFont: false, defaultFont: 'Serif' });
    const css = getStyles(vs, theme);
    // The html rule should NOT have !important after the var
    expect(css).toMatch(/font-family: var\(--serif\)\s*[^!]/);
    // And body block should not have font-family at all
    expect(css).not.toContain('font-family: revert !important');
  });

  // Regression: the app default font used to be injected as a plain `html`
  // rule, tying on specificity with ebook CSS that also declares its font on
  // the html element (Pandoc-style EPUBs) and winning purely by injection
  // order — the book's embedded font silently never applied with "Override
  // Book Font" off. :where() drops the rule's specificity to zero so any book
  // declaration beats it.
  it('injects the default font at zero specificity via :where(html)', () => {
    const vs = makeViewSettings({ overrideFont: false, defaultFont: 'Serif' });
    const css = getStyles(vs, theme);
    expect(css).toContain(':where(html)');
    expect(css).toMatch(/:where\(html\)\s*\{\s*font-family: var\(--serif\)/);
  });

  // Linux fonts such as DejaVu Sans carry black-and-white glyphs for emoji like
  // 😭, and Chromium drew them in place of the color emoji font while 💀, which
  // DejaVu lacks, came out in color (#8690). Only Linux gets the rule.
  it('renders default-emoji characters with Unicode presentation on Linux only (#8690)', () => {
    const vs = makeViewSettings({ overrideFont: false, defaultFont: 'Serif' });
    try {
      vi.mocked(getOSPlatform).mockReturnValue('linux');
      const css = getStyles(vs, theme);
      expect(
        css.split('@layer emoji-presentation { * { font-variant-emoji: unicode !important; } }'),
      ).toHaveLength(2);
      expect(css.match(/font-variant-emoji/g)).toHaveLength(1);
      for (const platform of ['macos', 'windows', 'ios', 'android'] as const) {
        vi.mocked(getOSPlatform).mockReturnValue(platform);
        expect(getStyles(vs, theme)).not.toContain('font-variant-emoji');
      }
    } finally {
      vi.mocked(getOSPlatform).mockReturnValue('macos');
    }
  });

  // The monospace injection is zero-specificity too, so a book's own code font
  // wins when Override Book Font is off. With the toggle ON the rule has to
  // swap sides and outrank the book, which !important alone cannot do:
  // specificity still breaks ties between important author declarations.
  // The resolved cascade is asserted in code-font-override.browser.test.ts.
  it('swaps the monospace rule above the book only when overrideFont is on', () => {
    const off = getStyles(makeViewSettings({ overrideFont: false }), theme);
    expect(off).toMatch(/:where\(pre, code, kbd\)\s*\{\s*font-family: var\(--monospace\)\s*;/);

    const on = getStyles(makeViewSettings({ overrideFont: true }), theme);
    expect(on).toMatch(
      /html body :is\(pre, code, kbd\)\s*\{\s*font-family: var\(--monospace\) !important\s*;/,
    );
    expect(on).not.toContain(':where(pre, code, kbd)');
  });

  it('sets font-size according to defaultFontSize', () => {
    const vs = makeViewSettings({ defaultFontSize: 20 });
    const css = getStyles(vs, theme);
    // On macos, fontScale is 1, zoomLevel defaults to 100 so zoomScale is 1
    expect(css).toContain('font-size: 20px !important');
  });

  it('sets minimum font-size via --min-font-size', () => {
    const vs = makeViewSettings({ minimumFontSize: 10 });
    const css = getStyles(vs, theme);
    expect(css).toContain('--min-font-size: 10px');
  });

  it('sets font-weight', () => {
    const vs = makeViewSettings({ fontWeight: 700 });
    const css = getStyles(vs, theme);
    expect(css).toContain('--font-weight: 700');
    expect(css).toContain('font-weight: 700');
  });

  it('includes CJK font in serif font list when defaultCJKFont differs from serifFont', () => {
    const vs = makeViewSettings({
      serifFont: 'Bitter',
      defaultCJKFont: 'Source Han Serif CN',
    });
    const css = getStyles(vs, theme);
    expect(css).toContain('"Source Han Serif CN"');
  });

  it('does not duplicate CJK font in serif list when it equals serifFont', () => {
    const vs = makeViewSettings({
      serifFont: 'LXGW WenKai GB Screen',
      defaultCJKFont: 'LXGW WenKai GB Screen',
    });
    const css = getStyles(vs, theme);
    // The font should appear only once in the --serif declaration
    const match = css.match(/--serif:([^;]+);/);
    expect(match).not.toBeNull();
    const serifDecl = match![1]!;
    const occurrences = serifDecl.split('"LXGW WenKai GB Screen"').length - 1;
    expect(occurrences).toBe(1);
  });

  it('includes CJK font in sans-serif list when defaultCJKFont differs from sansSerifFont', () => {
    const vs = makeViewSettings({
      sansSerifFont: 'Roboto',
      defaultCJKFont: 'Noto Sans SC',
    });
    const css = getStyles(vs, theme);
    const match = css.match(/--sans-serif:([^;]+);/);
    expect(match).not.toBeNull();
    expect(match![1]).toContain('"Noto Sans SC"');
  });

  it('does not duplicate CJK font in sans-serif list when it equals sansSerifFont', () => {
    const vs = makeViewSettings({
      sansSerifFont: 'Noto Sans SC',
      defaultCJKFont: 'Noto Sans SC',
    });
    const css = getStyles(vs, theme);
    const match = css.match(/--sans-serif:([^;]+);/);
    expect(match).not.toBeNull();
    const sansDecl = match![1]!;
    const occurrences = sansDecl.split('"Noto Sans SC"').length - 1;
    expect(occurrences).toBe(1);
  });

  it('puts monospace font first in the monospace list', () => {
    const vs = makeViewSettings({ monospaceFont: 'Fira Code' });
    const css = getStyles(vs, theme);
    const match = css.match(/--monospace:\s*([^;]+);/);
    expect(match).not.toBeNull();
    expect(match![1]!.trimStart().startsWith('"Fira Code"')).toBe(true);
  });

  it('applies zoomLevel scaling to font size', () => {
    const vs = makeViewSettings({ defaultFontSize: 16, zoomLevel: 200 });
    const css = getStyles(vs, theme);
    // 16 * 1 (fontScale on macos) * (200/100) = 32
    expect(css).toContain('font-size: 32px !important');
  });

  it('includes font[size] rules for all sizes 1-7', () => {
    const vs = makeViewSettings({ defaultFontSize: 16, minimumFontSize: 8 });
    const css = getStyles(vs, theme);
    expect(css).toContain('font[size="1"]');
    expect(css).toContain('font[size="7"]');
  });
});

// ---------------------------------------------------------------------------
// getLayoutStyles branches
// ---------------------------------------------------------------------------
describe('getLayoutStyles branches (via getStyles)', () => {
  const theme = makeThemeCode();

  it('sets text-align to justify when fullJustification is true', () => {
    const vs = makeViewSettings({ fullJustification: true });
    const css = getStyles(vs, theme);
    expect(css).toContain('--default-text-align: justify');
  });

  it('sets text-align to start when fullJustification is false', () => {
    const vs = makeViewSettings({ fullJustification: false });
    const css = getStyles(vs, theme);
    expect(css).toContain('--default-text-align: start');
  });

  it('sets margin CSS variables from viewSettings', () => {
    const vs = makeViewSettings({
      marginTopPx: 50,
      marginRightPx: 30,
      marginBottomPx: 40,
      marginLeftPx: 20,
    });
    const css = getStyles(vs, theme);
    expect(css).toContain('--margin-top: 50px');
    expect(css).toContain('--margin-right: 30px');
    expect(css).toContain('--margin-bottom: 40px');
    expect(css).toContain('--margin-left: 20px');
  });

  it('sets hyphens to auto when hyphenation is true', () => {
    const vs = makeViewSettings({ hyphenation: true });
    const css = getStyles(vs, theme);
    expect(css).toContain('hyphens: auto');
    expect(css).toContain('-webkit-hyphens: auto');
  });

  it('sets hyphens to manual when hyphenation is false', () => {
    const vs = makeViewSettings({ hyphenation: false });
    const css = getStyles(vs, theme);
    expect(css).toContain('hyphens: manual');
    expect(css).toContain('-webkit-hyphens: manual');
  });

  it('adds !important to layout properties when overrideLayout is true', () => {
    const vs = makeViewSettings({ overrideLayout: true, lineHeight: 1.6 });
    const css = getStyles(vs, theme);
    expect(css).toContain('line-height: 1.6 !important');
  });

  it('does not add !important to layout properties when overrideLayout is false', () => {
    const vs = makeViewSettings({ overrideLayout: false, lineHeight: 1.6 });
    const css = getStyles(vs, theme);
    // Should have line-height: 1.6 without !important after it
    expect(css).toMatch(/line-height: 1\.6\s*[^!]/);
  });

  it('sets word-spacing and letter-spacing', () => {
    const vs = makeViewSettings({ wordSpacing: 2, letterSpacing: 1 });
    const css = getStyles(vs, theme);
    expect(css).toContain('word-spacing: 2px');
    expect(css).toContain('letter-spacing: 1px');
  });

  it('sets text-indent', () => {
    const vs = makeViewSettings({ textIndent: 2 });
    const css = getStyles(vs, theme);
    expect(css).toContain('text-indent: 2em');
  });

  it('sets paragraph margins vertically (margin-left/right) when vertical is true', () => {
    const vs = makeViewSettings({ vertical: true, paragraphMargin: 1.0 });
    const css = getStyles(vs, theme);
    expect(css).toContain('margin-left: 1em');
    expect(css).toContain('margin-right: 1em');
    expect(css).toContain('margin-top: unset');
    expect(css).toContain('margin-bottom: unset');
  });

  it('sets paragraph margins horizontally (margin-top/bottom) when vertical is false', () => {
    const vs = makeViewSettings({ vertical: false, paragraphMargin: 0.8 });
    const css = getStyles(vs, theme);
    expect(css).toContain('margin-top: 0.8em');
    expect(css).toContain('margin-bottom: 0.8em');
    expect(css).toContain('margin-left: unset');
    expect(css).toContain('margin-right: unset');
  });

  it('sets div margins with !important when vertical and overrideLayout are both true', () => {
    const vs = makeViewSettings({
      vertical: true,
      overrideLayout: true,
      paragraphMargin: 0.5,
    });
    const css = getStyles(vs, theme);
    expect(css).toContain('margin-left: 0.5em !important');
    expect(css).toContain('margin-right: 0.5em !important');
  });

  it('sets div margins with !important when vertical is false and overrideLayout is true', () => {
    const vs = makeViewSettings({
      vertical: false,
      overrideLayout: true,
      paragraphMargin: 0.5,
    });
    const css = getStyles(vs, theme);
    expect(css).toContain('margin-top: 0.5em !important');
    expect(css).toContain('margin-bottom: 0.5em !important');
  });

  it('does not set div margins when overrideLayout is false', () => {
    const vs = makeViewSettings({
      vertical: false,
      overrideLayout: false,
      paragraphMargin: 0.5,
    });
    const css = getStyles(vs, theme);
    // The div block should not have paragraph margin !important
    // (the template literals produce empty strings when conditions are false)
    expect(css).not.toMatch(/div\s*\{[^}]*margin-top:\s*0\.5em\s*!important/);
  });

  it('applies writing-mode when not auto', () => {
    const vs = makeViewSettings({ writingMode: 'vertical-rl' });
    const css = getStyles(vs, theme);
    expect(css).toContain('writing-mode: vertical-rl !important');
  });

  it('does not set writing-mode when it is auto', () => {
    const vs = makeViewSettings({ writingMode: 'auto' });
    const css = getStyles(vs, theme);
    expect(css).not.toContain('writing-mode: auto');
    expect(css).not.toContain('writing-mode: vertical');
    expect(css).not.toContain('writing-mode: horizontal');
  });

  it('applies justify override for aligned-left when justify and overrideLayout are true', () => {
    const vs = makeViewSettings({ fullJustification: true, overrideLayout: true });
    const css = getStyles(vs, theme);
    expect(css).toContain('text-align: justify !important');
  });

  it('applies initial override for aligned-justify when justify is false and overrideLayout is true', () => {
    const vs = makeViewSettings({ fullJustification: false, overrideLayout: true });
    const css = getStyles(vs, theme);
    expect(css).toContain('text-align: initial !important');
  });

  it('applies img.pi vertical transforms when vertical is true', () => {
    const vs = makeViewSettings({ vertical: true, lineHeight: 1.5 });
    const css = getStyles(vs, theme);
    expect(css).toContain('transform: rotate(90deg)');
    expect(css).toContain('transform-origin: center');
    expect(css).toContain('height: 2em');
    expect(css).toContain('width: 1.5em');
  });

  it('does not apply img.pi vertical transforms when vertical is false', () => {
    const vs = makeViewSettings({ vertical: false });
    const css = getStyles(vs, theme);
    expect(css).not.toContain('transform: rotate(90deg)');
  });

  it('sets img.has-text-siblings width when vertical', () => {
    const vs = makeViewSettings({ vertical: true });
    const css = getStyles(vs, theme);
    expect(css).toMatch(/img\.has-text-siblings\s*\{[^}]*width:\s*1em/);
  });

  it('sets img.has-text-siblings height when not vertical', () => {
    const vs = makeViewSettings({ vertical: false });
    const css = getStyles(vs, theme);
    expect(css).toMatch(/img\.has-text-siblings\s*\{[^}]*height:\s*1em/);
  });

  it('includes zoom: 1 when zoomLevel is 100 (passed as 1.0)', () => {
    const vs = makeViewSettings({ zoomLevel: 100 });
    const css = getStyles(vs, theme);
    // getStyles passes 1.0 as zoomLevel to getLayoutStyles
    expect(css).toContain('zoom: 1');
  });

  it('omits only paragraph-related layout rules when useBookLayout is true', () => {
    const vs = makeViewSettings({
      useBookLayout: true,
      lineHeight: 1.7,
      wordSpacing: 3,
      letterSpacing: 2,
      textIndent: 2,
      paragraphMargin: 1.25,
      fullJustification: true,
      hyphenation: true,
      marginTopPx: 50,
    });
    const css = getStyles(vs, theme);
    // paragraph-specific tokens driven by the Paragraph section must be absent
    expect(css).not.toContain('--default-text-align:');
    expect(css).not.toContain('line-height: 1.7');
    expect(css).not.toContain('word-spacing: 3px');
    expect(css).not.toContain('letter-spacing: 2px');
    expect(css).not.toContain('text-indent: 2em');
    expect(css).not.toContain('hyphens: auto');
    expect(css).not.toContain('-webkit-hyphens: auto');
    // the body line-height reset exists to make room for our paragraph rules;
    // with the book's layout in charge its `body { line-height }` must inherit
    expect(css).not.toContain('line-height: unset');
    // non-paragraph layout rules must still be emitted
    expect(css).toContain('@namespace epub');
    expect(css).toContain('--margin-top: 50px');
    expect(css).toContain('--margin-right:');
    expect(css).toContain('--margin-bottom:');
    expect(css).toContain('--margin-left:');
    // font/color/translation sections must still be present
    expect(css).toContain('--serif:');
    expect(css).toContain('--theme-bg-color');
    expect(css).toContain('.translation-source');
  });

  it('includes paragraph layout rules when useBookLayout is false', () => {
    const vs = makeViewSettings({
      useBookLayout: false,
      lineHeight: 1.7,
      wordSpacing: 3,
      letterSpacing: 2,
      textIndent: 2,
      fullJustification: true,
      hyphenation: true,
    });
    const css = getStyles(vs, theme);
    expect(css).toContain('--default-text-align: justify');
    expect(css).toContain('line-height: 1.7');
    expect(css).toContain('word-spacing: 3px');
    expect(css).toContain('letter-spacing: 2px');
    expect(css).toContain('text-indent: 2em');
    expect(css).toContain('hyphens: auto');
    expect(css).toContain('line-height: unset');
  });
});

// ---------------------------------------------------------------------------
// CJK widow/orphan lift under Use Book Layout
// ---------------------------------------------------------------------------
// The paragraph chunk lifts widows/orphans to 1 for CJK via `:lang(zh)…`, but
// Use Book Layout skips that chunk wholesale and takes the lift with it — a
// CJK book mislabeled `en` (#6672) then falls back to the UA default of 2 and
// the page-bottom gap returns. A zero-specificity root fallback ships in
// every mode: inert where the chunk is present, and scoped to `html:lang()`
// so book-declared values on html/body reach the paragraphs by inheritance
// instead of being stomped by a direct declaration (which beats any inherited
// value regardless of specificity).
describe('CJK widow/orphan lift (via getStyles)', () => {
  const theme = makeThemeCode();
  const whereRule = (css: string) =>
    css.match(/:where\(html:lang\(zh\), html:lang\(ja\), html:lang\(ko\)\)\s*\{([^}]*)\}/)?.[1] ??
    '';

  it('ships the zero-specificity fallback even when Use Book Layout skips the paragraph chunk', () => {
    const css = getStyles(makeViewSettings({ useBookLayout: true }), theme);
    // the chunk's own class-strength lift is gone…
    expect(css).not.toMatch(/(^|\n)\s*:lang\(zh\), :lang\(ja\), :lang\(ko\)\s*\{/);
    // …but the fallback itself survives at zero specificity, on the roots only
    const rule = whereRule(css);
    expect(rule).toContain('widows: 1');
    expect(rule).toContain('orphans: 1');
  });

  it('keeps the chunk lift and the zero-specificity fallback when Use Book Layout is off', () => {
    const css = getStyles(makeViewSettings({ useBookLayout: false }), theme);
    expect(css).toMatch(/(^|\n)\s*:lang\(zh\), :lang\(ja\), :lang\(ko\)\s*\{/);
    const rule = whereRule(css);
    expect(rule).toContain('widows: 1');
    expect(rule).toContain('orphans: 1');
  });
});

// ---------------------------------------------------------------------------
// getColorStyles branches
// ---------------------------------------------------------------------------
describe('getColorStyles branches (via getStyles)', () => {
  it('sets color-scheme to light when isDarkMode is false', () => {
    const vs = makeViewSettings();
    const theme = makeThemeCode({ isDarkMode: false });
    const css = getStyles(vs, theme);
    expect(css).toContain('color-scheme: light');
  });

  it('sets color-scheme to dark when isDarkMode is true', () => {
    const vs = makeViewSettings();
    const theme = makeThemeCode({ isDarkMode: true, bg: '#1a1a1a', fg: '#e0e0e0' });
    const css = getStyles(vs, theme);
    expect(css).toContain('color-scheme: dark');
  });

  it('sets theme CSS variables', () => {
    const vs = makeViewSettings();
    const theme = makeThemeCode({ bg: '#fafafa', fg: '#111111', primary: '#0055cc' });
    const css = getStyles(vs, theme);
    expect(css).toContain('--theme-bg-color: #fafafa');
    expect(css).toContain('--theme-fg-color: #111111');
    expect(css).toContain('--theme-primary-color: #0055cc');
  });

  it('forces background-color and color on elements when overrideColor is true', () => {
    const vs = makeViewSettings({ overrideColor: true });
    const theme = makeThemeCode({ bg: '#fff', fg: '#000' });
    const css = getStyles(vs, theme);
    expect(css).toContain('background-color: #fff !important');
    expect(css).toContain('color: #000 !important');
    expect(css).toContain('border-color: #000 !important');
  });

  // #7415: the resolved table colors are asserted in
  // override-color-tables.browser.test.ts; this only pins the rule's gating.
  const tableRule = (css: string) =>
    css.match(/table, colgroup, col, thead, tbody, tfoot, tr, th, td, caption \{([^}]*)\}/)?.[1] ??
    '';

  it('overrides table backgrounds only when overrideColor is on (#7415)', () => {
    const theme = makeThemeCode({ bg: '#fff', fg: '#000' });
    const on = tableRule(getStyles(makeViewSettings({ overrideColor: true }), theme));
    expect(on).toContain('background-color: #fff !important');
    expect(on).toContain('background-image: none !important');
    const off = tableRule(getStyles(makeViewSettings({ overrideColor: false }), theme));
    expect(off).not.toContain('!important');
  });

  it('does not force color overrides when overrideColor is false', () => {
    const vs = makeViewSettings({ overrideColor: false });
    const theme = makeThemeCode({ bg: '#fff', fg: '#000' });
    const css = getStyles(vs, theme);
    // Should not have !important color override on section/div/p etc
    expect(css).not.toMatch(/section,.*\{[^}]*color: #000 !important/);
  });

  it('applies invert filter on images when isDarkMode and invertImgColorInDark are true', () => {
    const vs = makeViewSettings({ invertImgColorInDark: true });
    const theme = makeThemeCode({ isDarkMode: true, bg: '#1a1a1a', fg: '#e0e0e0' });
    const css = getStyles(vs, theme);
    expect(css).toContain('filter: invert(100%)');
  });

  it('does not apply invert filter when isDarkMode is false', () => {
    const vs = makeViewSettings({ invertImgColorInDark: true });
    const theme = makeThemeCode({ isDarkMode: false });
    const css = getStyles(vs, theme);
    expect(css).not.toContain('filter: invert(100%)');
  });

  it('does not apply invert filter when invertImgColorInDark is false', () => {
    const vs = makeViewSettings({ invertImgColorInDark: false });
    const theme = makeThemeCode({ isDarkMode: true, bg: '#1a1a1a', fg: '#e0e0e0' });
    const css = getStyles(vs, theme);
    expect(css).not.toContain('filter: invert(100%)');
  });

  it('applies mix-blend-mode multiply on img when not dark and overrideColor is true', () => {
    const vs = makeViewSettings({ overrideColor: true });
    const theme = makeThemeCode({ isDarkMode: false });
    const css = getStyles(vs, theme);
    expect(css).toContain('mix-blend-mode: multiply');
  });

  it('does not apply mix-blend-mode multiply when overrideColor is false and not dark', () => {
    const vs = makeViewSettings({ overrideColor: false });
    const theme = makeThemeCode({ isDarkMode: false });
    const css = getStyles(vs, theme);
    // mix-blend-mode: multiply on img should not appear; there's one for hr.background-img and
    // has-text-siblings (which is always present), but not in the img block
    expect(css).not.toMatch(/^\s*img\s*\{[^}]*mix-blend-mode: multiply/m);
  });

  // #5250: with overrideColor also on, a second filter declaration in the same
  // img rule silently discarded invert(100%) (last declaration wins), and
  // mix-blend-mode: multiply erased images against dark page backgrounds
  // (multiply with black is always black).
  describe('invert image in dark mode combined with overrideColor (#5250)', () => {
    // Concatenate every plain `img { ... }` rule in document order: they all
    // share the same specificity, so this mirrors the cascade the browser
    // applies (last declaration wins).
    const getImgBlock = (css: string) => {
      const blocks = [...css.matchAll(/^\s*img\s*\{([^}]*)\}/gm)].map((m) => m[1]!);
      expect(blocks.length).toBeGreaterThan(0);
      return blocks.join('\n');
    };

    it('keeps invert(100%) as the only filter declaration when overrideColor is on', () => {
      const vs = makeViewSettings({ invertImgColorInDark: true, overrideColor: true });
      const theme = makeThemeCode({ isDarkMode: true, bg: '#000000', fg: '#e0e0e0' });
      const imgBlock = getImgBlock(getStyles(vs, theme));
      const filters = [...imgBlock.matchAll(/filter:[^;]*;/g)].map((m) => m[0]);
      expect(filters).toEqual(['filter: invert(100%);']);
    });

    it('does not multiply-blend inverted images into the dark background', () => {
      const vs = makeViewSettings({ invertImgColorInDark: true, overrideColor: true });
      const theme = makeThemeCode({ isDarkMode: true, bg: '#000000', fg: '#e0e0e0' });
      const imgBlock = getImgBlock(getStyles(vs, theme));
      expect(imgBlock).not.toContain('mix-blend-mode: multiply');
    });

    it('keeps the grayscale + multiply treatment when invert is off in dark mode', () => {
      const vs = makeViewSettings({ invertImgColorInDark: false, overrideColor: true });
      const theme = makeThemeCode({ isDarkMode: true, bg: '#1a1a1a', fg: '#e0e0e0' });
      const imgBlock = getImgBlock(getStyles(vs, theme));
      expect(imgBlock).toContain('filter: grayscale(100%) contrast(1.2) brightness(1.2);');
      expect(imgBlock).toContain('mix-blend-mode: multiply;');
    });

    it('keeps multiply in light mode when overrideColor is on regardless of invert', () => {
      const vs = makeViewSettings({ invertImgColorInDark: true, overrideColor: true });
      const theme = makeThemeCode({ isDarkMode: false });
      const imgBlock = getImgBlock(getStyles(vs, theme));
      expect(imgBlock).toContain('mix-blend-mode: multiply;');
      expect(imgBlock).not.toContain('filter: invert(100%)');
    });
  });

  it('sets bg-texture-id CSS variable', () => {
    const vs = makeViewSettings({ backgroundTextureId: 'paper' });
    const theme = makeThemeCode();
    const css = getStyles(vs, theme);
    expect(css).toContain('--bg-texture-id: paper');
  });

  it('sets bg-texture-id to none', () => {
    const vs = makeViewSettings({ backgroundTextureId: 'none' });
    const theme = makeThemeCode();
    const css = getStyles(vs, theme);
    expect(css).toContain('--bg-texture-id: none');
  });

  it('includes eink selection styles when isEink is true', () => {
    const vs = makeViewSettings({ isEink: true });
    const theme = makeThemeCode();
    const css = getStyles(vs, theme);
    expect(css).toContain('::selection');
    expect(css).toContain('::-moz-selection');
    expect(css).toContain('background: var(--theme-fg-color)');
  });

  it('does not include eink selection styles when isEink is false', () => {
    const vs = makeViewSettings({ isEink: false });
    const theme = makeThemeCode();
    const css = getStyles(vs, theme);
    expect(css).not.toContain('::selection');
    expect(css).not.toContain('::-moz-selection');
  });

  // Chromium's default selection paints near-black text, unreadable on a dark
  // page (#6503). A background-only rule keeps each element's own text color.
  it('gives dark mode a theme selection background without forcing a text color', () => {
    const vs = makeViewSettings({ isEink: false });
    const theme = makeThemeCode({ isDarkMode: true, bg: '#222222', fg: '#e0e0e0' });
    const css = getStyles(vs, theme);
    const rule = css.match(/::selection\s*{([^}]*)}/);
    expect(rule?.[1]).toContain('background: color-mix(in srgb, #3366cc 40%, transparent)');
    expect(rule?.[1]).not.toMatch(/(^|[\s;])color:/);
  });

  it('sets text-decoration to underline for links when isEink is true', () => {
    const vs = makeViewSettings({ isEink: true });
    const theme = makeThemeCode();
    const css = getStyles(vs, theme);
    expect(css).toContain('text-decoration: underline');
  });

  it('sets text-decoration to none for links when isEink is false', () => {
    const vs = makeViewSettings({ isEink: false });
    const theme = makeThemeCode();
    const css = getStyles(vs, theme);
    expect(css).toContain('text-decoration: none');
  });

  it('forces eink background on body when isEink is true', () => {
    const vs = makeViewSettings({ isEink: true });
    const theme = makeThemeCode({ bg: '#ffffff' });
    const css = getStyles(vs, theme);
    expect(css).toContain('background-color: #ffffff !important');
  });

  it('sets body.pbg background in dark mode', () => {
    const vs = makeViewSettings();
    const theme = makeThemeCode({ isDarkMode: true, bg: '#1a1a1a', fg: '#e0e0e0' });
    const css = getStyles(vs, theme);
    expect(css).toMatch(/body\.pbg\s*\{[^}]*background-color:\s*#1a1a1a\s*!important/);
  });

  it('does not set body.pbg background in light mode', () => {
    const vs = makeViewSettings();
    const theme = makeThemeCode({ isDarkMode: false });
    const css = getStyles(vs, theme);
    // body.pbg block should be empty or absent
    expect(css).not.toMatch(/body\.pbg\s*\{[^}]*background-color:[^}]*!important/);
  });

  it('overrides inline white backgrounds in dark mode when overrideColor is false', () => {
    const vs = makeViewSettings({ overrideColor: false });
    const theme = makeThemeCode({ isDarkMode: true, bg: '#1a1a1a', fg: '#e0e0e0' });
    const css = getStyles(vs, theme);
    expect(css).toContain('background-color: #1a1a1a !important');
    expect(css).toContain('background-color: #fff"]');
    expect(css).toContain('body.theme-dark');
  });

  it('keeps body.theme-dark transparent in dark mode so the host background texture is not occluded (#4446)', () => {
    const vs = makeViewSettings({ overrideColor: false, backgroundTextureId: 'leaves' });
    const theme = makeThemeCode({ isDarkMode: true, bg: '#1a1a1a', fg: '#e0e0e0' });
    const css = getStyles(vs, theme);
    expect(css).toMatch(/body\.theme-dark\s*\{\s*background-color: transparent !important;/);
    expect(css).not.toMatch(/body\.theme-dark\s*\{\s*background-color: #1a1a1a !important/);
    // #4392 inline light-callout overrides must keep forcing the theme bg
    expect(css).toContain('background-color: #fff"]');
    expect(css).toContain('background-color: #1a1a1a !important');
  });

  it('keeps body.theme-dark transparent even without a texture (docBackground is captured once per section load)', () => {
    const vs = makeViewSettings({ overrideColor: false, backgroundTextureId: 'none' });
    const theme = makeThemeCode({ isDarkMode: true, bg: '#1a1a1a', fg: '#e0e0e0' });
    const css = getStyles(vs, theme);
    expect(css).toMatch(/body\.theme-dark\s*\{\s*background-color: transparent !important;/);
  });

  it('does not add inline white background overrides in light mode', () => {
    const vs = makeViewSettings({ overrideColor: false });
    const theme = makeThemeCode({ isDarkMode: false });
    const css = getStyles(vs, theme);
    expect(css).not.toContain('background-color: #fff"]');
  });

  it('applies dark mode link color lightblue when overrideColor is false', () => {
    const vs = makeViewSettings({ overrideColor: false });
    const theme = makeThemeCode({ isDarkMode: true, bg: '#1a1a1a', fg: '#e0e0e0' });
    const css = getStyles(vs, theme);
    expect(css).toContain('color: lightblue');
  });

  it('applies primary color on links when overrideColor is true', () => {
    const vs = makeViewSettings({ overrideColor: true });
    const theme = makeThemeCode({
      isDarkMode: true,
      bg: '#1a1a1a',
      fg: '#e0e0e0',
      primary: '#ff6600',
    });
    const css = getStyles(vs, theme);
    expect(css).toContain('color: #ff6600 !important');
  });

  it('sets --override-text-color only with overrideColor in dark mode (#8697)', () => {
    const dark = makeThemeCode({
      isDarkMode: true,
      bg: '#1a1a1a',
      fg: '#e0e0e0',
      primary: '#ff6600',
    });
    const css = getStyles(makeViewSettings({ overrideColor: true }), dark);
    expect(css).toMatch(/html \{[^}]*--override-text-color: #e0e0e0;/);
    expect(css).toMatch(/a:any-link \{[^}]*--override-text-color: #ff6600;/);
    for (const [overrideColor, isDarkMode] of [
      [false, true],
      [true, false],
      [false, false],
    ]) {
      const theme = makeThemeCode({ ...dark, isDarkMode });
      expect(getStyles(makeViewSettings({ overrideColor }), theme)).not.toContain(
        '--override-text-color',
      );
    }
  });

  it('does not apply lightblue link color in light mode', () => {
    const vs = makeViewSettings({ overrideColor: false });
    const theme = makeThemeCode({ isDarkMode: false });
    const css = getStyles(vs, theme);
    expect(css).not.toContain('color: lightblue');
  });

  it('applies dark code styles when isDarkMode is true', () => {
    const vs = makeViewSettings();
    const theme = makeThemeCode({ isDarkMode: true, bg: '#1a1a1a', fg: '#e0e0e0' });
    const css = getStyles(vs, theme);
    expect(css).toContain('body.theme-dark code');
    expect(css).toContain('color: #e0e0e0cc');
    expect(css).toContain('color-mix(in srgb, #1a1a1a 90%, #000)');
  });

  it('applies dark blockquote background in dark mode', () => {
    const vs = makeViewSettings();
    const theme = makeThemeCode({ isDarkMode: true, bg: '#1a1a1a', fg: '#e0e0e0' });
    const css = getStyles(vs, theme);
    expect(css).toContain('color-mix(in srgb, #1a1a1a 80%, #000)');
  });

  it('applies dark table override when isDarkMode and overrideColor are both true', () => {
    const vs = makeViewSettings({ overrideColor: true });
    const theme = makeThemeCode({ isDarkMode: true, bg: '#1a1a1a', fg: '#e0e0e0' });
    const css = getStyles(vs, theme);
    // blockquote, table * rule should have background with color-mix
    expect(css).toMatch(
      /blockquote,\s*table\s*\*\s*\{[^}]*background:\s*color-mix\(in srgb,\s*#1a1a1a\s*80%,\s*#000\)/,
    );
  });

  it('does not tint table descendants in dark mode when overrideColor is false (#4419)', () => {
    const vs = makeViewSettings({ overrideColor: false });
    const theme = makeThemeCode({ isDarkMode: true, bg: '#1a1a1a', fg: '#e0e0e0' });
    const css = getStyles(vs, theme);
    // When the user has NOT enabled color override, the `blockquote, table *`
    // rule must not paint a tinted background on table descendants. Otherwise
    // plain tables — and the invisible spacer cells some books use for vertical
    // layout — render with a color different from the page background, and the
    // spacing between words appears to change in dark mode. Regression from
    // #4055; the #4028 zebra-row legibility case is now handled by the
    // light-background rewriters from #4392. See issue #4419.
    const match = css.match(/blockquote,\s*table\s*\*\s*\{([^}]*)\}/);
    expect(match).not.toBeNull();
    expect(match![1]).not.toContain('color-mix');
  });

  it('still tints blockquotes in dark mode when overrideColor is false', () => {
    const vs = makeViewSettings({ overrideColor: false });
    const theme = makeThemeCode({ isDarkMode: true, bg: '#1a1a1a', fg: '#e0e0e0' });
    const css = getStyles(vs, theme);
    // The standalone `blockquote` rule keeps its dark-mode tint regardless of
    // overrideColor — only the shared `table *` part is gated.
    expect(css).toMatch(
      /blockquote\s*\{[^}]*background:\s*color-mix\(in srgb,\s*#1a1a1a\s*80%,\s*#000\)/,
    );
  });

  it('keeps overriding text colors over a background texture, with transparent fills (#6712)', () => {
    const vs = makeViewSettings({ overrideColor: true, backgroundTextureId: 'leaves' });
    const theme = makeThemeCode({ isDarkMode: true, bg: '#1a1a1a', fg: '#e0e0e0' });
    const css = getStyles(vs, theme);
    const block = css.match(/section, aside, blockquote[^{]*\{([^}]*)\}/)![1]!;
    expect(block).toContain('background-color: transparent !important');
    expect(block).toContain('color: #e0e0e0 !important');
    expect(block).toContain('border-color: #e0e0e0 !important');
    expect(css).toMatch(/pre, span \{[^}]*background-color: transparent !important/);
  });

  it('makes svg/img backgrounds transparent when overrideColor is true', () => {
    const vs = makeViewSettings({ overrideColor: true });
    const theme = makeThemeCode();
    const css = getStyles(vs, theme);
    expect(css).toMatch(/svg,\s*img\s*\{[^}]*background-color:\s*transparent\s*!important/);
  });

  it('draws inline images as ink in the text color in dark mode (#7981)', () => {
    const vs = makeViewSettings();
    const theme = makeThemeCode({ isDarkMode: true, bg: '#1a1a1a', fg: '#e0e0e0' });
    const css = getStyles(vs, theme);
    expect(css).toContain('filter: url(#readest-dark-monochrome-e0e0e0);');
    expect(css).toContain('mix-blend-mode: normal');
  });

  it('keeps screen blending for inline images when inverting images in dark mode', () => {
    const vs = makeViewSettings({ invertImgColorInDark: true });
    const theme = makeThemeCode({ isDarkMode: true, bg: '#1a1a1a', fg: '#e0e0e0' });
    const css = getStyles(vs, theme);
    expect(css).not.toContain('readest-dark-monochrome');
    expect(css).toContain('mix-blend-mode: screen');
  });

  it('applies multiply blend mode for inline images in light mode', () => {
    const vs = makeViewSettings();
    const theme = makeThemeCode({ isDarkMode: false });
    const css = getStyles(vs, theme);
    expect(css).toContain('mix-blend-mode: multiply');
  });

  it('sets inline image parent background when overrideColor is true', () => {
    const vs = makeViewSettings({ overrideColor: true });
    const theme = makeThemeCode({ bg: '#fafafa' });
    const css = getStyles(vs, theme);
    expect(css).toMatch(
      /\*:has\(>\s*img\.has-text-siblings\):not\(body\)\s*\{[^}]*background-color:\s*#fafafa/,
    );
  });
});

// ---------------------------------------------------------------------------
// getTranslationStyles branches
// ---------------------------------------------------------------------------
describe('getTranslationStyles branches (via getStyles)', () => {
  const theme = makeThemeCode();

  it('adds margin to translation-target-block when showTranslateSource is true', () => {
    const vs = makeViewSettings({ showTranslateSource: true });
    const css = getStyles(vs, theme);
    expect(css).toContain('margin: 0.5em 0 !important');
  });

  it('does not add margin to translation-target-block when showTranslateSource is false', () => {
    const vs = makeViewSettings({ showTranslateSource: false });
    const css = getStyles(vs, theme);
    expect(css).not.toContain('margin: 0.5em 0 !important');
  });

  it('always includes translation-source and translation-target classes', () => {
    const vs = makeViewSettings({ showTranslateSource: false });
    const css = getStyles(vs, theme);
    expect(css).toContain('.translation-source');
    expect(css).toContain('.translation-target');
    expect(css).toContain('.translation-target.hidden');
    expect(css).toContain('.translation-target-block');
    expect(css).toContain('.translation-target-toc');
  });
});

// ---------------------------------------------------------------------------
// Translated text style (font, style, size, color)
// ---------------------------------------------------------------------------
describe('translated text style (via getStyles)', () => {
  const theme = makeThemeCode();
  const block = (css: string) => css.match(/\.translation-target-block\s*\{([^}]*)\}/)?.[1] ?? '';

  it('leaves the translation looking like the book by default', () => {
    const rules = block(getStyles(makeViewSettings(), theme));
    expect(rules).not.toMatch(/font-size|color|font-family|font-style|font-weight/);
  });

  it('applies a configured font, style, size and color', () => {
    const rules = block(
      getStyles(
        makeViewSettings({
          translationFont: 'serif',
          translationFontStyle: 'bold-italic',
          translationFontSize: 0.85,
          translationColor: '#ff0000',
        }),
        theme,
      ),
    );
    expect(rules).toMatch(/font-family:\s*var\(--serif\)\s*!important/);
    expect(rules).toMatch(/font-style:\s*italic\s*!important/);
    expect(rules).toMatch(/font-weight:\s*bold\s*!important/);
    expect(rules).toMatch(/font-size:\s*0\.85em\s*!important/);
    expect(rules).toMatch(/color:\s*#ff0000\s*!important/);
  });

  it('applies italic without bold, and bold without italic', () => {
    const italic = block(getStyles(makeViewSettings({ translationFontStyle: 'italic' }), theme));
    expect(italic).toMatch(/font-style:\s*italic/);
    expect(italic).not.toMatch(/font-weight/);
    const bold = block(getStyles(makeViewSettings({ translationFontStyle: 'bold' }), theme));
    expect(bold).toMatch(/font-weight:\s*bold/);
    expect(bold).not.toMatch(/font-style/);
  });

  it('does not style translated TOC entries', () => {
    const css = getStyles(makeViewSettings({ translationColor: '#ff0000' }), theme);
    const toc = css.match(/\.translation-target-toc\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(toc).not.toContain('#ff0000');
  });
});

// ---------------------------------------------------------------------------
// getRubyStyles branches (Word Lens gloss <rt> size + color)
// ---------------------------------------------------------------------------
describe('getRubyStyles branches (via getStyles)', () => {
  const theme = makeThemeCode();
  const rubyBlock = (css: string) => css.match(/ruby\.wl-gloss\s*\{([^}]*)\}/)?.[1] ?? '';
  const rtBlock = (css: string) => css.match(/ruby\.wl-gloss\s*>\s*rt\s*\{([^}]*)\}/)?.[1] ?? '';

  it('keeps glossed words unbroken and centered under their hint (#7880)', () => {
    const block = rubyBlock(getStyles(makeViewSettings(), theme));
    expect(block).toMatch(/white-space:\s*nowrap/);
    expect(block).toMatch(/ruby-align:\s*center/);
  });

  it('defaults the gloss to 0.5em and muted (opacity 0.7, no color override)', () => {
    const block = rtBlock(getStyles(makeViewSettings(), theme));
    expect(block).toMatch(/font-size:\s*0\.5em/);
    expect(block).toMatch(/opacity:\s*0\.7/);
    expect(block).not.toContain('color:');
  });

  it('applies a configured gloss font size', () => {
    const block = rtBlock(getStyles(makeViewSettings({ wordLensGlossFontSize: 0.8 }), theme));
    expect(block).toMatch(/font-size:\s*0\.8em/);
  });

  it('applies a configured gloss color at full opacity', () => {
    const block = rtBlock(getStyles(makeViewSettings({ wordLensGlossColor: '#ff0000' }), theme));
    expect(block).toMatch(/color:\s*#ff0000/);
    expect(block).toMatch(/opacity:\s*1\b/);
  });
});

// ---------------------------------------------------------------------------
// getStyles integration: userStylesheet appended
// ---------------------------------------------------------------------------
describe('getStyles integration', () => {
  const theme = makeThemeCode();

  it('appends userStylesheet content at the end', () => {
    const customCSS = 'body { color: red !important; }';
    const vs = makeViewSettings({ userStylesheet: customCSS });
    const css = getStyles(vs, theme);
    expect(css).toContain(customCSS);
    // Should be at the end
    expect(css.indexOf(customCSS)).toBe(css.length - customCSS.length);
  });

  it('concatenates all style sections', () => {
    const vs = makeViewSettings();
    const css = getStyles(vs, theme);
    // layout styles
    expect(css).toContain('@namespace epub');
    // font styles
    expect(css).toContain('--serif:');
    // color styles
    expect(css).toContain('--theme-bg-color');
    // translation styles
    expect(css).toContain('.translation-source');
  });

  it('uses default themeCode (via getThemeCode) when none is provided', () => {
    const vs = makeViewSettings();
    // Should not throw even without a themeCode, though getThemeCode uses
    // localStorage which is mocked by jsdom as empty
    const css = getStyles(vs);
    expect(css).toBeTruthy();
    expect(css).toContain('--theme-bg-color');
  });
});

// ---------------------------------------------------------------------------
// custom @font-face inlining
// ---------------------------------------------------------------------------

/** Build a loaded CustomFont (blob URL in memory) for testing. */
function makeCustomFont(overrides: Partial<CustomFont> = {}): CustomFont {
  return {
    id: 'my-test-font',
    name: 'My Test Font',
    path: '/fonts/my-test-font.ttf',
    blobUrl: 'blob:http://localhost/my-test-font',
    ...overrides,
  };
}

describe('custom @font-face inlining (via getStyles)', () => {
  const theme = makeThemeCode();

  it('inlines an @font-face rule for each loaded custom font', () => {
    const vs = makeViewSettings();
    const css = getStyles(vs, theme, [makeCustomFont()]);
    expect(css).toContain('@font-face');
    expect(css).toContain('font-family: "My Test Font"');
    expect(css).toContain('blob:http://localhost/my-test-font');
  });

  it('keeps @namespace epub ahead of every @font-face rule (#4438)', () => {
    const vs = makeViewSettings();
    const css = getStyles(vs, theme, [makeCustomFont()]);
    // A `@namespace` rule is only honored when it precedes all style and
    // `@font-face` rules; a misplaced one is silently ignored, which drops
    // the namespaced `aside[epub|type~="footnote"]` selector and reveals the
    // footnote aside's border as a stray horizontal line (#4438). The custom
    // `@font-face` rules must therefore come after the namespace declaration.
    expect(css).toContain('@namespace epub');
    expect(css).toContain('@font-face');
    expect(css.indexOf('@namespace epub')).toBeLessThan(css.indexOf('@font-face'));
  });

  it('still inlines custom @font-face ahead of the font-family declarations', () => {
    const vs = makeViewSettings();
    const css = getStyles(vs, theme, [makeCustomFont()]);
    // Paginator writes this CSS into the iframe before its first paint, so the
    // custom `@font-face` rules should still precede the `--serif`/`--sans-serif`
    // font lists that reference them.
    expect(css.indexOf('@font-face')).toBeLessThan(css.indexOf('--serif:'));
  });

  it('emits one @font-face per loaded font', () => {
    const vs = makeViewSettings();
    const fonts = [
      makeCustomFont({ id: 'font-a', name: 'Font A', blobUrl: 'blob:http://localhost/a' }),
      makeCustomFont({ id: 'font-b', name: 'Font B', blobUrl: 'blob:http://localhost/b' }),
    ];
    const css = getStyles(vs, theme, fonts);
    expect(css.split('@font-face').length - 1).toBe(2);
    expect(css).toContain('font-family: "Font A"');
    expect(css).toContain('font-family: "Font B"');
  });

  it('skips fonts that have no blob URL', () => {
    const vs = makeViewSettings();
    const css = getStyles(vs, theme, [makeCustomFont({ blobUrl: undefined })]);
    expect(css).not.toContain('font-family: "My Test Font"');
  });

  it('emits no custom @font-face when no fonts are passed', () => {
    const vs = makeViewSettings();
    const css = getStyles(vs, theme);
    expect(css).not.toContain('font-family: "My Test Font"');
  });
});

// ---------------------------------------------------------------------------
// Instant-highlight selection suppression
// ---------------------------------------------------------------------------
// The instant-highlight quick action owns the touch long-press. Stylesheet
// `user-select: none` is NOT used for this: on iOS WebKit it breaks
// `caretRangeFromPoint` (returns null on non-selectable content), killing the
// instant highlight itself. The system selection is suppressed natively
// instead (TextSelectionSuppressor in the native-bridge iOS plugin, driven by
// setSelectionSuppressed from FoliateViewer); getStyles must stay free of
// user-select suppression so caret positioning keeps working.
describe('instant-highlight selection suppression stays out of getStyles', () => {
  const theme = makeThemeCode();

  it('never makes the content non-selectable, even with instant highlight on', () => {
    const vs = makeViewSettings({
      enableAnnotationQuickActions: true,
      annotationQuickAction: 'highlight',
    });
    const css = getStyles(vs, theme);
    expect(css).not.toContain('user-select: none !important');
  });
});

describe('link touch hold (#6242)', () => {
  it('keeps linked images hit-testable while text links stay suppressed', () => {
    const iframe = document.createElement('iframe');
    document.body.append(iframe);
    try {
      const doc = iframe.contentDocument!;
      const style = doc.createElement('style');
      style.textContent = getStyles(makeViewSettings(), makeThemeCode());
      doc.head.append(style);
      doc.body.innerHTML = `
        <a href="#figure"><img id="figure" src="figure.png"></a>
        <a href="#svg"><svg><image id="svg" href="figure.png"/></svg></a>
        <a href="#note" id="text">note</a>
        <a href="#glyph"><img id="glyph" zy-enlarge-src="none" style="pointer-events:none"></a>
        <a href="#svg-glyph"><svg zy-enlarge-src="none"><image id="svg-glyph" href="figure.png"/></svg></a>
      `;
      doc.documentElement.classList.add(LINK_TOUCH_HOLD_CLASS);
      const pointerEvents = (id: string) =>
        doc.defaultView!.getComputedStyle(doc.getElementById(id)!).pointerEvents;
      expect(pointerEvents('figure'), 'linked HTML image receives the hold').toBe('auto');
      expect(pointerEvents('svg'), 'linked SVG image receives the hold').toBe('auto');
      expect(pointerEvents('text'), 'text links stay out of hit testing').toBe('none');
      expect(pointerEvents('glyph'), 'non-enlargeable glyph stays out of hit testing').toBe('none');
      expect(pointerEvents('svg-glyph'), 'non-enlargeable SVG stays out of hit testing').toBe(
        'none',
      );
      doc.documentElement.classList.remove(LINK_TOUCH_HOLD_CLASS);
      expect(pointerEvents('text'), 'text link is clickable after release').toBe('auto');
    } finally {
      iframe.remove();
    }
  });

  it('takes links out of hit testing while a touch is held', () => {
    // Chromium's touch adjustment snaps a long press onto a link within reach
    // of the finger, and a long press on a link never starts a text selection.
    const css = getStyles(makeViewSettings(), makeThemeCode());
    expect(css).toMatch(
      new RegExp(
        `html\\.${LINK_TOUCH_HOLD_CLASS} a\\[href\\]\\s*\\{\\s*pointer-events: none !important;`,
      ),
    );
  });
});

describe('link hit area during a text selection (#6566)', () => {
  it('takes the enlarged link hit area out of hit testing while text is selected', () => {
    // The empty a::before box spreads 10px around each link and swallows the
    // text there, so dragging a selection onto a footnote's neighbor snapped it.
    const css = getStyles(makeViewSettings(), makeThemeCode());
    expect(css).toMatch(
      new RegExp(`html\\.${TEXT_SELECTED_CLASS} a::before\\s*\\{\\s*pointer-events: none;`),
    );
  });
});

describe('link hit area in link-dense sections', () => {
  it('enlarges link hit areas only in documents opted in with LINK_HIT_AREA_CLASS', () => {
    // Positioning every link and its ::before box made a 20 MB concordance
    // section with 273k links take minutes to lay out, so the enlarged area is
    // opt-in per document instead of on by default.
    const css = getStyles(makeViewSettings(), makeThemeCode());
    expect(css).toMatch(
      new RegExp(`html\\.${LINK_HIT_AREA_CLASS} a\\s*\\{\\s*position: relative !important;`),
    );
    expect(css).toMatch(new RegExp(`html\\.${LINK_HIT_AREA_CLASS} a::before\\s*\\{`));
    expect(css).not.toMatch(/(^|\n)\s*a\s*\{\s*position: relative !important;/);
  });
});

describe('vertical-rl Override Book Layout typography preservation (#9387)', () => {
  const theme = makeThemeCode();

  it('uses zero-specificity :where() for vertical text-indent and vertical inline margins under overrideLayout', () => {
    const verticalCss = getStyles(
      makeViewSettings({
        vertical: true,
        overrideLayout: true,
        textIndent: 0,
        paragraphMargin: 0.6,
      }),
      theme,
    );
    expect(verticalCss).toMatch(
      /:where\(p,\s*blockquote,\s*dd,\s*div:not\(:has\(\*:not\([^\n]+\)\)\)\)\s*\{\s*text-indent:\s*0em;\s*\}/,
    );
    expect(verticalCss).not.toMatch(/text-indent:\s*0em\s*!important/);
    expect(verticalCss).toMatch(
      /:where\(p,\s*blockquote:not\(:has\(\*:not\([^\n]+\)\)\)\)\s*\{\s*margin-top:\s*unset;\s*margin-bottom:\s*unset;\s*\}/,
    );
    expect(verticalCss).not.toMatch(/margin-top:\s*unset\s*!important/);
    expect(verticalCss).not.toMatch(/margin-bottom:\s*unset\s*!important/);
    expect(verticalCss).toContain('margin-left: 0.6em !important');
    expect(verticalCss).toContain('margin-right: 0.6em !important');

    const horizontalCss = getStyles(
      makeViewSettings({
        vertical: false,
        overrideLayout: true,
        textIndent: 0,
        paragraphMargin: 0.6,
      }),
      theme,
    );
    expect(horizontalCss).toContain('text-indent: 0em !important');
    expect(horizontalCss).toContain('margin-left: unset !important');
    expect(horizontalCss).toContain('margin-right: unset !important');
  });

  it('does not override .aligned-left to justify when vertical is true', () => {
    const verticalCss = getStyles(
      makeViewSettings({ vertical: true, fullJustification: true, overrideLayout: true }),
      theme,
    );
    const verticalAlignedLeft = verticalCss.match(
      /p\.aligned-left,\s*blockquote\.aligned-left,\s*dd\.aligned-left,\s*div\.aligned-left\s*\{([^}]*)\}/,
    );
    expect(verticalAlignedLeft).not.toBeNull();
    expect(verticalAlignedLeft![1]).not.toContain('text-align: justify');

    const horizontalCss = getStyles(
      makeViewSettings({ vertical: false, fullJustification: true, overrideLayout: true }),
      theme,
    );
    const horizontalAlignedLeft = horizontalCss.match(
      /p\.aligned-left,\s*blockquote\.aligned-left,\s*dd\.aligned-left,\s*div\.aligned-left\s*\{([^}]*)\}/,
    );
    expect(horizontalAlignedLeft).not.toBeNull();
    expect(horizontalAlignedLeft![1]).toContain('text-align: justify !important');
  });

  it('scopes div paragraph margins to inline-only divs instead of bare div wrappers', () => {
    const verticalCss = getStyles(
      makeViewSettings({ vertical: true, overrideLayout: true, paragraphMargin: 0.8 }),
      theme,
    );
    expect(verticalCss).not.toMatch(/(^|\n)\s*div\s*\{[^}]*margin-left:\s*0\.8em\s*!important/);
    expect(verticalCss).toMatch(
      /div:where\(:not\(:has\(\*:not\([^\n]+\)\)\)\)\s*\{[^}]*margin-left:\s*0\.8em\s*!important/,
    );

    const horizontalCss = getStyles(
      makeViewSettings({ vertical: false, overrideLayout: true, paragraphMargin: 0.8 }),
      theme,
    );
    expect(horizontalCss).not.toMatch(/(^|\n)\s*div\s*\{[^}]*margin-top:\s*0\.8em\s*!important/);
    expect(horizontalCss).toMatch(
      /div:where\(:not\(:has\(\*:not\([^\n]+\)\)\)\)\s*\{[^}]*margin-top:\s*0\.8em\s*!important/,
    );
  });

  it('includes exact ruby, inline, and zero-specificity image tokens and matches inline-only divs', () => {
    const css = getStyles(
      makeViewSettings({ vertical: true, overrideLayout: true, paragraphMargin: 0.8 }),
      theme,
    );
    // Paragraph rule preserves (0,0,2) specificity via div:not(...) while image qualifiers stay inside :where().
    const paragraphDivMatch = css.match(
      /p,\s*blockquote,\s*dd,\s*div:not\(:has\(\*:not\(([^\n]+)\)\)\)\s*\{/,
    );
    expect(paragraphDivMatch).not.toBeNull();
    const blockquoteMatch = css.match(/blockquote:not\(:has\(\*:not\(([^\n]+)\)\)\)\s*\{/);
    expect(blockquoteMatch).not.toBeNull();
    // Margin rule keeps (0,0,1) specificity via div:where(...) so footnote div resets still win.
    const marginDivMatch = css.match(/div:where\(:not\(:has\(\*:not\(([^\n]+)\)\)\)\)\s*\{/);
    expect(marginDivMatch).not.toBeNull();

    const expectedTokens = [
      'ruby',
      'rt',
      'rp',
      'rb',
      'rtc',
      'br',
      'code',
      's',
      ':where(img[class*="gaiji"])',
      ':where(img.has-text-siblings)',
    ];
    for (const raw of [paragraphDivMatch![1]!, blockquoteMatch![1]!, marginDivMatch![1]!]) {
      const tokens = raw.split(',').map((token) => token.trim());
      for (const expected of expectedTokens) {
        expect(tokens).toContain(expected);
      }
    }

    // Verify selector behavior against real DOM structures
    const inlineSelector = paragraphDivMatch![1]!;
    const fullDivSelector = `div:not(:has(*:not(${inlineSelector})))`;
    const makeDiv = (html: string) => {
      const el = document.createElement('div');
      el.innerHTML = html;
      return el;
    };
    expect(
      makeDiv('<ruby>base<rp>(</rp><rt>kana</rt><rp>)</rp></ruby>').matches(fullDivSelector),
    ).toBe(true);
    expect(makeDiv('First<br />Second').matches(fullDivSelector)).toBe(true);
    expect(makeDiv('<code>inline code</code>').matches(fullDivSelector)).toBe(true);
    expect(makeDiv('<s>struck text</s>').matches(fullDivSelector)).toBe(true);
    expect(makeDiv('Text<img class="gaiji" />').matches(fullDivSelector)).toBe(true);
    expect(makeDiv('<p>Wrapped paragraph</p>').matches(fullDivSelector)).toBe(false);
    expect(makeDiv('<img class="fit" />').matches(fullDivSelector)).toBe(false);
  });
});
