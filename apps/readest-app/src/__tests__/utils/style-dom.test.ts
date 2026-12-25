// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@/utils/misc', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    getOSPlatform: vi.fn(() => 'macos' as const),
  };
});

vi.mock('@/styles/themes', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
  };
});

import type { ViewSettings } from '@/types/book';
import type { ThemeCode } from '@/utils/style';
import {
  applyThemeModeClass,
  applyScrollModeClass,
  applyEinkModeAttribute,
  applyScrollbarStyle,
  applyTranslationStyle,
  getThemeCode,
  getStyles,
  applyImageStyle,
  applyNamespacedAttributes,
  keepTextAlignment,
  applyLinkHitArea,
  LINK_HIT_AREA_CLASS,
  MAX_ENLARGED_LINKS,
} from '@/utils/style';
import {
  DEFAULT_BOOK_FONT,
  DEFAULT_BOOK_LAYOUT,
  DEFAULT_BOOK_STYLE,
  DEFAULT_BOOK_LANGUAGE,
  DEFAULT_VIEW_CONFIG,
  DEFAULT_TTS_CONFIG,
  DEFAULT_TRANSLATOR_CONFIG,
  DEFAULT_ANNOTATOR_CONFIG,
  DEFAULT_SCREEN_CONFIG,
} from '@/services/constants';

/**
 * Build a minimal but type-complete ViewSettings for testing.
 */
const makeViewSettings = (overrides: Partial<ViewSettings> = {}): ViewSettings =>
  ({
    ...DEFAULT_BOOK_FONT,
    ...DEFAULT_BOOK_LAYOUT,
    ...DEFAULT_BOOK_STYLE,
    ...DEFAULT_BOOK_LANGUAGE,
    ...DEFAULT_VIEW_CONFIG,
    ...DEFAULT_TTS_CONFIG,
    ...DEFAULT_TRANSLATOR_CONFIG,
    ...DEFAULT_ANNOTATOR_CONFIG,
    ...DEFAULT_SCREEN_CONFIG,
    ...overrides,
  }) as ViewSettings;

// ---------------------------------------------------------------------------
// applyThemeModeClass
// ---------------------------------------------------------------------------
describe('applyThemeModeClass', () => {
  it('adds theme-dark and removes theme-light when isDarkMode is true', () => {
    document.body.className = 'theme-light other-class';
    applyThemeModeClass(document, true);
    expect(document.body.classList.contains('theme-dark')).toBe(true);
    expect(document.body.classList.contains('theme-light')).toBe(false);
    expect(document.body.classList.contains('other-class')).toBe(true);
  });

  it('adds theme-light and removes theme-dark when isDarkMode is false', () => {
    document.body.className = 'theme-dark other-class';
    applyThemeModeClass(document, false);
    expect(document.body.classList.contains('theme-light')).toBe(true);
    expect(document.body.classList.contains('theme-dark')).toBe(false);
    expect(document.body.classList.contains('other-class')).toBe(true);
  });

  it('works when no prior theme class exists', () => {
    document.body.className = '';
    applyThemeModeClass(document, true);
    expect(document.body.classList.contains('theme-dark')).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// applyScrollModeClass
// ---------------------------------------------------------------------------
describe('applyScrollModeClass', () => {
  it('adds scroll-mode and removes paginated-mode when isScrollMode is true', () => {
    document.body.className = 'paginated-mode';
    applyScrollModeClass(document, true);
    expect(document.body.classList.contains('scroll-mode')).toBe(true);
    expect(document.body.classList.contains('paginated-mode')).toBe(false);
  });

  it('adds paginated-mode and removes scroll-mode when isScrollMode is false', () => {
    document.body.className = 'scroll-mode';
    applyScrollModeClass(document, false);
    expect(document.body.classList.contains('paginated-mode')).toBe(true);
    expect(document.body.classList.contains('scroll-mode')).toBe(false);
  });

  it('works when neither class exists yet', () => {
    document.body.className = '';
    applyScrollModeClass(document, false);
    expect(document.body.classList.contains('paginated-mode')).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// applyEinkModeAttribute (#5795)
// ---------------------------------------------------------------------------
describe('applyEinkModeAttribute', () => {
  afterEach(() => {
    document.documentElement.removeAttribute('data-eink');
  });

  it("sets data-eink='true' on the book document root when e-ink mode is on", () => {
    applyEinkModeAttribute(document, true);
    expect(document.documentElement.getAttribute('data-eink')).toBe('true');
  });

  it("writes data-eink='false' rather than removing it so LCD-only rules can match", () => {
    applyEinkModeAttribute(document, true);
    applyEinkModeAttribute(document, false);
    expect(document.documentElement.getAttribute('data-eink')).toBe('false');
    expect(document.body.matches("html[data-eink='false'] body")).toBe(true);
  });

  it('lets a synced user stylesheet gate rules on the rendering screen', () => {
    const p = document.createElement('p');
    document.body.appendChild(p);
    const einkOnly = "html[data-eink='true'] body *";
    applyEinkModeAttribute(document, true);
    expect(p.matches(einkOnly)).toBe(true);
    applyEinkModeAttribute(document, false);
    expect(p.matches(einkOnly)).toBe(false);
    p.remove();
  });
});

// ---------------------------------------------------------------------------
// applyScrollbarStyle
// ---------------------------------------------------------------------------
describe('applyScrollbarStyle', () => {
  beforeEach(() => {
    // Clean up any leftover style elements
    const el = document.getElementById('scrollbar-hide-style');
    if (el) el.remove();
  });

  it('creates a style element with scrollbar-width: none when hideScrollbar is true', () => {
    applyScrollbarStyle(document, true);
    const el = document.getElementById('scrollbar-hide-style') as HTMLStyleElement;
    expect(el).not.toBeNull();
    expect(el.textContent).toContain('scrollbar-width: none');
  });

  it('updates existing style element on subsequent calls', () => {
    applyScrollbarStyle(document, true);
    applyScrollbarStyle(document, true);
    const elements = document.querySelectorAll('#scrollbar-hide-style');
    expect(elements.length).toBe(1);
  });

  it('sets scrollbar-width: thin when hideScrollbar is false and element exists', () => {
    applyScrollbarStyle(document, true);
    applyScrollbarStyle(document, false);
    const el = document.getElementById('scrollbar-hide-style') as HTMLStyleElement;
    expect(el.textContent).toContain('scrollbar-width: thin');
  });

  it('does not create a style element when hideScrollbar is false and none exists', () => {
    applyScrollbarStyle(document, false);
    const el = document.getElementById('scrollbar-hide-style');
    expect(el).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// applyTranslationStyle
// ---------------------------------------------------------------------------
describe('applyTranslationStyle', () => {
  beforeEach(() => {
    const el = document.getElementById('translation-style');
    if (el) el.remove();
  });

  it('creates a style element with translation CSS', () => {
    const vs = makeViewSettings({ showTranslateSource: true });
    applyTranslationStyle(vs);
    const el = document.getElementById('translation-style') as HTMLStyleElement;
    expect(el).not.toBeNull();
    expect(el.textContent).toContain('.translation-source');
    expect(el.textContent).toContain('.translation-target');
    expect(el.textContent).toContain('.translation-target-block');
  });

  it('includes margin for translation-target-block when showTranslateSource is true', () => {
    const vs = makeViewSettings({ showTranslateSource: true });
    applyTranslationStyle(vs);
    const el = document.getElementById('translation-style') as HTMLStyleElement;
    expect(el.textContent).toContain('margin: 0.5em 0');
  });

  it('does not include margin for translation-target-block when showTranslateSource is false', () => {
    const vs = makeViewSettings({ showTranslateSource: false });
    applyTranslationStyle(vs);
    const el = document.getElementById('translation-style') as HTMLStyleElement;
    expect(el.textContent).not.toContain('margin: 0.5em 0');
  });

  it('replaces existing style element on second call', () => {
    const vs1 = makeViewSettings({ showTranslateSource: true });
    applyTranslationStyle(vs1);
    const vs2 = makeViewSettings({ showTranslateSource: false });
    applyTranslationStyle(vs2);
    const elements = document.querySelectorAll('#translation-style');
    expect(elements.length).toBe(1);
    const el = elements[0] as HTMLStyleElement;
    expect(el.textContent).not.toContain('margin: 0.5em 0');
  });
});

// ---------------------------------------------------------------------------
// getThemeCode
// ---------------------------------------------------------------------------
describe('getThemeCode', () => {
  const savedStorage: Record<string, string> = {};

  beforeEach(() => {
    // Save and clear localStorage
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key) savedStorage[key] = localStorage.getItem(key) || '';
    }
    localStorage.clear();
  });

  afterEach(() => {
    localStorage.clear();
    for (const [key, value] of Object.entries(savedStorage)) {
      localStorage.setItem(key, value);
    }
  });

  it('returns light mode ThemeCode with default theme', () => {
    localStorage.setItem('themeMode', 'light');
    localStorage.setItem('themeColor', 'default');
    const code = getThemeCode();
    expect(code.isDarkMode).toBe(false);
    expect(code.bg).toBeTruthy();
    expect(code.fg).toBeTruthy();
    expect(code.primary).toBeTruthy();
    expect(code.palette).toBeTruthy();
  });

  it('returns dark mode ThemeCode when themeMode is dark', () => {
    localStorage.setItem('themeMode', 'dark');
    localStorage.setItem('themeColor', 'default');
    const code = getThemeCode();
    expect(code.isDarkMode).toBe(true);
  });

  it('respects systemIsDarkMode in auto mode', () => {
    localStorage.setItem('themeMode', 'auto');
    localStorage.setItem('systemIsDarkMode', 'true');
    const code = getThemeCode();
    expect(code.isDarkMode).toBe(true);
  });

  it('returns light when auto mode and systemIsDarkMode is false', () => {
    localStorage.setItem('themeMode', 'auto');
    localStorage.setItem('systemIsDarkMode', 'false');
    const code = getThemeCode();
    expect(code.isDarkMode).toBe(false);
  });

  it('uses ambientIsDarkMode when themeMode is ambient', () => {
    localStorage.setItem('themeMode', 'ambient');
    localStorage.setItem('ambientIsDarkMode', 'true');
    localStorage.setItem('systemIsDarkMode', 'false');
    expect(getThemeCode().isDarkMode).toBe(true);

    localStorage.setItem('ambientIsDarkMode', 'false');
    expect(getThemeCode().isDarkMode).toBe(false);
  });

  // themeStore seeds ambientIsDarkMode from the system appearance until the
  // first lux reading persists a value. getThemeCode has to agree, or the app
  // chrome and the book content disagree on the very first launch in ambient
  // mode.
  it('falls back to systemIsDarkMode when no ambient reading was persisted', () => {
    localStorage.setItem('themeMode', 'ambient');
    localStorage.setItem('systemIsDarkMode', 'true');
    localStorage.removeItem('ambientIsDarkMode');
    expect(getThemeCode().isDarkMode).toBe(true);
  });

  // On an e-ink device the reader starts on the Contrast theme until a theme
  // is picked. The book has to get the same black text, not the Default
  // theme's #171717, which an e-ink screen shows as gray.
  it('gives the book the contrast theme on an e-ink device with no theme picked', () => {
    window.__READEST_IS_EINK = true;
    try {
      expect(getThemeCode()).toMatchObject({ fg: '#000000', bg: '#ffffff' });

      localStorage.setItem('themeColor', 'default');
      expect(getThemeCode().fg).toBe('#171717');
    } finally {
      delete window.__READEST_IS_EINK;
    }
  });

  it('falls back to default theme when custom themeColor not found', () => {
    localStorage.setItem('themeColor', 'nonexistent-theme-xyz');
    localStorage.setItem('themeMode', 'light');
    const code = getThemeCode();
    // Should fall back to themes[0] (default)
    expect(code.bg).toBeTruthy();
    expect(code.isDarkMode).toBe(false);
  });

  it('uses custom theme when provided in localStorage', () => {
    const customThemes = [
      {
        name: 'my-custom',
        label: 'My Custom',
        colors: {
          light: { bg: '#fafafa', fg: '#111111', primary: '#cc0000' },
          dark: { bg: '#111111', fg: '#fafafa', primary: '#ff4444' },
        },
      },
    ];
    localStorage.setItem('themeColor', 'my-custom');
    localStorage.setItem('themeMode', 'light');
    localStorage.setItem('customThemes', JSON.stringify(customThemes));
    const code = getThemeCode();
    expect(code.bg).toBe('#fafafa');
    expect(code.fg).toBe('#111111');
    expect(code.primary).toBe('#cc0000');
    expect(code.isDarkMode).toBe(false);
  });

  it('uses dark palette of custom theme when in dark mode', () => {
    const customThemes = [
      {
        name: 'my-dark-custom',
        label: 'Dark Custom',
        colors: {
          light: { bg: '#ffffff', fg: '#000000', primary: '#0066cc' },
          dark: { bg: '#1a1a1a', fg: '#e0e0e0', primary: '#77bbee' },
        },
      },
    ];
    localStorage.setItem('themeColor', 'my-dark-custom');
    localStorage.setItem('themeMode', 'dark');
    localStorage.setItem('customThemes', JSON.stringify(customThemes));
    const code = getThemeCode();
    expect(code.bg).toBe('#1a1a1a');
    expect(code.fg).toBe('#e0e0e0');
    expect(code.isDarkMode).toBe(true);
  });

  it('returns defaults when localStorage is empty', () => {
    const code = getThemeCode();
    // auto mode with systemIsDarkMode not set => light
    expect(code.isDarkMode).toBe(false);
    expect(code.bg).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// getStyles
// ---------------------------------------------------------------------------
describe('getStyles', () => {
  it('returns a CSS string containing font, layout, and color sections', () => {
    const vs = makeViewSettings();
    const themeCode: ThemeCode = {
      bg: '#ffffff',
      fg: '#171717',
      primary: '#0066cc',
      palette: {
        'base-100': '#ffffff',
        'base-200': '#f2f2f2',
        'base-300': '#e0e0e0',
        'base-content': '#171717',
        neutral: '#cccccc',
        'neutral-content': '#444444',
        primary: '#0066cc',
        secondary: '#3399ff',
        accent: '#0055aa',
      },
      isDarkMode: false,
    };
    const css = getStyles(vs, themeCode);

    // Font section
    expect(css).toContain('--serif:');
    expect(css).toContain('--sans-serif:');
    expect(css).toContain('--monospace:');
    expect(css).toContain('font-size:');

    // Layout section
    expect(css).toContain('--margin-top:');
    expect(css).toContain('line-height:');
    expect(css).toContain('text-indent:');

    // Color section
    expect(css).toContain('--theme-bg-color:');
    expect(css).toContain('--theme-fg-color:');
    expect(css).toContain('--theme-primary-color:');

    // Translation section
    expect(css).toContain('.translation-source');
  });

  it('includes user stylesheet content', () => {
    const vs = makeViewSettings({ userStylesheet: '.custom-class { color: red; }' });
    const themeCode: ThemeCode = {
      bg: '#ffffff',
      fg: '#171717',
      primary: '#0066cc',
      palette: {
        'base-100': '#ffffff',
        'base-200': '#f2f2f2',
        'base-300': '#e0e0e0',
        'base-content': '#171717',
        neutral: '#cccccc',
        'neutral-content': '#444444',
        primary: '#0066cc',
        secondary: '#3399ff',
        accent: '#0055aa',
      },
      isDarkMode: false,
    };
    const css = getStyles(vs, themeCode);
    expect(css).toContain('.custom-class { color: red; }');
  });

  it('includes overrideFont !important rules when overrideFont is true', () => {
    const vs = makeViewSettings({ overrideFont: true });
    const themeCode: ThemeCode = {
      bg: '#ffffff',
      fg: '#171717',
      primary: '#0066cc',
      palette: {
        'base-100': '#ffffff',
        'base-200': '#f2f2f2',
        'base-300': '#e0e0e0',
        'base-content': '#171717',
        neutral: '#cccccc',
        'neutral-content': '#444444',
        primary: '#0066cc',
        secondary: '#3399ff',
        accent: '#0055aa',
      },
      isDarkMode: false,
    };
    const css = getStyles(vs, themeCode);
    expect(css).toContain('font-family: revert !important');
  });

  it('applies overrideColor styles when overrideColor is true', () => {
    const vs = makeViewSettings({ overrideColor: true });
    const themeCode: ThemeCode = {
      bg: '#ffffff',
      fg: '#171717',
      primary: '#0066cc',
      palette: {
        'base-100': '#ffffff',
        'base-200': '#f2f2f2',
        'base-300': '#e0e0e0',
        'base-content': '#171717',
        neutral: '#cccccc',
        'neutral-content': '#444444',
        primary: '#0066cc',
        secondary: '#3399ff',
        accent: '#0055aa',
      },
      isDarkMode: false,
    };
    const css = getStyles(vs, themeCode);
    expect(css).toContain('background-color: #ffffff !important');
    expect(css).toContain('color: #171717 !important');
  });

  it('scopes the inline-image baseline default to its own class so author values win #4866', () => {
    const vs = makeViewSettings();
    const themeCode: ThemeCode = {
      bg: '#ffffff',
      fg: '#171717',
      primary: '#0066cc',
      palette: {
        'base-100': '#ffffff',
        'base-200': '#f2f2f2',
        'base-300': '#e0e0e0',
        'base-content': '#171717',
        neutral: '#cccccc',
        'neutral-content': '#444444',
        primary: '#0066cc',
        secondary: '#3399ff',
        accent: '#0055aa',
      },
      isDarkMode: false,
    };
    const css = getStyles(vs, themeCode);
    // Baseline is opt-in via a dedicated class, not forced on every inline image.
    expect(css).toMatch(/img\.has-text-siblings-baseline\s*\{[^}]*vertical-align:\s*baseline/);
    // The size-clamp rule must not carry vertical-align anymore.
    const clampRule = css.match(/\n\s*img\.has-text-siblings\s*\{[^}]*\}/)![0];
    expect(clampRule).not.toContain('vertical-align');
  });

  it('draws inline glyphs and gaiji as ink in the text color in dark mode (#7373, #7981)', () => {
    const vs = makeViewSettings({ invertImgColorInDark: false });
    const themeCode: ThemeCode = {
      bg: '#171717',
      fg: '#ffffff',
      primary: '#0066cc',
      palette: {
        'base-100': '#171717',
        'base-200': '#222222',
        'base-300': '#333333',
        'base-content': '#ffffff',
        neutral: '#cccccc',
        'neutral-content': '#444444',
        primary: '#0066cc',
        secondary: '#3399ff',
        accent: '#0055aa',
      },
      isDarkMode: true,
    };
    const css = getStyles(vs, themeCode);
    expect(css).toMatch(
      /img\[class\*="gaiji"\]\s*\{[^}]*filter:\s*url\(#readest-dark-monochrome-ffffff\);/,
    );
    expect(css).toMatch(/img\[class\*="gaiji"\]\s*\{[^}]*mix-blend-mode:\s*normal;/);
  });

  it('keeps inline and gaiji parent backgrounds transparent over a background texture (#7373)', () => {
    const vs = makeViewSettings({ overrideColor: true, backgroundTextureId: 'leaves' });
    const themeCode: ThemeCode = {
      bg: '#171717',
      fg: '#ffffff',
      primary: '#0066cc',
      palette: {
        'base-100': '#171717',
        'base-200': '#222222',
        'base-300': '#333333',
        'base-content': '#ffffff',
        neutral: '#cccccc',
        'neutral-content': '#444444',
        primary: '#0066cc',
        secondary: '#3399ff',
        accent: '#0055aa',
      },
      isDarkMode: true,
    };
    const css = getStyles(vs, themeCode);
    expect(css).toMatch(
      /\*:has\(>\s*img\.has-text-siblings\):not\(body\)\s*\{[^}]*background-color:\s*transparent;/,
    );
    expect(css).toMatch(
      /\*:has\(>\s*img\[class\*="gaiji"\]\):not\(body\)\s*\{[^}]*background-color:\s*transparent;/,
    );
  });
});

// ---------------------------------------------------------------------------
// applyImageStyle
// ---------------------------------------------------------------------------
describe('applyImageStyle', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('converts %-based width attribute to px style', () => {
    document.body.innerHTML = '<div><img width="50%" /></div>';
    // jsdom defaults window.innerWidth to 0, so the computed px value = 0
    // We test that the width attribute is removed and style.width is set
    applyImageStyle(document);
    const img = document.querySelector('img')!;
    expect(img.hasAttribute('width')).toBe(false);
    expect(img.style.width).toBeTruthy();
  });

  it('converts %-based height attribute to px style', () => {
    document.body.innerHTML = '<div><img height="50%" /></div>';
    applyImageStyle(document);
    const img = document.querySelector('img')!;
    expect(img.hasAttribute('height')).toBe(false);
    expect(img.style.height).toBeTruthy();
  });

  it('preserves aspect ratio with object-fit: contain when both width and height percentages are specified', () => {
    document.body.innerHTML = '<div><img width="100%" height="100%" /></div>';
    applyImageStyle(document);
    const img = document.querySelector('img')!;
    expect(img.hasAttribute('width')).toBe(false);
    expect(img.hasAttribute('height')).toBe(false);
    expect(img.style.objectFit).toBe('contain');
  });

  it('uses --available-height for %-based height calculation when defined', () => {
    document.documentElement.style.setProperty('--available-height', '800');
    document.body.innerHTML = '<div><img height="50%" /></div>';
    applyImageStyle(document);
    const img = document.querySelector('img')!;
    expect(img.style.height).toBe('400px');
    document.documentElement.style.removeProperty('--available-height');
  });

  it('does not convert pixel-based width attributes', () => {
    document.body.innerHTML = '<div><img width="200" /></div>';
    applyImageStyle(document);
    const img = document.querySelector('img')!;
    expect(img.getAttribute('width')).toBe('200');
  });

  it('adds has-text-siblings class when image has text sibling nodes', () => {
    document.body.innerHTML = '<p>Some text <img src="test.png" /> more text</p>';
    applyImageStyle(document);
    const img = document.querySelector('img')!;
    expect(img.classList.contains('has-text-siblings')).toBe(true);
  });

  it('does not add has-text-siblings class when image is the only child', () => {
    document.body.innerHTML = '<p><img src="test.png" /></p>';
    applyImageStyle(document);
    const img = document.querySelector('img')!;
    expect(img.classList.contains('has-text-siblings')).toBe(false);
  });

  it('does not add has-text-siblings when text siblings are whitespace-only', () => {
    document.body.innerHTML = '<p> <img src="test.png" /> </p>';
    applyImageStyle(document);
    const img = document.querySelector('img')!;
    expect(img.classList.contains('has-text-siblings')).toBe(false);
  });

  it('does not add has-text-siblings when parent has BR siblings (not inline)', () => {
    document.body.innerHTML = '<p>text<br /><img src="test.png" /></p>';
    applyImageStyle(document);
    const img = document.querySelector('img')!;
    expect(img.classList.contains('has-text-siblings')).toBe(false);
  });

  it('applies the baseline default when the image has no author vertical-align', () => {
    document.body.innerHTML = '<p>Some text <img src="test.png" /> more text</p>';
    applyImageStyle(document);
    const img = document.querySelector('img')!;
    expect(img.classList.contains('has-text-siblings')).toBe(true);
    expect(img.classList.contains('has-text-siblings-baseline')).toBe(true);
  });

  it('respects an author-set vertical-align (no baseline default) #4866', () => {
    document.body.innerHTML =
      '<p>Some text <img src="test.png" style="vertical-align: -0.15em" /> more text</p>';
    applyImageStyle(document);
    const img = document.querySelector('img')!;
    expect(img.classList.contains('has-text-siblings')).toBe(true);
    expect(img.classList.contains('has-text-siblings-baseline')).toBe(false);
  });

  it('adds has-text-siblings to gaiji images even without text siblings (#7373)', () => {
    document.body.innerHTML = '<p><img class="gaiji" src="test.png" /></p>';
    applyImageStyle(document);
    const img = document.querySelector('img')!;
    expect(img.classList.contains('has-text-siblings')).toBe(true);
  });

  it('adds has-text-siblings when image is inside an inline wrapper with block text siblings (#7373)', () => {
    document.body.innerHTML =
      '<p>Prefix text <span class="tcy"><img src="test.png" /></span> suffix text</p>';
    applyImageStyle(document);
    const img = document.querySelector('img')!;
    expect(img.classList.contains('has-text-siblings')).toBe(true);
  });

  it('does not add has-text-siblings when wrapped image has BR siblings in parent container (#7373)', () => {
    document.body.innerHTML = '<p>Caption<br><span><img src="photo.jpg"></span></p>';
    applyImageStyle(document);
    const img = document.querySelector('img')!;
    expect(img.classList.contains('has-text-siblings')).toBe(false);
  });

  it('adds has-text-siblings when image is inside nested ruby elements with text siblings (#7373)', () => {
    document.body.innerHTML =
      '<p>Text <ruby><rb><img src="glyph.png"></rb><rt>reading</rt></ruby> text</p>';
    applyImageStyle(document);
    const img = document.querySelector('img')!;
    expect(img.classList.contains('has-text-siblings')).toBe(true);
  });

  it('adds has-text-siblings when wrapped image is followed by a BR later in the paragraph (#7373)', () => {
    document.body.innerHTML = '<p>前<span><img src="glyph.png"></span>後<br>次</p>';
    applyImageStyle(document);
    const img = document.querySelector('img')!;
    expect(img.classList.contains('has-text-siblings')).toBe(true);
  });

  it('adds has-text-siblings when unwrapped image is followed by a BR later in the paragraph (#7373)', () => {
    document.body.innerHTML = '<p>前<img src="glyph.png">後<br>次</p>';
    applyImageStyle(document);
    const img = document.querySelector('img')!;
    expect(img.classList.contains('has-text-siblings')).toBe(true);
  });

  it('does not add has-text-siblings through link ancestors (#7373)', () => {
    document.body.innerHTML = '<p>Figure 1 <a href="#"><img src="photo.jpg"></a></p>';
    applyImageStyle(document);
    const img = document.querySelector('img')!;
    expect(img.classList.contains('has-text-siblings')).toBe(false);
  });

  it('still adds has-text-siblings to gaiji inside a link (#7373)', () => {
    document.body.innerHTML = '<p><a href="#"><img class="gaiji" src="glyph.png"></a></p>';
    applyImageStyle(document);
    const img = document.querySelector('img')!;
    expect(img.classList.contains('has-text-siblings')).toBe(true);
  });

  it('adds has-text-siblings when adjacent inline element has text siblings (#7373)', () => {
    document.body.innerHTML =
      '<p><span class="koboSpan">Text</span><span><img src="glyph.png"></span></p>';
    applyImageStyle(document);
    const img = document.querySelector('img')!;
    expect(img.classList.contains('has-text-siblings')).toBe(true);
  });

  it('does not add has-text-siblings when adjacent inline element contains a BR (#7373)', () => {
    document.body.innerHTML = '<p><span>Caption<br></span><span><img src="photo.jpg"></span></p>';
    applyImageStyle(document);
    const img = document.querySelector('img')!;
    expect(img.classList.contains('has-text-siblings')).toBe(false);
  });

  // calibre books end a paragraph with `<span>text</span><img class="calibreN">`,
  // where the class makes the picture a block or floats it (#8807)
  it.each([
    ['a block', 'display: block'],
    ['a floated', 'float: left'],
  ])('does not add has-text-siblings to %s image beside a text span (#8807)', (_, css) => {
    document.body.innerHTML = `<p><span>Text.</span><img src="pic.png" style="${css}"></p>`;
    applyImageStyle(document);
    const img = document.querySelector('img')!;
    expect(img.classList.contains('has-text-siblings')).toBe(false);
  });

  // A cover with a label for screen readers is not a glyph in a line of text:
  // dark mode drew it as ink in the text color (#9489)
  it.each([
    ['hidden', 'display: none'],
    ['visually hidden', 'position: absolute; width: 1px; height: 1px; overflow: hidden'],
    ['fixed', 'position: fixed; left: -9999px'],
  ])('does not add has-text-siblings for %s text beside an image (#9489)', (_, css) => {
    document.body.innerHTML = `<div><span style="${css}">Cover</span><img src="cover.jpg"></div>`;
    applyImageStyle(document);
    const img = document.querySelector('img')!;
    expect(img.classList.contains('has-text-siblings')).toBe(false);
  });

  it('still adds has-text-siblings for text past a hidden label (#9489)', () => {
    document.body.innerHTML =
      '<p><b>生</b><span style="display: none">note</span><img src="glyph.png"></p>';
    applyImageStyle(document);
    const img = document.querySelector('img')!;
    expect(img.classList.contains('has-text-siblings')).toBe(true);
  });

  it('still adds has-text-siblings to an inline-block image beside text (#8807)', () => {
    document.body.innerHTML = '<p>前<img src="glyph.png" style="display: inline-block">後</p>';
    applyImageStyle(document);
    const img = document.querySelector('img')!;
    expect(img.classList.contains('has-text-siblings')).toBe(true);
  });

  it('sets pointer-events: none on img[zy-enlarge-src="none"] and keeps the attribute', () => {
    document.body.innerHTML = '<img zy-enlarge-src="none" src="a.png" />';

    applyImageStyle(document);

    const img = document.querySelector('img')!;
    expect(img.getAttribute('zy-enlarge-src')).toBe('none');
    expect(img.style.pointerEvents).toBe('none');
  });

  it('leaves img[zy-enlarge-src="self"] without pointer-events changes', () => {
    document.body.innerHTML = `
      <img zy-enlarge-src="self" src="a.png"/>
      <img src="b.png"/>
    `;

    applyImageStyle(document);

    document.querySelectorAll('img').forEach((img) => {
      expect(img.style.pointerEvents).toBe('');
    });
  });

  // :only-child ignores text nodes, so a selector like
  // p:has(> a:only-child > img:only-child) also matched a body paragraph with
  // a footnote icon (<a class="duokan-footnote"><img></a>) and dropped its
  // indent.
  it('exempts paragraphs that start with an image from the indent, not text paragraphs with an inline image', () => {
    document.body.innerHTML = `
      <p id="figure"><img src="a.png"/></p>
      <p id="linked"><a href="#"><img src="a.png"/></a></p>
      <p id="wrapped"><span><a href="#"><img src="a.png"/></a></span></p>
      <p id="captioned"><a id="anchor"></a><img src="a.png"/><br/>Caption</p>
      <p id="dropcap"><img src="d.png"/>ext</p>
      <p id="footnote">Text<a class="duokan-footnote" href="#"><img src="n.png"/></a>more text</p>
      <p id="footnote-end">Text<a class="duokan-footnote" href="#"><img src="n.png"/></a></p>
      <p id="icon">Text<span><img src="i.png"/></span></p>
      <p id="text-break">Text<br/><img src="a.png"/></p>
      <p id="text-anchor">Text<a id="anchor2"></a><img src="a.png"/></p>
    `;
    applyImageStyle(document);

    const css = getStyles(makeViewSettings({ textIndent: 2 }));
    const block = css.split('}').find((b) => b.includes('(#6198)'))!;
    const selector = block.slice(block.lastIndexOf('*/') + 2, block.indexOf('{'));
    const exempt = Array.from(document.querySelectorAll(selector)).map((p) => p.id);

    expect(exempt).toEqual(['figure', 'linked', 'wrapped', 'captioned', 'dropcap']);
  });

  // A section holding only one image is a picture page, fitted to one page (#6676)
  const SVG = 'xmlns="http://www.w3.org/2000/svg"';
  it.each([
    ['an image in a paragraph', '<p><img src="c.png" /></p>', true],
    [
      'an image with an empty skip link',
      '<p><img src="c.png" /><span aria-label="x"></span></p>',
      true,
    ],
    ['an svg cover', `<div><svg ${SVG}><image href="c.png" /></svg></div>`, true],
    [
      'an svg cover with a title and desc',
      `<div><svg ${SVG}><title>Cover</title><desc>Front</desc><image href="c.png" /></svg></div>`,
      true,
    ],
    ['an image with a caption', '<p><img src="c.png" /></p><p>Plate 1</p>', false],
    ['an svg with visible text', `<svg ${SVG}><text>Chapter 1</text></svg>`, false],
    ['two images', '<p><img src="a.png" /></p><p><img src="b.png" /></p>', false],
  ])('tells whether %s is a lone image', (_, html, lone) => {
    document.body.innerHTML = html;
    applyImageStyle(document);
    expect(document.querySelectorAll('.lone-image')).toHaveLength(lone ? 1 : 0);
  });

  // calibre's cover page wraps the cover in a 100%-wide svg with
  // preserveAspectRatio="none". Once the page caps its height, "none" squashes
  // the picture into whatever box is left, so on a picture page an svg that
  // only wraps a picture keeps the picture's shape (#8689). Other svgs, and an
  // svg beside text (a rule stretched across the column), keep the book's value.
  const NONE = 'viewBox="0 0 200 300" preserveAspectRatio="none"';
  it.each([
    [
      'a calibre cover',
      `<div><svg ${SVG} ${NONE}><image href="c.png" /></svg></div>`,
      'xMidYMid meet',
    ],
    [
      'a cover with a title and desc',
      `<svg ${SVG} ${NONE}><title>Cover</title><desc>Front</desc><image href="c.png" /></svg>`,
      'xMidYMid meet',
    ],
    [
      'a picture beside text',
      `<p>Title</p><svg ${SVG} ${NONE}><image href="c.png" /></svg>`,
      'none',
    ],
    [
      'a rule between paragraphs',
      `<p>One</p><svg ${SVG} width="100%" height="8px" viewBox="0 0 100 10" preserveAspectRatio="none"><image href="rule.png" /></svg><p>Two</p>`,
      'none',
    ],
    ['a drawing', `<svg ${SVG} ${NONE}><rect width="200" height="300" /></svg>`, 'none'],
    [
      'a picture with a caption drawn on it',
      `<svg ${SVG} ${NONE}><image href="c.png" /><text>Plate 1</text></svg>`,
      'none',
    ],
    [
      'a sliced cover',
      `<svg ${SVG} viewBox="0 0 200 300" preserveAspectRatio="xMidYMid slice"><image href="c.png" /></svg>`,
      'xMidYMid slice',
    ],
  ])('fits %s', (_, html, expected) => {
    document.body.innerHTML = html;
    applyImageStyle(document);
    expect(document.querySelector('svg')!.getAttribute('preserveAspectRatio')).toBe(expected);
  });

  it('leaves the svg of a fixed-layout page as the book sizes it', () => {
    document.body.innerHTML = `<svg ${SVG} ${NONE}><image href="c.png" /></svg>`;
    applyImageStyle(document, false, true);
    expect(document.querySelector('svg')!.getAttribute('preserveAspectRatio')).toBe('none');
  });

  // An image with no text on its line is top-aligned in WebKit so a page-tall
  // one fits its page (#6676); an image sharing its line with text keeps the
  // book's alignment, even inside a link
  it.each([
    ['an image and a line break', '<p><img src="c.png" /><br /></p>', true],
    ['an image in a div', '<div><img src="c.png" /></div>', true],
    ['a linked image', '<p><a href="#p"><img src="c.png" /></a></p>', true],
    ['an image above its caption', '<p><img src="c.png" /><br />Plate 1</p>', true],
    ['an image beside a comment', '<p><!-- plate --><img src="c.png" /></p>', true],
    [
      'an image before a span that breaks the line',
      '<p><img src="c.png" /><span><br />Caption</span></p>',
      true,
    ],
    [
      'an image after a break inside its span',
      '<p>Caption<span><br /><img src="c.png" /></span></p>',
      true,
    ],
    [
      'an image in a span made a block, before text',
      '<p><span style="display: block"><img src="c.png" /></span>Text</p>',
      true,
    ],
    [
      'an image between paragraphs',
      '<div><p>Before</p><img src="c.png" /><p>After</p></div>',
      true,
    ],
    [
      'an image after text in a link',
      '<p>Figure 1 <a href="#f"><img src="c.png" /></a></p>',
      false,
    ],
    [
      'a linked icon before text',
      '<p><a href="#n"><img class="icon" src="n.png" /></a>Text</p>',
      false,
    ],
    ['an image beside linked text', '<p><img src="c.png" /><a href="#n">Note</a></p>', false],
    ['an image in a span after text', '<p>Text <span><img src="c.png" /></span></p>', false],
    [
      'an image before a span with text, then a break',
      '<p><img src="c.png" /><span>Note<br />Caption</span></p>',
      false,
    ],
    [
      'an image before a hidden break and text',
      '<p><img src="c.png" /><br style="display: none" />Text</p>',
      false,
    ],
    [
      'a linked icon in a div made inline, before text',
      '<div><div style="display: inline"><a href="#n"><img src="n.png" /></a></div> Text</div>',
      false,
    ],
  ])('tells whether %s is alone on its line', (_, html, alone) => {
    document.body.innerHTML = html;
    applyImageStyle(document);
    expect(document.querySelectorAll('img.alone-on-line')).toHaveLength(alone ? 1 : 0);
  });
});

describe('applyLinkHitArea', () => {
  const links = (n: number) => '<a href="#x">1</a>'.repeat(n);

  beforeEach(() => {
    document.documentElement.classList.remove(LINK_HIT_AREA_CLASS);
  });

  it('opts a document with up to MAX_ENLARGED_LINKS links in', () => {
    document.body.innerHTML = links(MAX_ENLARGED_LINKS);
    applyLinkHitArea(document);
    expect(document.documentElement.classList.contains(LINK_HIT_AREA_CLASS)).toBe(true);
  });

  it('leaves a document with more links than MAX_ENLARGED_LINKS out', () => {
    document.body.innerHTML = links(MAX_ENLARGED_LINKS + 1);
    applyLinkHitArea(document);
    expect(document.documentElement.classList.contains(LINK_HIT_AREA_CLASS)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// keepTextAlignment
// ---------------------------------------------------------------------------
describe('keepTextAlignment', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('adds aligned-center class to elements with text-align: center', () => {
    document.body.innerHTML = '<p style="text-align: center;">centered</p>';
    keepTextAlignment(document);
    const p = document.querySelector('p')!;
    expect(p.classList.contains('aligned-center')).toBe(true);
  });

  it('adds aligned-left class to elements with text-align: left', () => {
    document.body.innerHTML = '<p style="text-align: left;">left</p>';
    keepTextAlignment(document);
    const p = document.querySelector('p')!;
    expect(p.classList.contains('aligned-left')).toBe(true);
  });

  it('adds aligned-right class to elements with text-align: right', () => {
    document.body.innerHTML = '<div style="text-align: right;">right</div>';
    keepTextAlignment(document);
    const div = document.querySelector('div')!;
    expect(div.classList.contains('aligned-right')).toBe(true);
  });

  it('adds aligned-justify class to elements with text-align: justify', () => {
    document.body.innerHTML = '<p style="text-align: justify;">justified</p>';
    keepTextAlignment(document);
    const p = document.querySelector('p')!;
    expect(p.classList.contains('aligned-justify')).toBe(true);
  });

  it('does not add alignment class to elements without text-align', () => {
    document.body.innerHTML = '<p>no alignment</p>';
    keepTextAlignment(document);
    const p = document.querySelector('p')!;
    expect(p.classList.contains('aligned-center')).toBe(false);
    expect(p.classList.contains('aligned-left')).toBe(false);
    expect(p.classList.contains('aligned-right')).toBe(false);
    expect(p.classList.contains('aligned-justify')).toBe(false);
  });

  it('handles multiple elements with different alignments', () => {
    document.body.innerHTML = `
      <p style="text-align: center;">centered</p>
      <div style="text-align: right;">right</div>
      <blockquote style="text-align: justify;">justified</blockquote>
    `;
    keepTextAlignment(document);
    expect(document.querySelector('p')!.classList.contains('aligned-center')).toBe(true);
    expect(document.querySelector('div')!.classList.contains('aligned-right')).toBe(true);
    expect(document.querySelector('blockquote')!.classList.contains('aligned-justify')).toBe(true);
  });

  it('skips the hidden placeholders of a chunked section', () => {
    // A chunk of a huge section keeps one empty placeholder per top-level
    // element outside it (foliate-js section-chunks.js): tens of thousands
    // of them in a single-file book, none of which is ever shown.
    document.body.innerHTML = `
      <p data-foliate-chunk="0"></p>
      <p style="text-align: center;">centered</p>
      <div data-foliate-chunk="2"></div>
    `;
    const spy = vi.spyOn(window, 'getComputedStyle');
    keepTextAlignment(document);
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
    expect(document.querySelector('p:not([data-foliate-chunk])')!.classList).toContain(
      'aligned-center',
    );
  });
});

// ---------------------------------------------------------------------------
// applyNamespacedAttributes

describe('applyNamespacedAttributes', () => {
  const OPS = 'http://www.idpf.org/2007/ops';

  // Sections reach the iframe through `srcdoc`, so they are always parsed as
  // HTML no matter what the EPUB declares.
  const parseAsSrcdoc = (body: string, root = 'xmlns:epub="http://www.idpf.org/2007/ops"') =>
    new DOMParser().parseFromString(
      `<html xmlns="http://www.w3.org/1999/xhtml" ${root}><body>${body}</body></html>`,
      'text/html',
    );

  it('re-attaches the declared namespace to a prefixed attribute (#6038)', () => {
    const doc = parseAsSrcdoc('<div epub:type="chapter">The Swans.</div>');
    const div = doc.querySelector('div')!;
    expect(div.getAttributeNS(OPS, 'type')).toBeNull();

    applyNamespacedAttributes(doc);

    expect(div.getAttributeNS(OPS, 'type')).toBe('chapter');
  });

  it('keeps the qualified-name lookup working', () => {
    const doc = parseAsSrcdoc('<aside epub:type="footnote">note</aside>');
    applyNamespacedAttributes(doc);
    expect(doc.querySelector('aside')!.getAttribute('epub:type')).toBe('footnote');
  });

  it('leaves a prefix the document never declared alone', () => {
    const doc = parseAsSrcdoc('<div ops:type="chapter">x</div>');
    applyNamespacedAttributes(doc);
    const div = doc.querySelector('div')!;
    expect(div.getAttributeNS(OPS, 'type')).toBeNull();
    expect(div.getAttribute('ops:type')).toBe('chapter');
  });

  it('matches the namespace URI rather than the prefix the book chose', () => {
    const doc = parseAsSrcdoc(
      '<div ops:type="chapter">x</div>',
      'xmlns:ops="http://www.idpf.org/2007/ops"',
    );
    applyNamespacedAttributes(doc);
    expect(doc.querySelector('div')!.getAttributeNS(OPS, 'type')).toBe('chapter');
  });

  it('restores the standard EPUB namespace when a section fragment lost its declaration', () => {
    const doc = parseAsSrcdoc('<a epub:type="noteref">1</a>', '');
    applyNamespacedAttributes(doc);
    expect(doc.querySelector('a')!.getAttributeNS(OPS, 'type')).toBe('noteref');
  });

  it('uses the EPUB fallback alongside an unrelated namespace declaration', () => {
    const doc = parseAsSrcdoc(
      '<section xmlns:svg="http://www.w3.org/2000/svg"><a epub:type="noteref">1</a></section>',
      '',
    );
    applyNamespacedAttributes(doc);
    expect(doc.querySelector('a')!.getAttributeNS(OPS, 'type')).toBe('noteref');
  });

  // The `xml` prefix is bound by the XML spec itself and never declared with
  // `xmlns:xml`, so a book's `@namespace xml` + `[xml|lang="en"]` rule needs
  // the implicit binding restored the same way.
  it('binds the implicit xml prefix so [xml|lang] selectors can match', () => {
    const doc = parseAsSrcdoc('<div xml:lang="en">x</div>', '');
    applyNamespacedAttributes(doc);
    const div = doc.querySelector('div')!;
    expect(div.getAttributeNS('http://www.w3.org/XML/1998/namespace', 'lang')).toBe('en');
    expect(div.getAttribute('xml:lang')).toBe('en');
  });

  it('leaves xmlns declarations untouched', () => {
    const doc = parseAsSrcdoc('<div>x</div>');
    applyNamespacedAttributes(doc);
    const html = doc.documentElement;
    expect(html.getAttribute('xmlns:epub')).toBe(OPS);
    expect(html.getAttributeNS('http://www.w3.org/2000/xmlns/', 'epub')).toBeNull();
  });

  it('does not let a declaration reach a sibling that is out of its scope', () => {
    const doc = parseAsSrcdoc(
      '<section xmlns:epub="http://www.idpf.org/2007/ops"><div id="a" epub:type="chapter"></div></section>' +
        '<section><div id="b" epub:type="chapter"></div></section>',
      '',
    );
    applyNamespacedAttributes(doc);
    expect(doc.querySelector('#a')!.getAttributeNS(OPS, 'type')).toBe('chapter');
    expect(doc.querySelector('#b')!.getAttributeNS(OPS, 'type')).toBe('chapter');
  });

  it('restores the outer binding once a rebinding subtree ends', () => {
    const OTHER = 'http://example.com/ns';
    const doc = parseAsSrcdoc(
      `<span xmlns:epub="${OTHER}"><i id="deep" epub:type="note"></i></span>` +
        '<i id="after" epub:type="chapter"></i>',
    );
    applyNamespacedAttributes(doc);
    expect(doc.querySelector('#deep')!.getAttributeNS(OTHER, 'type')).toBe('note');
    expect(doc.querySelector('#after')!.getAttributeNS(OPS, 'type')).toBe('chapter');
    expect(doc.querySelector('#after')!.getAttributeNS(OTHER, 'type')).toBeNull();
  });

  it('is a no-op for a document that declares no prefix', () => {
    const doc = parseAsSrcdoc('<div class="chapter">x</div>', '');
    const before = doc.body.innerHTML;
    applyNamespacedAttributes(doc);
    expect(doc.body.innerHTML).toBe(before);
  });
});
